/**
 * Caso de uso: registrar un triaje.
 *
 * El visitante puede no tener cuenta. Se guarda:
 *  - las respuestas cifradas (AES-256-GCM, AAD ligada al id del triaje),
 *  - el resultado del motor (outcome, semáforo, planes),
 *  - un incidente de seguridad por cada alerta (bloqueo vital, VIF, Art. 175),
 *  - un evento TRIAGE en la bitácora WORM (sin respuestas, solo el resultado).
 *
 * Al visitante se le entrega un token aleatorio (cookie k_tri); en la base
 * queda solo su SHA-256, que le permite ver el resultado y luego reclamarlo.
 *
 * Las inserciones son SQL directo y sin RETURNING: el visitante anónimo no
 * tiene permiso de lectura sobre triage_sessions (RLS) y Prisma siempre pide
 * la fila de vuelta.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { fieldCipher, lookupHash, sha256Hex } from "@/lib/security/crypto";
import { appendAudit } from "@/modules/audit/application/append";
import { evaluateTriage, involvesMinor, TriageInput, type TriageResult } from "../domain/engine";
import { publicOrgBySlug } from "@/modules/institutions/application/institution-service";
import { channelForKind } from "@/modules/institutions/domain/origins";

export interface SubmitTriageResult {
  triageId: string;
  /** Valor de la cookie k_tri: "<id>.<token>". */
  visitorToken: string;
  result: TriageResult;
}

export async function submitTriage(
  rawInput: unknown,
  opts: { ip: string; ctx?: RlsContext; patientId?: string },
): Promise<SubmitTriageResult> {
  const raw = TriageInput.parse(rawInput);
  // Enlace de convenio: la institución se valida aquí y fija el canal; un
  // enlace desconocido o inactivo se trata como acceso libre.
  const org = raw.institution ? await publicOrgBySlug(raw.institution) : null;
  const parsed = org ? { ...raw, entryChannel: channelForKind(org.kind) } : { ...raw, institution: undefined };
  // Fast-Track Tramo 3: solo un código emitido por un colegio, vigente y sin
  // canjear da la prioridad. El canje ocurre en la base al guardar el triaje.
  const input = parsed.answers.q2 && !(await referralRedeemable(parsed.answers.q2))
    ? { ...parsed, answers: { ...parsed.answers, q2: undefined } }
    : parsed;
  const result = evaluateTriage(input);
  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(token);
  const answersEnc = await fieldCipher().encryptJson(
    { answers: input.answers, insurance: input.insurance },
    `triage_sessions.answers_enc:${id}`,
  );

  // Visitante anónimo: contexto sin usuario (ctx_role() = NULL).
  const ctx: RlsContext = opts.ctx ?? { role: "PATIENT" };
  await withRlsContext(ctx, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO clinical_core.triage_sessions
        (id, patient_id, anonymous_token, consultant_type, school_referral_code, entry_channel, origin_org_id, answers_enc,
         phq4_score, outcome, light, recommended_plans, blocked_plans, checkout_blocked, engine_version)
      VALUES (${id}::uuid, NULL, ${tokenHash}, ${input.answers.q1}::clinical_core."ConsultantType",
              ${input.answers.q2 ?? null}, ${input.entryChannel}, ${org?.id ?? null}::uuid, ${answersEnc},
              ${result.phq4Score}::smallint, ${result.outcome}::clinical_core."TriageOutcome",
              ${result.light}::clinical_core."WellbeingLight", ${result.recommendedPlans}::text[],
              ${result.blockedPlans}::text[], ${result.checkoutBlocked}, ${result.engineVersion})`;
    for (const kind of result.incidents) {
      await tx.$executeRaw`
        INSERT INTO clinical_core.safety_incidents
          (id, kind, triage_session_id, involves_minor, emergency_line_shown)
        VALUES (${randomUUID()}::uuid, ${kind}::clinical_core."SafetyIncidentKind", ${id}::uuid,
                ${involvesMinor(input.answers)},
                ${result.emergencyLines.length > 0})`;
    }
    await appendAudit(tx, {
      module: "TRIAGE",
      action: result.checkoutBlocked ? "TRIAGE_VITAL_BLOCK" : "TRIAGE_COMPLETED",
      entityType: "triage_session",
      entityId: id,
      metadata: {
        outcome: result.outcome,
        light: result.light,
        engine: result.engineVersion,
        rules: result.firedRules,
        incidents: result.incidents,
        channel: input.entryChannel,
        institution: org ? true : undefined,
      },
      ipHash: lookupHash(opts.ip, "audit:ip"),
    });
  });

  return { triageId: id, visitorToken: `${id}.${token}`, result };
}

/** Separa la cookie k_tri en id y hash del token. */
export function parseVisitorToken(cookie: string | undefined): { triageId: string; tokenHash: string } | null {
  if (!cookie) return null;
  const [triageId, token] = cookie.split(".");
  if (!triageId || !token || !/^[0-9a-f-]{36}$/.test(triageId) || token.length < 32) return null;
  return { triageId, tokenHash: sha256Hex(token) };
}

/** Registra el clic en una línea de emergencia (trazabilidad de derivación *4141). */
export async function recordEmergencyClick(cookie: string | undefined, line: string): Promise<boolean> {
  const v = parseVisitorToken(cookie);
  if (!v) return false;
  const allowed = ["*4141", "600 360 7777", "131"];
  if (!allowed.includes(line)) return false;
  return withRlsContext({ role: "PATIENT" }, async (tx) => {
    const rows = await tx.$queryRaw<{ ok: boolean }[]>`
      SELECT clinical_core.triage_record_emergency_click(${v.triageId}::uuid, ${v.tokenHash}, ${line}) AS ok`;
    return rows[0]?.ok === true;
  });
}

/** Asocia el triaje del visitante a su ficha, una vez registrado. */
export async function claimTriage(cookie: string | undefined, ctx: RlsContext, patientId: string): Promise<boolean> {
  const v = parseVisitorToken(cookie);
  if (!v) return false;
  return withRlsContext(ctx, async (tx) => {
    const rows = await tx.$queryRaw<{ ok: boolean }[]>`
      SELECT clinical_core.triage_claim(${v.triageId}::uuid, ${v.tokenHash}, ${patientId}::uuid) AS ok`;
    const ok = rows[0]?.ok === true;
    if (ok) {
      await appendAudit(tx, { module: "TRIAGE", action: "TRIAGE_CLAIMED", entityType: "triage_session", entityId: v.triageId });
    }
    return ok;
  });
}

async function referralRedeemable(code: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ ok: boolean }[]>`SELECT education.referral_code_redeemable(${code}) AS ok`;
  return rows[0]?.ok === true;
}
