/**
 * IDOK-42 · casos de uso.
 *
 * Administración de Koinonos: crea campañas, rota el token del QR, define
 * fusiones de unidades y ve el reporte en todo momento.
 * Administración del cliente (Campo, institución): ve sus campañas, el avance
 * total y el reporte solo después del cierre.
 * Persona que responde: sin cuenta; usa el token del QR mediante la conexión
 * `koinonos_survey` (survey-db.ts). No se guarda usuario, RUT, correo ni IP.
 */
import { z } from "zod";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import QRCode from "qrcode";
import { idok42 } from "@/config/koinonos.config";
import { CreateCampaignInput, groupReport, IdokSubmission, QrToken, Thresholds, thresholdsSnapshot, type CalibrationStatus, type IdokBlock, type ReportRow, type SurveyForm } from "../domain/idok";
import { surveyQuery } from "../infrastructure/survey-db";

export type OrgCtx = RlsContext & { userId: string };

export class IdokError extends Error {
  constructor(readonly code: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT" | "INVALID", message?: string) {
    super(message ?? code);
  }
}

const uuid = z.uuid();

function mapDbError(e: unknown): never {
  const m = e instanceof Error ? e.message : String(e);
  if (/IDOK_REPORT_AFTER_CLOSE/.test(m)) throw new IdokError("CONFLICT", "El informe estará disponible al día siguiente del cierre de la encuesta.");
  if (/IDOK_CAMPAIGN_CLOSED/.test(m)) throw new IdokError("CONFLICT", "La encuesta no está abierta en este momento.");
  if (/IDOK_CAMPAIGN_NOT_FOUND/.test(m)) throw new IdokError("NOT_FOUND", "El código QR no es válido o fue reemplazado.");
  if (/IDOK_MISSING_ITEMS/.test(m)) throw new IdokError("INVALID", "Faltan respuestas. Revisa que hayas contestado todas las preguntas.");
  if (/IDOK_UNEXPECTED_ITEMS|IDOK_ANSWERS_INVALID|IDOK_TYPE_INVALID|IDOK_UNIT_INVALID|fuera de escala|exclusivo/.test(m)) {
    throw new IdokError("INVALID", "Las respuestas no corresponden a esta encuesta.");
  }
  if (/IDOK_ITEM_HAS_ANSWERS/.test(m)) throw new IdokError("CONFLICT", "El ítem ya tiene respuestas y no se puede modificar.");
  if (/IDOK_MERGE_OTHER_CAMPAIGN/.test(m)) throw new IdokError("INVALID", "Solo se puede fusionar con una unidad de la misma campaña.");
  if (/IDOK_CLIENT_NOT_FOUND/.test(m)) throw new IdokError("INVALID", "La organización cliente no existe o está inactiva.");
  if (/FORBIDDEN|ADMIN_ONLY|42501|permission denied/.test(m)) throw new IdokError("FORBIDDEN");
  throw e;
}

const isStaff = (ctx: OrgCtx) => ctx.role === "ADMIN" || ctx.role === "SUPER_ADMIN";
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/* ------------------------------------------------------------- clientes */

/** Organizaciones que la persona puede ver como cliente (o todas, si es staff). */
export async function myClients(ctx: OrgCtx) {
  return withRlsContext(ctx, async (tx) => {
    if (isStaff(ctx) || ctx.role === "FINANCE") {
      return tx.organization.findMany({
        where: { isActive: true, kind: { in: ["CONVENIO_UNION_CHILENA", "CHURCH_FIELD", "COMPANY", "UNIVERSITY", "CLINIC"] } },
        select: { id: true, name: true, kind: true }, orderBy: { name: "asc" },
      });
    }
    const ids = await tx.$queryRaw<{ organization_id: string }[]>`
      SELECT organization_id FROM platform.user_roles
       WHERE user_id = ${ctx.userId}::uuid AND role = 'ORG_CLIENT_ADMIN' AND revoked_at IS NULL AND organization_id IS NOT NULL`;
    return tx.organization.findMany({ where: { id: { in: ids.map((r) => r.organization_id) } }, select: { id: true, name: true, kind: true }, orderBy: { name: "asc" } });
  });
}

