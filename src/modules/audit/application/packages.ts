/** Centro de auditoría: verificación de la cadena y exportación de paquetes. */
import { withRlsContext } from "@/lib/db/rls";
import type { UserRole } from "@/generated/prisma/enums";
import { buildZip } from "@/shared/lib/zip";
import { rowsToCsv, type CsvValue } from "@/shared/lib/csv";
import { AUDIT_PACKAGES, buildManifest, sha256Hex, type AuditPackage, type ManifestFile } from "../domain/packages";

export interface AuditorCtx { userId: string; role: UserRole }

export async function verifyChain(ctx: AuditorCtx) {
  return withRlsContext(ctx, async (tx) => {
    const broken = await tx.$queryRaw<{ broken_seq: bigint; expected_hash: string; stored_hash: string }[]>`SELECT * FROM audit_core.verify_chain()`;
    const stats = await tx.$queryRaw<{ n: bigint; last: Date | null }[]>`SELECT count(*) AS n, max(occurred_at) AS last FROM audit_core.audit_logs`;
    const n = stats[0]?.n ?? 0n;
    const last = stats[0]?.last ?? null;
    const recent = await tx.$queryRaw<{ occurred_at: Date; entity_id: string; after_hash: string | null; metadata: { from?: string; to?: string; chain_ok?: boolean } }[]>`
      SELECT occurred_at, entity_id, after_hash, metadata FROM audit_core.audit_logs
       WHERE action = 'AUDIT_PACKAGE_EXPORTED' ORDER BY seq DESC LIMIT 10`;
    return {
      ok: broken.length === 0,
      brokenSeq: broken[0] ? Number(broken[0].broken_seq) : null,
      rows: Number(n),
      lastEventAt: last,
      recentExports: recent,
    };
  });
}

export async function exportPackage(ctx: AuditorCtx, pkg: AuditPackage, from: Date, to: Date) {
  return withRlsContext(ctx, async (tx) => {
    const files: { name: string; data: Buffer }[] = [];
    const manifestFiles: ManifestFile[] = [];
    let brokenSeq: number | null = null;
    for (const ds of AUDIT_PACKAGES[pkg].datasets) {
      const rows = await tx.$queryRaw<{ r: Record<string, CsvValue> }[]>`SELECT r FROM audit_core.export_dataset(${ds}, ${from}, ${to}) r`;
      const data = rows.map((x) => x.r);
      if (ds === "chain_verification" && data[0]) brokenSeq = Number(data[0].broken_seq);
      const csv = Buffer.from(`﻿${data.length ? rowsToCsv(data) : "sin_registros\r\n"}`, "utf8");
      files.push({ name: `${ds}.csv`, data: csv });
      manifestFiles.push({ name: `${ds}.csv`, rows: data.length, sha256: sha256Hex(csv) });
    }
    const manifest = buildManifest(pkg, from, to, new Date(), manifestFiles, brokenSeq);
    files.push({ name: "manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2), "utf8") });
    const zip = buildZip(files);
    const sha = sha256Hex(zip);
    await tx.$executeRaw`SELECT audit_core.log_package_export(${pkg}, ${from}, ${to}, ${sha}, ${manifest.chainOk})`;
    return { zip, sha256: sha, manifest };
  });
}
