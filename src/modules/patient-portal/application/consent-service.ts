/**
 * Consentimiento informado digital con OTP (bloqueo previo a la sesión 1).
 *
 * 1. start(): crea el consentimiento PENDING_OTP con la versión vigente del
 *    texto que corresponde al firmante, y envía un código de 6 dígitos al celular.
 * 2. sign(): verifica el código (máx. 5 intentos, 5 minutos) y firma. Quedan
 *    registrados IP, navegador, fecha y hora, hash del OTP y versión del texto
 *    (con su SHA-256). La base rechaza la firma sin OTP ni IP.
 *
 * Adulto: firma el PATIENT. NNA: firma el GUARDIAN como LEGAL_REPRESENTATIVE
 * y luego el asentimiento del menor (MINOR_ASSENT), con código al celular del
 * menor si lo tiene o al del representante, que declara haberle leído el texto.
 */
import { randomUUID } from "node:crypto";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { privacy } from "@/config/koinonos.config";
import { lookupHash } from "@/lib/security/crypto";
import { generateNumericOtp, otpHash } from "@/lib/security/otp";
import { enforceRateLimit, PostgresRateLimiter } from "@/lib/security/rate-limit";
import { prisma } from "@/lib/db/prisma";
import { maskPhone, otpNotifier } from "@/lib/notify/otp-notifier";
import { appendAudit } from "@/modules/audit/application/append";
import type { ConsentSignerRole } from "@/generated/prisma/enums";

const PURPOSE = "consent";

export class ConsentError extends Error {
  constructor(readonly code: "NOT_FOUND" | "WRONG_SIGNER" | "NO_PHONE" | "OTP_INVALID" | "OTP_EXPIRED" | "OTP_LOCKED" | "ALREADY_SIGNED", readonly attemptsLeft?: number) {
    super(code);
  }
}

export function templatePrefixFor(role: ConsentSignerRole): string {
  return role === "PATIENT" ? "adulto-" : role === "LEGAL_REPRESENTATIVE" ? "nna-representante-" : "nna-asentimiento-";
}

/** Texto vigente (última versión publicada) para un tipo de firmante. */
export async function currentTemplate(ctx: RlsContext, role: ConsentSignerRole) {
  return withRlsContext(ctx, (tx) =>
    tx.consentTemplate.findFirst({
      where: { version: { startsWith: templatePrefixFor(role) } },
      orderBy: { publishedAt: "desc" },
      select: { id: true, version: true, bodyMarkdown: true, bodySha256: true },
    }),
  );
}

export interface ConsentStatusView {
  isMinor: boolean;
  required: ConsentSignerRole[];
  signed: ConsentSignerRole[];
  pending: ConsentSignerRole[];
  complete: boolean;
}

export async function consentStatus(ctx: RlsContext, patientId: string): Promise<ConsentStatusView> {
  return withRlsContext(ctx, async (tx) => {
    const p = await tx.patient.findUnique({ where: { id: patientId }, select: { birthDate: true } });
    if (!p) throw new ConsentError("NOT_FOUND");
    const isMinor = ageYears(p.birthDate) < privacy.minorAssentRequiredUnderAge;
    const required: ConsentSignerRole[] = isMinor ? ["LEGAL_REPRESENTATIVE", "MINOR_ASSENT"] : ["PATIENT"];
    const rows = await tx.consent.findMany({ where: { patientId, status: "SIGNED" }, select: { signerRole: true } });
    const signed = [...new Set(rows.map((r) => r.signerRole))];
    const pending = required.filter((r) => !signed.includes(r));
    return { isMinor, required, signed, pending, complete: pending.length === 0 };
  });
}

export function ageYears(birth: Date, now = new Date()): number {
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const m = now.getUTCMonth() - birth.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < birth.getUTCDate())) age--;
  return age;
}

