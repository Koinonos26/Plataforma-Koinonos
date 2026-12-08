import type { Metadata } from "next";
import { Alert } from "@/shared/ui/alert";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { clp, fmtDate } from "@/shared/lib/format";
import { ola1 } from "@/config/koinonos.config";
import { portalContext } from "@/modules/patient-portal/ui/portal-context";
import { PatientSwitcher } from "@/modules/patient-portal/ui/patient-switcher";
import { enabledPrograms, openCraftGroups } from "@/modules/ola1/application/programs-service";
import { modalityLabel } from "@/modules/ola1/domain/programs";
import { CraftJoinForm } from "@/modules/ola1/ui/program-forms";

export const metadata: Metadata = { title: "Grupos para familias" };

/** CRAFT: grupos para familias de personas con consumo problemático. */
export default async function CraftPortalPage({ searchParams }: { searchParams: Promise<{ p?: string }> }) {
  const sp = await searchParams;
  if (!(await enabledPrograms()).craft) return <Alert tone="info">Los grupos para familias estarán disponibles pronto.</Alert>;
  const { ctx, patients, patient } = await portalContext(sp.p);
  if (!patient) return <Alert tone="info">Primero completa la ficha en <a className="underline" href="/portal">Mi camino</a>.</Alert>;
  const groups = await openCraftGroups(ctx);
  return (
    <div className="space-y-6">
      <PatientSwitcher patients={patients} current={patient.id} base="/portal/craft" />
      <h1 className="font-display text-3xl font-bold">Grupos para familias</h1>
      <Card>
        <CardTitle>¿Alguien que quieres tiene problemas con el alcohol u otras drogas?</CardTitle>
        <CardDescription>
          En estos grupos aprendes formas concretas de cuidarte, mejorar la comunicación y aumentar las posibilidades de que tu ser querido acepte ayuda.
          Tu ser querido no necesita saberlo ni inscribirse.
        </CardDescription>
        {groups.length === 0 ? <p className="mt-4">No hay grupos abiertos en este momento.</p> : (
          <>
            <ul className="mt-4 divide-y divide-koinonos-border">
              {groups.map((g) => (
                <li key={g.id} className="py-2">
                  <strong>{g.title}</strong> · desde {fmtDate(g.starts_on)} · {g.sessions_planned} sesiones de {g.session_minutes} min · {modalityLabel[g.modality]} · {g.seats_left > 0 ? `${g.seats_left} cupos` : "sin cupos"}
                </li>
              ))}
            </ul>
            <p className="mt-4 text-sm">
              Valor por familia: {clp(ola1.craft.prices.CRAFT_GENERAL.totalClp)} en {ola1.craft.prices.CRAFT_GENERAL.installments} cuotas
              de {clp(ola1.craft.prices.CRAFT_GENERAL.installmentClp)}. Si tu familiar está en el Plan S6 Libertad, el equipo aplica la tarifa
              preferente de {clp(ola1.craft.prices.CRAFT_S6_PREFERENTE.totalClp)} ({ola1.craft.prices.CRAFT_S6_PREFERENTE.installments} cuotas
              de {clp(ola1.craft.prices.CRAFT_S6_PREFERENTE.installmentClp)}). Después de inscribirte, el pago aparece en Mis planes.
            </p>
            <div className="mt-4"><CraftJoinForm patientId={patient.id} groups={groups.map((g) => ({ id: g.id, title: g.title, seatsLeft: g.seats_left }))} /></div>
          </>
        )}
      </Card>
      <Alert tone="warning">Si tu ser querido está en riesgo inmediato, llama al 131 (SAMU) o al <a className="underline" href="tel:*4141">*4141</a>.</Alert>
    </div>
  );
}
