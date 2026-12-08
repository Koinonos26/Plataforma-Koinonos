import type { Metadata } from "next";
import Link from "next/link";
import { Card, CardDescription, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { listProtocolCases } from "@/modules/education/application/school-service";
import { protocolName, protocolStatusLabel, stepNames, stepStateLabel } from "@/modules/education/domain/protocols";
import { OpenProtocolForm } from "@/modules/education/ui/school-forms";
import { loadSchool } from "../load";
import { SchoolNav } from "../school-nav";

export const metadata: Metadata = { title: "Protocolos" };

const stateClass = { A_TIEMPO: "text-light-green", ATRASADO: "text-light-yellow", PENDIENTE: "", VENCIDO: "font-semibold text-light-red" } as const;

export default async function ProtocolosPage({ params, searchParams }: { params: Promise<{ schoolId: string }>; searchParams: Promise<{ todos?: string }> }) {
  const { schoolId } = await params;
  const all = (await searchParams).todos === "1";
  const { ctx, school } = await loadSchool(schoolId, `/institucional/colegios/${schoolId}/protocolos`);
  const cases = await listProtocolCases(ctx, schoolId, { includeClosed: all });

  return (
    <div>
      <SchoolNav schoolId={schoolId} name={school.name} current="/protocolos" />
      <h1 className="font-display text-3xl font-bold">Protocolos obligatorios</h1>
      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_24rem]">
        <Card>
          <CardTitle>{all ? "Todos los casos" : "Casos abiertos"}</CardTitle>
          <CardDescription>
            <Link href={`/institucional/colegios/${schoolId}/protocolos${all ? "" : "?todos=1"}`} className="underline">{all ? "Ver solo abiertos" : "Incluir cerrados"}</Link>
          </CardDescription>
          {cases.length === 0 ? <p className="mt-3">No hay casos.</p> : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Casos de protocolo con el estado de cada plazo</caption>
                <thead><tr className="border-b border-koinonos-border">
                  <th scope="col" className="py-2 pr-3">Caso</th><th scope="col" className="py-2 pr-3">Abierto</th>
                  {stepNames.map((n) => <th key={n} scope="col" className="py-2 pr-3">{n}</th>)}
                  <th scope="col" className="py-2">Estado</th>
                </tr></thead>
                <tbody>
                  {cases.map((c) => (
                    <tr key={c.id} className="border-b border-koinonos-border align-top">
                      <th scope="row" className="py-2 pr-3 font-normal">
                        <Link href={`/institucional/colegios/${schoolId}/protocolos/${c.id}`} className="font-semibold underline-offset-4 hover:underline">{protocolName[c.protocol]}</Link>
                        <span className="block">{c.studentRef}{c.courseLabel ? ` · ${c.courseLabel}` : ""}</span>
                      </th>
                      <td className="py-2 pr-3">{fmtDateTime(c.openedAt)}</td>
                      {c.steps.map((st, i) => <td key={i} className={`py-2 pr-3 ${stateClass[st]}`}>{stepStateLabel[st]}</td>)}
                      <td className="py-2">{protocolStatusLabel[c.status]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card>
          <CardTitle>Abrir caso</CardTitle>
          <CardDescription>Los plazos los fija el sistema al abrir el caso.</CardDescription>
          <div className="mt-4"><OpenProtocolForm schoolId={schoolId} /></div>
        </Card>
      </div>
    </div>
  );
}
