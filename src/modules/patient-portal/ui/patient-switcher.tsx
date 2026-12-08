import Link from "next/link";
import type { PatientSummary } from "../application/patient-service";
import { cn } from "@/shared/lib/cn";

/** Para apoderados con más de un NNA: elegir de quién es la vista. */
export function PatientSwitcher({ patients, current, base }: { patients: PatientSummary[]; current: string; base: string }) {
  if (patients.length < 2) return null;
  return (
    <nav aria-label="Elegir paciente" className="mb-6 flex flex-wrap gap-2">
      {patients.map((p) => (
        <Link key={p.id} href={`${base}?p=${p.id}` as "/portal"} aria-current={p.id === current ? "page" : undefined}
          className={cn("k-btn k-btn-ghost", p.id === current && "border-koinonos-secondary bg-koinonos-tint-secondary")}>
          {p.fullName.split(" ")[0]}
        </Link>
      ))}
    </nav>
  );
}