/* ------------------------------------------------------------- campañas */

export interface CampaignSummary {
  id: string; title: string; clientId: string; clientName: string; opensOn: string; closesOn: string;
  includesPastoral: boolean; units: number; responses: number; status: "PROGRAMADA" | "ABIERTA" | "CERRADA";
}

function campaignStatus(opens: string, closes: string, today: string): CampaignSummary["status"] {
  if (today < opens) return "PROGRAMADA";
  return today > closes ? "CERRADA" : "ABIERTA";
}

export function chileToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export async function listCampaigns(ctx: OrgCtx): Promise<CampaignSummary[]> {
  return withRlsContext(ctx, async (tx) => {
    // RLS idok_campaign_read: staff ve todas; el cliente, solo las suyas.
    const rows = await tx.idokCampaign.findMany({
      select: { id: true, title: true, clientRef: true, opensOn: true, closesOn: true, includesPastoral: true, _count: { select: { units: true } } },
      orderBy: { opensOn: "desc" },
    });
    const orgs = await tx.organization.findMany({ where: { id: { in: rows.map((r) => r.clientRef) } }, select: { id: true, name: true } });
    const name = new Map(orgs.map((o) => [o.id, o.name]));
    const today = chileToday();
    const out: CampaignSummary[] = [];
    for (const r of rows) {
      const [p] = await tx.$queryRaw<{ n: number }[]>`SELECT org_anonymous.idok_progress(${r.id}::uuid) AS n`;
      const opens = dayKey(r.opensOn), closes = dayKey(r.closesOn);
      out.push({
        id: r.id, title: r.title, clientId: r.clientRef, clientName: name.get(r.clientRef) ?? "—", opensOn: opens, closesOn: closes,
        includesPastoral: r.includesPastoral, units: r._count.units, responses: p?.n ?? 0, status: campaignStatus(opens, closes, today),
      });
    }
    return out;
  }).catch(mapDbError);
}

export async function createCampaign(ctx: OrgCtx, input: unknown) {
  const v = CreateCampaignInput.parse(input);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ campaign_id: string; qr_token: string }[]>`
      SELECT * FROM org_anonymous.create_idok_campaign(${v.clientId}::uuid, ${v.title}, ${v.opensOn}::date, ${v.closesOn}::date,
                                                       ${v.includesPastoral}, ${v.units}::text[], ${idok42.instrumentVersion},
                                                       ${JSON.stringify(thresholdsSnapshot(idok42.bands))}::jsonb, ${idok42.bands.calibrationStatus})`;
    return { campaignId: r!.campaign_id, qrToken: r!.qr_token };
  }).catch(mapDbError);
}

export async function getCampaign(ctx: OrgCtx, campaignId: string) {
  const id = uuid.parse(campaignId);
  return withRlsContext(ctx, async (tx) => {
    const c = await tx.idokCampaign.findUnique({
      where: { id },
      select: {
        id: true, title: true, clientRef: true, opensOn: true, closesOn: true, includesPastoral: true,
        instrumentVersion: true, calibrationStatus: true,
        qrToken: isStaff(ctx), units: { select: { id: true, label: true, mergeIntoUnitId: true }, orderBy: { label: "asc" } },
      },
    });
    if (!c) throw new IdokError("NOT_FOUND");
    const org = await tx.organization.findUnique({ where: { id: c.clientRef }, select: { name: true } });
    const [p] = await tx.$queryRaw<{ n: number }[]>`SELECT org_anonymous.idok_progress(${id}::uuid) AS n`;
    const opens = dayKey(c.opensOn), closes = dayKey(c.closesOn);
    return {
      id: c.id, title: c.title, clientId: c.clientRef, clientName: org?.name ?? "—", opensOn: opens, closesOn: closes, includesPastoral: c.includesPastoral,
      qrToken: "qrToken" in c ? (c.qrToken as string) : null, units: c.units, responses: p?.n ?? 0,
      instrumentVersion: c.instrumentVersion, calibrationStatus: c.calibrationStatus as CalibrationStatus,
      status: campaignStatus(opens, closes, chileToday()),
    };
  }).catch(mapDbError);
}

