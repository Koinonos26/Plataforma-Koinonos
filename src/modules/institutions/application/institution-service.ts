/** Enlace de convenio, institución de origen del triaje y origen del paciente en la ficha. */
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import type { OriginRow } from "../domain/origins";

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
