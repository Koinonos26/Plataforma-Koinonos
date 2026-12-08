import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Card, CardTitle } from "@/shared/ui/card";
import { fmtDateTime } from "@/shared/lib/format";
import { getSepFolder, SchoolError } from "@/modules/education/application/school-service";
import { monthLabel, verifySepHash } from "@/modules/education/domain/sep";
import { protocolName, type ProtocolCode } from "@/modules/education/domain/protocols";
import { segmentLabel, type SchoolSegment } from "@/modules/education/domain/school";
import { loadSchool } from "../../load";
import { SchoolNav } from "../../school-nav";

export const metadata: Metadata = { title: "Carpeta SEP" };

export default async function SepFolderPage({ params }: { params: Promise<{ schoolId: string; month: string }> }) {
  const { schoolId, month } = await params;
  const { ctx, school } = await loadSchool(schoolId, `/institucional/colegios/${schoolId}/sep/${month}`);
  const f = await getSepFolder(ctx, schoolId, month).catch((e) => { if (e instanceof SchoolError || e?.issues) notFound(); throw e; });
  const c = f.content;
  const ok = verifySepHash(c, f.sha256);

  return (
    <div>
      <div className="print:hidden"><SchoolNav schoolId={schoolId} name={school.name} current="/sep" /></div>
      <h1 className="font-display text-3xl font-bold">Carpeta de verificación PME/SEP · {monthLabel(c.mes)}</h1>
      <p className="mt-1">{c.colegio.nombre} · RBD {c.colegio.rbd} · {segmentLabel[c.colegio.segmento as SchoolSegment] ?? c.colegio.segmento} · matrícula {c.colegio.matricula}</p>
      <p className="mt-1 text-sm">Generada {fmtDateTime(f.generatedAt)} · SHA-256 <span className="font-mono break-all">{f.sha256}</span> · {ok ? "huella verificada" : "LA HUELLA NO COINCIDE"}</p>

      <div className="mt-6 space-y-6">
        <Card>
          <CardTitle>Protocolos: cumplimiento de plazos</CardTitle>
          {c.protocolos.length === 0 ? <p className="mt-2">Sin casos en el mes.</p> : (
            <table className="mt-3 w-full text-left text-sm">
              <caption className="sr-only">Casos por protocolo y pasos hechos a tiempo o con atraso</caption>
              <thead><tr className="border-b border-koinonos-border">
                <th scope="col" className="py-2 pr-2">Protocolo</th><th scope="col" className="py-2 pr-2">Abiertos en el mes</th>
                <th scope="col" className="py-2 pr-2">24 h a tiempo / atrasado</th><th scope="col" className="py-2 pr-2">48 h a tiempo / atrasado</th>
                <th scope="col" className="py-2 pr-2">10 días a tiempo / atrasado</th><th scope="col" className="py-2">Abiertos al cierre</th>
              </tr></thead>
              <tbody>
                {c.protocolos.map((p) => (
                  <tr key={p.protocolo} className="border-b border-koinonos-border">
                    <th scope="row" className="py-2 pr-2 font-normal">{protocolName[p.protocolo as ProtocolCode] ?? p.protocolo}</th>
                    <td className="py-2 pr-2">{p.abiertos_en_el_mes}</td>
                    <td className="py-2 pr-2">{p.paso_24h_a_tiempo} / {p.paso_24h_atrasado}</td>
                    <td className="py-2 pr-2">{p.paso_48h_a_tiempo} / {p.paso_48h_atrasado}</td>
                    <td className="py-2 pr-2">{p.paso_10d_a_tiempo} / {p.paso_10d_atrasado}</td>
                    <td className="py-2">{p.abiertos_al_cierre}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card>
          <CardTitle>Capacitaciones</CardTitle>
          {c.capacitaciones.length === 0 ? <p className="mt-2">Sin capacitaciones en el mes.</p> : (
            <ul className="mt-2 list-disc pl-5">{c.capacitaciones.map((t, i) => <li key={i}>{t.fecha} · {t.titulo} · {t.asistentes} asistentes{t.facilitador ? ` · ${t.facilitador}` : ""}{t.acta ? ` · acta ${t.acta}` : ""}</li>)}</ul>
          )}
        </Card>
        <Card>
          <CardTitle>Tamizaje, CICO y derivaciones</CardTitle>
          <ul className="mt-2 list-disc pl-5">
            {c.tamizajes.length === 0 ? <li>Sin tamizajes cargados en el mes.</li> : c.tamizajes.map((t) => <li key={`${t.anio}-${t.corte}`}>Tamizaje {t.anio}, corte {t.corte}: {t.cursos} cursos, {t.respondentes} respuestas.</li>)}
            <li>CICO: {c.cico.estudiantes_activos} estudiantes, {c.cico.registros_diarios} registros diarios{c.cico.promedio_logro_pct !== null ? `, logro promedio ${c.cico.promedio_logro_pct} %` : ""}.</li>
            <li>Fast-Track Tramo 3: {c.fast_track.emitidos} códigos emitidos, {c.fast_track.canjeados} usados.</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