export async function rotateToken(ctx: OrgCtx, campaignId: string) {
  const id = uuid.parse(campaignId);
  return withRlsContext(ctx, async (tx) => {
    const [r] = await tx.$queryRaw<{ t: string }[]>`SELECT org_anonymous.rotate_idok_token(${id}::uuid) AS t`;
    return { qrToken: r!.t };
  }).catch(mapDbError);
}

export const MergeInput = z.object({ unitId: z.uuid(), intoUnitId: z.uuid().nullable() });

export async function setUnitMerge(ctx: OrgCtx, input: unknown) {
  const v = MergeInput.parse(input);
  if (v.unitId === v.intoUnitId) throw new IdokError("INVALID", "Una unidad no puede fusionarse consigo misma.");
  return withRlsContext(ctx, async (tx) => {
    await tx.$executeRaw`SELECT org_anonymous.set_unit_merge(${v.unitId}::uuid, ${v.intoUnitId}::uuid)`;
    return { ok: true };
  }).catch(mapDbError);
}

/** Reporte k-anónimo agrupado, con prueba de k para el paquete de privacidad. */
export async function campaignReport(ctx: OrgCtx, campaignId: string) {
  const id = uuid.parse(campaignId);
  return withRlsContext(ctx, async (tx) => {
    const rows = await tx.$queryRaw<{ group_label: string; respondents: number; block: IdokBlock; block_respondents: number; mean_score: string; merged_units: number }[]>`
      SELECT * FROM org_anonymous.idok_report(${id}::uuid, 5)`;
    const [proof] = await tx.$queryRaw<{ min_group: number | null; min_block: number | null; groups: number; compliant: boolean }[]>`
      SELECT * FROM org_anonymous.k_anonymity_proof(${id}::uuid, 5)`;
    const c = await tx.idokCampaign.findUnique({ where: { id }, select: { thresholdsJson: true, calibrationStatus: true, instrumentVersion: true } });
    if (!c) throw new IdokError("NOT_FOUND");
    const thresholds = Thresholds.parse(c.thresholdsJson);
    const mapped: ReportRow[] = rows.map((r) => ({
      groupLabel: r.group_label, respondents: r.respondents, block: r.block, blockRespondents: r.block_respondents,
      mean: Number(r.mean_score), mergedUnits: r.merged_units,
    }));
    return {
      groups: groupReport(mapped, thresholds), proof: proof ?? null, thresholds,
      calibrationStatus: c.calibrationStatus as CalibrationStatus, instrumentVersion: c.instrumentVersion,
    };
  }).catch(mapDbError);
}

/* --------------------------------------------------------------- QR */

/** SVG del QR que apunta a la encuesta pública. */
export async function qrSvg(token: string, baseUrl: string): Promise<string> {
  const t = QrToken.parse(token);
  return QRCode.toString(`${baseUrl.replace(/\/$/, "")}/e/${t}`, { type: "svg", errorCorrectionLevel: "M", margin: 2, width: 320 });
}

/* ------------------------------------------------------- encuesta pública */

export async function publicForm(token: string): Promise<SurveyForm | null> {
  const t = QrToken.safeParse(token);
  if (!t.success) return null;
  const [r] = await surveyQuery<{ f: SurveyForm | null }>("SELECT org_anonymous.survey_form($1) AS f", [t.data]);
  return r?.f ?? null;
}

export async function submitResponse(token: string, input: unknown): Promise<void> {
  const t = QrToken.safeParse(token);
  if (!t.success) throw new IdokError("NOT_FOUND", "El código QR no es válido o fue reemplazado.");
  const v = IdokSubmission.parse(input);
  await surveyQuery("SELECT org_anonymous.submit_idok($1, $2::uuid, $3, $4::jsonb)",
    [t.data, v.unitId, v.respondentType, JSON.stringify(v.answers)]).catch(mapDbError);
}