export async function startConsent(
  ctx: RlsContext & { userId: string },
  patientId: string,
  signerRole: ConsentSignerRole,
  opts: { ip: string; assentPhoneE164?: string },
): Promise<{ consentId: string; challengeId: string; sentTo: string; templateVersion: string }> {
  await enforceRateLimit(new PostgresRateLimiter(prisma.$queryRaw.bind(prisma)), "otpSend", `${ctx.userId}:${patientId}`);
  const status = await consentStatus(ctx, patientId);
  if (!status.pending.includes(signerRole)) {
    throw new ConsentError(status.signed.includes(signerRole) ? "ALREADY_SIGNED" : "WRONG_SIGNER");
  }
  // Quién puede firmar cada tipo: el adulto firma lo suyo; el apoderado firma
  // como representante y gestiona el asentimiento del menor.
  if ((signerRole === "PATIENT" && ctx.role !== "PATIENT") || (signerRole !== "PATIENT" && ctx.role !== "GUARDIAN")) {
    throw new ConsentError("WRONG_SIGNER");
  }
  const tpl = await currentTemplate(ctx, signerRole);
  if (!tpl) throw new Error(`No hay texto publicado para ${signerRole}`);

  const consentId = randomUUID();
  const { phone, signerRutHash } = await withRlsContext(ctx, async (tx) => {
    const user = await tx.user.findUnique({ where: { id: ctx.userId }, select: { phoneE164: true, rutHash: true } });
    if (signerRole === "MINOR_ASSENT") {
      const pat = await tx.patient.findUnique({ where: { id: patientId }, select: { rutHash: true } });
      return { phone: opts.assentPhoneE164 ?? user?.phoneE164 ?? null, signerRutHash: pat?.rutHash ?? null };
    }
    return { phone: user?.phoneE164 ?? null, signerRutHash: user?.rutHash ?? null };
  });
  if (!phone || !signerRutHash) throw new ConsentError("NO_PHONE");

  const code = generateNumericOtp(6);
  const notifier = otpNotifier();
  const challengeId = await withRlsContext(ctx, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO clinical_core.consents (id, patient_id, template_id, signer_role, signer_rut_hash, status)
      VALUES (${consentId}::uuid, ${patientId}::uuid, ${tpl.id}::uuid,
              ${signerRole}::clinical_core."ConsentSignerRole", ${signerRutHash}, 'PENDING_OTP')`;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT platform.otp_create(${PURPOSE}, ${consentId}::uuid, ${otpHash(code, PURPOSE, consentId)},
                                 ${notifier.channel}, ${privacy.otpTtlSeconds}::int) AS id`;
    await appendAudit(tx, {
      module: "CLINICAL",
      action: "CONSENT_OTP_SENT",
      entityType: "consent",
      entityId: consentId,
      metadata: { signerRole, template: tpl.version, channel: notifier.channel },
      ipHash: lookupHash(opts.ip, "audit:ip"),
    });
    return rows[0]!.id;
  });
  await notifier.send(phone, code, PURPOSE);
  // Solo en pruebas y mientras WhatsApp no esté conectado: el código se muestra
  // en pantalla para poder completar la firma. En producción nunca se devuelve.
  const testCode = notifier.channel === "CONSOLE" && process.env.APP_ENV === "staging" ? code : undefined;
  return { consentId, challengeId, sentTo: maskPhone(phone), templateVersion: tpl.version, ...(testCode ? { testCode } : {}) };
}

export async function signConsent(
  ctx: RlsContext & { userId: string },
  consentId: string,
  challengeId: string,
  code: string,
  meta: { ip: string; userAgent: string },
): Promise<void> {
  await enforceRateLimit(new PostgresRateLimiter(prisma.$queryRaw.bind(prisma)), "otpVerify", `${ctx.userId}:${consentId}`);
  const hash = otpHash(code, PURPOSE, consentId);
  const rows = await prisma.$queryRaw<{ status: string; attempts_left: number }[]>`
    SELECT * FROM platform.otp_verify(${challengeId}::uuid, ${PURPOSE}, ${consentId}::uuid, ${hash}, ${privacy.otpMaxAttempts}::int)`;
  const v = rows[0];
  if (!v || v.status === "NOT_FOUND") throw new ConsentError("NOT_FOUND");
  if (v.status === "EXPIRED" || v.status === "CONSUMED") throw new ConsentError("OTP_EXPIRED");
  if (v.status === "LOCKED") throw new ConsentError("OTP_LOCKED");
  if (v.status !== "OK") throw new ConsentError("OTP_INVALID", v.attempts_left);

  await withRlsContext(ctx, async (tx) => {
    const updated = await tx.$executeRaw`
      UPDATE clinical_core.consents
         SET status = 'SIGNED', otp_hash = ${hash}, signer_ip = ${meta.ip}::inet, user_agent = ${meta.userAgent.slice(0, 300)}
       WHERE id = ${consentId}::uuid AND status = 'PENDING_OTP'`;
    if (updated !== 1) throw new ConsentError("NOT_FOUND");
    const c = await tx.consent.findUnique({
      where: { id: consentId },
      select: { signerRole: true, patientId: true, template: { select: { version: true, bodySha256: true } } },
    });
    await appendAudit(tx, {
      module: "CLINICAL",
      action: "CONSENT_SIGNED",
      entityType: "consent",
      entityId: consentId,
      afterHash: c?.template.bodySha256 ?? null,
      metadata: { signerRole: c?.signerRole, template: c?.template.version, patientId: c?.patientId },
      ipHash: lookupHash(meta.ip, "audit:ip"),
    });
  });
}

/** Consentimientos del paciente (para "Mis datos"). */
export async function listConsents(ctx: RlsContext, patientId: string) {
  return withRlsContext(ctx, (tx) =>
    tx.consent.findMany({
      where: { patientId, status: { in: ["SIGNED", "REVOKED"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, signerRole: true, status: true, signedAt: true, revokedAt: true, template: { select: { version: true } } },
    }),
  );
}

/**
 * Revocación: la base solo permite pasar de SIGNED a REVOKED. Con el
 * consentimiento revocado, no se puede iniciar una nueva sesión.
 */
export async function revokeConsent(ctx: RlsContext & { userId: string }, consentId: string, ip: string): Promise<void> {
  await withRlsContext(ctx, async (tx) => {
    const n = await tx.$executeRaw`
      UPDATE clinical_core.consents SET status = 'REVOKED' WHERE id = ${consentId}::uuid AND status = 'SIGNED'`;
    if (n !== 1) throw new ConsentError("NOT_FOUND");
    await appendAudit(tx, {
      module: "CLINICAL",
      action: "CONSENT_REVOKED",
      entityType: "consent",
      entityId: consentId,
      ipHash: lookupHash(ip, "audit:ip"),
    });
  });
}
