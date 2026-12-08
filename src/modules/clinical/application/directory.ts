/**
 * Directorio de profesionales (nombre visible, profesión y RNPI verificado).
 * Usa clinical_core.practitioner_directory(): platform.users solo es legible
 * por su titular, así que el nombre de otro profesional se obtiene por aquí.
 */
import type { Prisma } from "@/generated/prisma/client";

export interface DirectoryEntry {
  id: string;
  displayName: string;
  profession: string;
  specialties: string[];
  rnpi: string | null;
  rnpiVerified: boolean;
  acceptsMinors: boolean;
  canPrescribe: boolean;
}

interface Row {
  id: string; display_name: string; profession: string; specialties: string[];
  rnpi_number: string | null; rnpi_verified: boolean; accepts_minors: boolean; can_prescribe: boolean;
}

export async function practitionerDirectory(tx: Prisma.TransactionClient, ids?: string[]): Promise<DirectoryEntry[]> {
  if (ids && ids.length === 0) return [];
  const rows = ids
    ? await tx.$queryRaw<Row[]>`SELECT * FROM clinical_core.practitioner_directory(${ids}::uuid[])`
    : await tx.$queryRaw<Row[]>`SELECT * FROM clinical_core.practitioner_directory(NULL)`;
  return rows.map((r) => ({
    id: r.id, displayName: r.display_name, profession: r.profession, specialties: r.specialties ?? [],
    rnpi: r.rnpi_number, rnpiVerified: r.rnpi_verified, acceptsMinors: r.accepts_minors, canPrescribe: r.can_prescribe,
  }));
}

export function directoryNames(entries: DirectoryEntry[]): Map<string, string> {
  return new Map(entries.map((e) => [e.id, `${e.displayName} (${e.profession})`]));
}
