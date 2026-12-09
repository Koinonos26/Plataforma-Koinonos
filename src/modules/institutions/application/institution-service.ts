/** Enlace de convenio, institución de origen del triaje y origen del paciente en la ficha. */
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { fieldCipher } from "@/lib/security/crypto";
import { isShareStatus, type OriginRow, type ShareStatus } from "../domain/origins";

export const OrgSlug = z.string().trim().toLowerCase().regex(/^[a-z0-9-]{3,60}$/);

export interface PublicOrg { id: string; name: string; kind: string }

/** Institución activa del enlace /c/<slug>; null si no existe. Sin sesión. */
export async function publicOrgBySlug(slug: string | undefined): Promise<PublicOrg | null> {
  const s = OrgSlug.safeParse(slug);
  if (!s.success) return null;
  const rows = await prisma.$queryRaw<PublicOrg[]>`SELECT id, name, kind FROM platform.public_org_by_slug(${s.data})`;
  return rows[0] ?? null;
}

export interface OrgLink { id: string; name: string; kind: string; access_slug: string }

/** Enlaces de convenio que la persona puede compartir. */
export async function myOrgLinks(ctx: RlsContext): Promise<OrgLink[]> {
  return withRlsContext(ctx, (tx) => tx.$queryRaw<OrgLink[]>`SELECT * FROM platform.my_org_links()`);
}

/** Por dónde llegó el paciente (solo el equipo tratante). */
export async function patientOrigins(ctx: RlsContext, patientId: string): Promise<OriginRow[]> {
  const id = z.uuid().parse(patientId);
  const rows = await withRlsContext(ctx, (tx) => tx.$queryRaw<{ source: OriginRow["source"]; org_name: string | null; org_kind: string | null; detail: string | null; since: Date }[]>`
    SELECT * FROM clinical_core.patient_origins(${id}::uuid)`);
  return rows.map((r) => ({ source: r.source, orgName: r.org_name, orgKind: r.org_kind, detail: r.detail, since: r.since }));
}

/* -------------------------------------------------------------------------- */
/* Paso 3: retorno de estado a la institución                                  */
/* -------------------------------------------------------------------------- */

export class StatusShareError extends Error {
  constructor(readonly code: "FORBIDDEN" | "ORG_NOT_LINKED") {
    super(code);
  }
}

function mapShareError(e: unknown): never {
  const m = e instanceof Error ? e.message : String(e);
  if (m.includes("STATUS_SHARE_ORG_NOT_LINKED")) throw new StatusShareError("ORG_NOT_LINKED");
  if (m.includes("FORBIDDEN")) throw new StatusShareError("FORBIDDEN");
  throw e;
}

export interface MyShare { orgId: string; orgName: string; orgKind: string; shared: boolean; grantedAt: Date | null }

/** Instituciones del paciente y si cada una puede ver su estado (paciente o representante). */
export async function myStatusShares(ctx: RlsContext, patientId: string): Promise<MyShare[]> {
  const id = z.uuid().parse(patientId);
  try {
    const rows = await withRlsContext(ctx, (tx) => tx.$queryRaw<{ org_id: string; org_name: string; org_kind: string; shared: boolean; granted_at: Date | null }[]>`
      SELECT * FROM clinical_core.my_status_shares(${id}::uuid)`);
    return rows.map((r) => ({ orgId: r.org_id, orgName: r.org_name, orgKind: r.org_kind, shared: r.shared, grantedAt: r.granted_at }));
  } catch (e) {
    return mapShareError(e);
  }
}

export const SetShareInput = z.object({ patientId: z.uuid(), orgId: z.uuid(), share: z.boolean() });

/** Autoriza o retira el retorno de estado a una institución. */
export async function setStatusShare(ctx: RlsContext, input: unknown): Promise<void> {
  const i = SetShareInput.parse(input);
  try {
    await withRlsContext(ctx, (tx) => tx.$executeRaw`SELECT clinical_core.set_status_share(${i.patientId}::uuid, ${i.orgId}::uuid, ${i.share})`);
  } catch (e) {
    mapShareError(e);
  }
}

export interface InstitutionStatusRow { shareId: string; fullName: string; status: ShareStatus; grantedAt: Date }

/** Estado de las personas que autorizaron a la institución. Solo coordinación o RR.HH. de esa institución. */
export async function institutionStatusView(ctx: RlsContext, orgId: string): Promise<InstitutionStatusRow[]> {
  const id = z.uuid().parse(orgId);
  let rows: { share_id: string; patient_id: string; full_name_enc: Uint8Array; status: string; granted_at: Date }[];
  try {
    rows = await withRlsContext(ctx, (tx) => tx.$queryRaw<typeof rows>`SELECT * FROM clinical_core.institution_status_view(${id}::uuid)`);
  } catch (e) {
    return mapShareError(e);
  }
  const c = fieldCipher();
  const out: InstitutionStatusRow[] = [];
  for (const r of rows) {
    if (!isShareStatus(r.status)) continue;
    out.push({
      shareId: r.share_id,
      fullName: await c.decryptString(Buffer.from(r.full_name_enc), `patients.full_name_enc:${r.patient_id}`),
      status: r.status,
      grantedAt: r.granted_at,
    });
  }
  return out;
}

export interface PatientShareRow { orgName: string; signerRole: string; grantedAt: Date }

/** Para el equipo tratante: instituciones que ven el estado del paciente. */
export async function patientStatusShares(ctx: RlsContext, patientId: string): Promise<PatientShareRow[]> {
  const id = z.uuid().parse(patientId);
  const rows = await withRlsContext(ctx, (tx) => tx.$queryRaw<{ org_name: string; signer_role: string; granted_at: Date }[]>`
    SELECT * FROM clinical_core.patient_status_shares(${id}::uuid)`);
  return rows.map((r) => ({ orgName: r.org_name, signerRole: r.signer_role, grantedAt: r.granted_at }));
}

/** Estado de atención de los estudiantes derivados por un colegio (resuelve la organización del colegio vía RLS). */
export async function schoolStatusView(ctx: RlsContext, schoolId: string): Promise<InstitutionStatusRow[]> {
  const id = z.uuid().parse(schoolId);
  const rows = await withRlsContext(ctx, (tx) => tx.$queryRaw<{ organization_id: string }[]>`
    SELECT organization_id FROM education.schools WHERE id = ${id}::uuid`);
  const org = rows[0]?.organization_id;
  return org ? institutionStatusView(ctx, org) : [];
}
