import { craftPriceLabel, type CraftPriceCode } from "@/modules/ola1/domain/programs";
import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { Alert } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { portalContext, withP } from "@/modules/patient-portal/ui/portal-context";
import { PatientSwitcher } from "@/modules/patient-portal/ui/patient-switcher";
import { PatientForm } from "@/modules/patient-portal/ui/patient-form";
import { MiCaminoChart } from "@/modules/patient-portal/ui/mi-camino-chart";
import { portalOverview } from "@/modules/patient-portal/application/patient-service";
import { listNotifications } from "@/modules/patient-portal/application/notifications-service";
import { ActionButton } from "@/modules/clinical/ui/action-button";
import { fmtDateTime } from "@/shared/lib/format";
import { caminoMessage } from "@/modules/patient-portal/domain/rom";
import { plans, type PlanCode } from "@/config/koinonos.config";
import { myStatusShares } from "@/modules/institutions/application/institution-service";
import { StatusShareCard } from "@/modules/institutions/ui/status-share-card";

export const metadata: Metadata = { title: "Mi camino" };

const instrumentName = { PHQ9: "Ánimo (PHQ-9)", GAD7: "Ansiedad (GAD-7)", BAT12: "Desgaste (BAT-12)", PHQ4: "PHQ-4" } as const;

export default async function PortalHome({ searchParams }: { searchParams: Promise<{ p?: string; plan?: string }> }) {
  const sp = await searchParams;
  const { ctx, role, patients, patient } = await portalContext(sp.p);

  if (!patient) {
    return (
      <Card className="mx-auto max-w-2xl">
        <CardTitle>{role === "GUARDIAN" ? "Registra al niño, niña o adolescente" : "Completa tu ficha"}</CardTitle>
        <CardDescription>Con estos datos preparamos tu primera sesión. Después firmarás el consentimiento informado.</CardDescription>
        <div className="mt-6"><PatientForm role={role} /></div>
      </Card>
    );
  }

  const [o, notices, shares] = await Promise.all([portalOverview(ctx, patient.id), listNotifications(ctx, patient.id), myStatusShares(ctx, patient.id)]);
  const chosen = sp.plan && sp.plan in plans ? (sp.plan as PlanCode) : null;

  return (
    <div className="space-y-6">
      <PatientSwitcher patients={patients} current={patient.id} base="/portal" />
      <header>
        <h1 className="font-display text-3xl font-bold sm:text-4xl">{patient.isSelf ? `Hola, ${patient.fullName.split(" ")[0]}` : `Camino de ${patient.fullName.split(" ")[0]}`}</h1>
        <p className="mt-2 font-serif text-lg text-koinonos-ink-soft">{patient.isSelf ? "Este es tu camino de bienestar: tus avances, tu plan y lo que sigue." : "Sus avances, su plan y lo que sigue."}</p>
      </header>

      {!o.consent.complete && (
        <Alert tone="warning" title="Falta firmar el consentimiento informado">
          <p>Es obligatorio antes de la primera sesión{o.consent.isMinor ? ": firma del representante legal y asentimiento del menor." : "."}</p>
          <Link className="k-btn k-btn-cta mt-3" href={withP("/portal/consentimiento", patient) as "/portal"}>Firmar ahora</Link>
        </Alert>
      )}

      {chosen && (
        <Alert tone="info" title={`Elegiste: ${plans[chosen].name}`}>
          <Link className="font-semibold underline" href={`/portal/planes?p=${patient.id}&plan=${chosen}` as "/portal"}>Revisa el detalle y el abono D0</Link>. El pago en línea se habilita en la próxima versión.
        </Alert>
      )}

      {notices.items.length > 0 && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Avisos {notices.unread > 0 && <Badge>{notices.unread} sin leer</Badge>}</CardTitle>
            {notices.unread > 0 && <ActionButton path="/api/portal/avisos" body={{ patientId: patient.id }} label="Marcar todos como leídos" variant="ghost" />}
          </div>
          <ul className="mt-3 space-y-3">
            {notices.items.map((n) => (
              <li key={n.id} className={n.read ? "" : "font-semibold"}>
                <p>{n.link ? <Link className="underline" href={withP(n.link, patient) as "/portal"}>{n.title}</Link> : n.title}</p>
                <p className="text-sm font-normal">{n.body}</p>
                <p className="text-xs font-normal">{fmtDateTime(n.createdAt)}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <StatusShareCard patientId={patient.id} isSelf={patient.isSelf} shares={shares} />

      {o.pendingRom.length > 0 && (
        <Card>
          <CardTitle>Cuestionarios pendientes</CardTitle>
          <CardDescription>Respóndelos antes de tu sesión. Toman 2 a 3 minutos.</CardDescription>
          <ul className="mt-4 space-y-2">
            {o.pendingRom.map((r) => (
              <li key={r.id}>
                <Link className="k-btn k-btn-primary" href={`/portal/rom/${r.id}?p=${patient.id}` as "/portal"}>
                  {instrumentName[r.instrument]} · sesión {r.sessionNumber}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <CardTitle>Mi Camino</CardTitle>
        <CardDescription>{caminoMessage(o.camino)}</CardDescription>
        <div className="mt-4"><MiCaminoChart series={o.camino} /></div>
      </Card>

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardTitle>Bitácora de hábitos</CardTitle>
          <CardDescription>15 segundos al día: sueño, luz solar, pantallas, alimentación y movimiento.</CardDescription>
          <p className="mt-4">
            {o.habits.summary.streak > 0 ? <Badge>{o.habits.summary.streak} {o.habits.summary.streak === 1 ? "día seguido" : "días seguidos"}</Badge> : "Aún no registras hábitos esta semana."}
          </p>
          <Link className="k-btn k-btn-primary mt-4" href={withP("/portal/bitacora", patient) as "/portal"}>Registrar hoy</Link>
        </Card>
        <Card>
          <CardTitle>Mi plan</CardTitle>
          {o.carePlans.length === 0 ? (
            <>
              <CardDescription>Aún no tienes un plan activo.</CardDescription>
              <Link className="k-btn k-btn-cta mt-4" href={withP("/portal/planes", patient) as "/portal"}>Ver los dos caminos</Link>
            </>
          ) : (
            <ul className="mt-3 space-y-2">
              {o.carePlans.map((c) => (
                <li key={c.id}><span className="font-semibold">{plans[c.planCode as PlanCode]?.name ?? craftPriceLabel[c.planCode as CraftPriceCode] ?? c.planCode}</span> · {c.status === "ACTIVE" ? "activo" : "pendiente de pago"}</li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
