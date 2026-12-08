import { redirect } from "next/navigation";
import { getSession } from "@/modules/identity/infrastructure/next-session";
import { listMyPatients, type PatientSummary, type UserCtx } from "../application/patient-service";

/**
 * Contexto común de las páginas del portal: sesión, fichas visibles y la
 * ficha seleccionada (?p=). El proxy ya exigió sesión; esto es defensa extra.
 */
export async function portalContext(selected?: string): Promise<{
  ctx: UserCtx;
  name: string;
  role: "PATIENT" | "GUARDIAN";
  patients: PatientSummary[];
  patient: PatientSummary | null;
}> {
  const s = await getSession();
  if (!s || (s.role !== "PATIENT" && s.role !== "GUARDIAN")) redirect("/ingresar?next=/portal");
  const ctx = { userId: s.sub, role: s.role };
  const patients = await listMyPatients(ctx);
  const patient = patients.find((p) => p.id === selected) ?? patients[0] ?? null;
  return { ctx, name: s.name, role: s.role, patients, patient };
}

export const withP = (path: string, p: PatientSummary | null) => (p ? `${path}?p=${p.id}` : path);
