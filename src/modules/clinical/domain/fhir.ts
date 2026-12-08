/**
 * Exportador HL7 FHIR R4 de la ficha clínica.
 *
 * Genera un Bundle de tipo "collection" con Patient, Practitioner, Encounter,
 * Condition (CIE-10 / CIE-10-MC para DSM-5-TR), Observation (ROM),
 * MedicationRequest, Consent y DocumentReference (evoluciones y adendas firmadas).
 *
 * Perfiles chilenos (Guía Core-CL de HL7 Chile, paquete hl7.fhir.cl.clcore,
 * contrastado el 07-12-2026 con las definiciones publicadas de CorePacienteCl
 * y CorePrestadorCl):
 *  - Patient:      {base}/StructureDefinition/CorePacienteCl; RUN con tipo
 *                  CSCodigoDNI "NNCHL" y system http://regcivil.cl/Validacion/RUN.
 *  - Practitioner: {base}/StructureDefinition/CorePrestadorCl; slice run (tipo
 *                  CSTipoIdentificador "01") y slice rnpi (tipo "13") con system
 *                  https://rnpi.superdesalud.gob.cl, use official (regla aprobada).
 *  - Segundo apellido: extensión {base}/StructureDefinition/SegundoApellido en name.family.
 * Base y sistemas vienen de koinonos.config.ts (fhir). La validación con el HL7
 * FHIR Validator CLI contra hl7.fhir.cl.clcore es compuerta obligatoria antes de
 * producción y CENS (npm run fhir:validate).
 *
 * Función pura: recibe datos ya descifrados y devuelve JSON. No accede a la base.
 */

import { fhir } from "@/config/koinonos.config";
import { CS_COMUNA, CS_REGION, regionesCl, resolveCommune, resolveRegion } from "./cl-dpa";

export const CORE_CL = fhir.coreClBase;
export const RUN_SYSTEM = fhir.runSystem;
export const RNPI_SYSTEM = fhir.rnpiSystem;
export const SEGUNDO_APELLIDO_URL = `${CORE_CL}/StructureDefinition/SegundoApellido`;
/** Códigos de CSTipoIdentificador que discriminan los slices de Practitioner.identifier. */
export const practitionerIdType = { RUN: "01", RNPI: "13" } as const;
export const ICD10_SYSTEM = "http://hl7.org/fhir/sid/icd-10";
export const ICD10CM_SYSTEM = "http://hl7.org/fhir/sid/icd-10-cm";
export const LOINC = "http://loinc.org";

/** Códigos LOINC del puntaje total de cada instrumento ROM. BAT-12 no tiene código LOINC. */
export const romLoinc: Record<string, { code: string; display: string } | null> = {
  PHQ9: { code: "44261-6", display: "Patient Health Questionnaire 9 item (PHQ-9) total score [Reported]" },
  GAD7: { code: "70274-6", display: "Generalized anxiety disorder 7 item (GAD-7) total score [Reported.PHQ]" },
  PHQ4: { code: "69724-3", display: "Patient Health Questionnaire-4 (PHQ-4) total score [Reported.PHQ]" },
  BAT12: null,
};

export interface FhirExportInput {
  generatedAt: Date;
  patient: {
    id: string;
    run: string;
    fullName: string;
    birthDate: string;
    sexAtBirth: string | null;
    region: string | null;
    commune: string | null;
    insurance: string;
  };
  practitioners: { id: string; name: string; rnpi: string | null; run: string | null; profession: string }[];
  encounters: {
    id: string;
    practitionerId: string;
    status: string;
    modality: string;
    serviceKind: string;
    startsAt: Date;
    endsAt: Date;
  }[];
  conditions: { id: string; system: "ICD10" | "DSM5TR"; code: string; label: string; recordedAt: Date; resolvedAt: Date | null }[];
  observations: { id: string; instrument: string; total: number; sessionNumber: number; completedAt: Date }[];
  medications: {
    id: string;
    practitionerId: string;
    kind: "SIMPLE" | "RETAINED" | "CHEQUE";
    issuedAt: Date;
    /** null = tratamiento permanente. */
    validUntil: string | null;
    isPermanent: boolean;
    /** Retenida y cheque: true cuando ya tienen FEA. */
    signed: boolean;
    verificationCode: string;
    items: { drug: string; presentation: string; dose: string; frequency: string; durationDays: number; quantity: string; instructions?: string }[];
  }[];
  consents: { id: string; status: string; signerRole: string; templateVersion: string; signedAt: Date | null; revokedAt: Date | null }[];
  documents: {
    id: string;
    practitionerId: string;
    title: string;
    signedAt: Date;
    text: string;
    sha256: string;
    encounterId: string | null;
    addenda: { id: string; practitionerId: string; signedAt: Date; text: string; sha256: string }[];
  }[];
}

type Resource = Record<string, unknown> & { resourceType: string; id: string };

const ref = (type: string, id: string) => ({ reference: `urn:uuid:${id}`, type });
const iso = (d: Date) => d.toISOString();
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** "Ana María Pérez Soto" → given [Ana, María], family Pérez (segundo apellido en extensión Core-CL). */
export function splitChileanName(full: string): { given: string[]; family: string; mothersFamily?: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length === 1) return { given: [], family: parts[0]! };
  if (parts.length === 2) return { given: [parts[0]!], family: parts[1]! };
  if (parts.length === 3) return { given: [parts[0]!], family: parts[1]!, mothersFamily: parts[2]! };
  return { given: parts.slice(0, -2), family: parts[parts.length - 2]!, mothersFamily: parts[parts.length - 1]! };
}

function humanName(full: string) {
  const n = splitChileanName(full);
  return {
    use: "official",
    family: n.family,
    ...(n.mothersFamily
      ? { _family: { extension: [{ url: SEGUNDO_APELLIDO_URL, valueString: n.mothersFamily }] } }
      : {}),
    ...(n.given.length ? { given: n.given } : {}),
    text: full,
  };
}

/** RUN sin puntos y con guion (12345678-5), como el ejemplo Core-CL de Practitioner. */
export function plainRun(rut: string): string {
  const clean = rut.replace(/[.\s-]/g, "").toUpperCase();
  return `${clean.slice(0, -1)}-${clean.slice(-1)}`;
}

/** RUT en formato con puntos y guion (12.345.678-5), como el ejemplo Core-CL de Patient. */
export function formatRun(rut: string): string {
  const clean = rut.replace(/[.\s-]/g, "").toUpperCase();
  const body = clean.slice(0, -1);
  const dv = clean.slice(-1).toLowerCase();
  return `${body.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}-${dv}`;
}

/**
 * Dirección según el perfil cl-address de Core-CL: comuna, región y país deben
 * llevar su extensión codificada (ComunasCl, RegionesCl, CodigoPaises). Solo se
 * informan los elementos que se pudieron codificar con la DPA oficial.
 */
function clAddress(regionText: string | null, communeText: string | null) {
  const region = resolveRegion(regionText);
  const commune = resolveCommune(communeText, region?.code);
  const reg = region ?? (commune ? regionesCl.find((r) => commune.code.startsWith(r.code)) ?? null : null);
  if (!reg && !commune) return null;
  const coded = (url: string, system: string, code: string, display: string) => ({
    extension: [{ url, valueCodeableConcept: { coding: [{ system, code, display }] } }],
  });
  return {
    address: [
      {
        use: "home",
        ...(commune ? { city: communeText ?? commune.name, _city: coded(`${CORE_CL}/StructureDefinition/ComunasCl`, CS_COMUNA, commune.code, commune.name) } : {}),
        ...(reg ? { state: reg.name, _state: coded(`${CORE_CL}/StructureDefinition/RegionesCl`, CS_REGION, reg.code, reg.name) } : {}),
        country: "Chile",
        _country: coded(`${CORE_CL}/StructureDefinition/CodigoPaises`, fhir.countryCodeSystem, "152", "Chile"),
      },
    ],
  };
}

const medicationCategory = { SIMPLE: "Receta simple", RETAINED: "Receta retenida", CHEQUE: "Receta cheque" } as const;

const chileDate = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

const genderMap: Record<string, string> = { F: "female", M: "male", FEMENINO: "female", MASCULINO: "male", X: "other" };

const encounterStatus: Record<string, string> = {
  SCHEDULED: "planned",
  CONFIRMED: "planned",
  IN_PROGRESS: "in-progress",
  COMPLETED: "finished",
  NO_SHOW: "cancelled",
  CANCELLED_BY_PATIENT: "cancelled",
  CANCELLED_LATE: "cancelled",
  CANCELLED_BY_PROVIDER: "cancelled",
};

const serviceLabel: Record<string, string> = {
  EXPLORATORY: "Sesión exploratoria",
  PSYCHOTHERAPY: "Psicoterapia",
  PSYCHIATRY: "Psiquiatría adultos",
  PSYCHIATRY_IJ: "Psiquiatría infanto-juvenil",
  MEV_INDIVIDUAL: "Medicina del estilo de vida individual",
  MEV_GROUP_SMA: "Consulta médica grupal compartida MEV",
  PSYCHOMETRY: "Evaluación psicométrica",
  COUPLE_THERAPY: "Terapia de pareja",
  TRIPARTITE_RTW: "Retorno al trabajo tripartito",
};

export function buildFhirBundle(i: FhirExportInput): Record<string, unknown> {
  const resources: Resource[] = [];
  const patientRef = ref("Patient", i.patient.id);

  resources.push({
    resourceType: "Patient",
    id: i.patient.id,
    meta: { profile: [`${CORE_CL}/StructureDefinition/CorePacienteCl`] },
    identifier: [
      {
        use: "official",
        type: {
          extension: [
            {
              url: `${CORE_CL}/StructureDefinition/CodigoPaises`,
              valueCodeableConcept: { coding: [{ system: fhir.countryCodeSystem, code: "152", display: "Chile" }] },
            },
          ],
          coding: [{ system: fhir.dniTypeSystem, code: "NNCHL", display: "Chile" }],
        },
        system: RUN_SYSTEM,
        value: formatRun(i.patient.run),
      },
    ],
    active: true,
    name: [humanName(i.patient.fullName)],
    ...(i.patient.sexAtBirth && genderMap[i.patient.sexAtBirth.toUpperCase()] ? { gender: genderMap[i.patient.sexAtBirth.toUpperCase()] } : {}),
    birthDate: i.patient.birthDate,
    ...(clAddress(i.patient.region, i.patient.commune) ?? {}),
    communication: [{ language: { coding: [{ system: "urn:ietf:bcp:47", code: "es-CL", display: "Español (Chile)" }] }, preferred: true }],
  });

  for (const p of i.practitioners) {
    resources.push({
      resourceType: "Practitioner",
      id: p.id,
      meta: { profile: [`${CORE_CL}/StructureDefinition/CorePrestadorCl`] },
      ...(p.run || p.rnpi
        ? {
            identifier: [
              ...(p.run
                ? [{ use: "official", type: { coding: [{ system: fhir.identifierTypeSystem, code: practitionerIdType.RUN, display: "RUN" }] }, system: RUN_SYSTEM, value: plainRun(p.run) }]
                : []),
              ...(p.rnpi
                ? [{ use: "official", type: { coding: [{ system: fhir.identifierTypeSystem, code: practitionerIdType.RNPI, display: "RNPI" }] }, system: RNPI_SYSTEM, value: p.rnpi }]
                : []),
            ],
          }
        : {}),
      active: true,
      name: [humanName(p.name)],
      qualification: [{ code: { text: p.profession } }],
    });
  }

  for (const e of i.encounters) {
    const virtual = e.modality === "ONLINE" || e.modality === "SMA_GROUP";
    resources.push({
      resourceType: "Encounter",
      id: e.id,
      status: encounterStatus[e.status] ?? "unknown",
      class: {
        system: "http://terminology.hl7.org/CodeSystem/v3-ActCode",
        code: virtual ? "VR" : "AMB",
        display: virtual ? "virtual" : "ambulatory",
      },
      serviceType: { text: serviceLabel[e.serviceKind] ?? e.serviceKind },
      subject: patientRef,
      participant: [{ individual: ref("Practitioner", e.practitionerId) }],
      period: { start: iso(e.startsAt), end: iso(e.endsAt) },
    });
  }

  for (const c of i.conditions) {
    resources.push({
      resourceType: "Condition",
      id: c.id,
      clinicalStatus: {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: c.resolvedAt ? "resolved" : "active" }],
      },
      verificationStatus: {
        coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
      },
      category: [
        { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-category", code: "encounter-diagnosis" }] },
      ],
      code: {
        coding: [{ system: c.system === "ICD10" ? ICD10_SYSTEM : ICD10CM_SYSTEM, code: c.code, display: c.label }],
        text: c.label,
      },
      subject: patientRef,
      recordedDate: iso(c.recordedAt),
      ...(c.resolvedAt ? { abatementDateTime: iso(c.resolvedAt) } : {}),
    });
  }

  for (const o of i.observations) {
    const loinc = romLoinc[o.instrument];
    resources.push({
      resourceType: "Observation",
      id: o.id,
      status: "final",
      category: [
        { coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "survey", display: "Survey" }] },
      ],
      code: loinc
        ? { coding: [{ system: LOINC, ...loinc }], text: `${o.instrument} (sesión ${o.sessionNumber})` }
        : { text: `${o.instrument} puntaje total (sesión ${o.sessionNumber})` },
      subject: patientRef,
      effectiveDateTime: iso(o.completedAt),
      valueQuantity: { value: o.total, unit: "{score}", system: "http://unitsofmeasure.org", code: "{score}" },
    });
  }

  for (const m of i.medications) {
    m.items.forEach((it, idx) => {
      resources.push({
        resourceType: "MedicationRequest",
        id: idx === 0 ? m.id : derivedId(m.id, idx),
        identifier: [{ system: "https://koinonos.cl/fhir/sid/receta", value: m.verificationCode }],
        // Retenida y cheque sin FEA no son dispensables: se exportan como borrador.
        status: m.kind !== "SIMPLE" && !m.signed ? "draft" : m.validUntil !== null && m.validUntil < chileDate(i.generatedAt) ? "completed" : "active",
        intent: "order",
        category: [{ text: medicationCategory[m.kind] }],
        medicationCodeableConcept: { text: `${it.drug} ${it.presentation}` },
        subject: patientRef,
        authoredOn: iso(m.issuedAt),
        requester: ref("Practitioner", m.practitionerId),
        dosageInstruction: [{ text: `${it.dose}, ${it.frequency}, por ${it.durationDays} días${it.instructions ? `. ${it.instructions}` : ""}` }],
        dispenseRequest: { validityPeriod: { start: iso(m.issuedAt), ...(m.validUntil ? { end: m.validUntil } : {}) } },
        ...(m.isPermanent ? { courseOfTherapyType: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/medicationrequest-course-of-therapy", code: "continuous", display: "Continuous long term therapy" }] } } : {}),
        note: [{ text: `Cantidad a despachar: ${it.quantity}` }],
      });
    });
  }

  for (const c of i.consents) {
    resources.push({
      resourceType: "Consent",
      id: c.id,
      status: c.status === "SIGNED" ? "active" : c.status === "REVOKED" ? "inactive" : "proposed",
      scope: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentscope", code: "treatment", display: "Treatment" }] },
      category: [{ coding: [{ system: LOINC, code: "59284-0", display: "Patient Consent" }] }],
      patient: patientRef,
      ...(c.signedAt ? { dateTime: iso(c.signedAt) } : {}),
      policyRule: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: "OPTIN" }] },
      policy: [{ uri: `https://koinonos.cl/consentimientos/${c.templateVersion}` }],
      provision: {
        type: c.status === "REVOKED" ? "deny" : "permit",
        ...(c.signedAt ? { period: { start: iso(c.signedAt), ...(c.revokedAt ? { end: iso(c.revokedAt) } : {}) } } : {}),
      },
      extension: [{ url: "https://koinonos.cl/fhir/StructureDefinition/signer-role", valueCode: c.signerRole }],
    });
  }

  for (const d of i.documents) {
    resources.push(documentReference(d.id, d.title, d.practitionerId, d.signedAt, d.text, d.sha256, patientRef, d.encounterId));
    for (const a of d.addenda) {
      const r = documentReference(a.id, `Adenda: ${d.title}`, a.practitionerId, a.signedAt, a.text, a.sha256, patientRef, d.encounterId);
      r.relatesTo = [{ code: "appends", target: ref("DocumentReference", d.id) }];
      resources.push(r);
    }
  }

  return {
    resourceType: "Bundle",
    id: derivedId(i.patient.id, 9999),
    meta: { lastUpdated: iso(i.generatedAt) },
    type: "collection",
    timestamp: iso(i.generatedAt),
    entry: resources.map((r) => ({ fullUrl: `urn:uuid:${r.id}`, resource: stripUndefined(r) })),
  };
}

function documentReference(
  id: string, title: string, practitionerId: string, signedAt: Date, text: string, sha256: string,
  patientRef: ReturnType<typeof ref>, encounterId: string | null,
): Resource {
  return {
    resourceType: "DocumentReference",
    id,
    status: "current",
    docStatus: "final",
    type: { coding: [{ system: LOINC, code: "11506-3", display: "Progress note" }], text: title },
    subject: patientRef,
    date: iso(signedAt),
    author: [ref("Practitioner", practitionerId)],
    content: [
      {
        attachment: {
          contentType: "text/plain; charset=utf-8",
          language: "es-CL",
          data: b64(text),
          title,
          creation: iso(signedAt),
        },
      },
    ],
    // `attachment.hash` de FHIR R4 es SHA-1; el SHA-256 firmado de la ficha va como extensión.
    extension: [{ url: "https://koinonos.cl/fhir/StructureDefinition/content-sha256", valueString: sha256 }],
    ...(encounterId ? { context: { encounter: [ref("Encounter", encounterId)] } } : {}),
  };
}

/** UUID derivado y estable para recursos que nacen de una misma fila (ítems de una receta). */
export function derivedId(base: string, n: number): string {
  const hex = base.replace(/-/g, "");
  const tail = (parseInt(hex.slice(-8), 16) ^ n).toString(16).padStart(8, "0").slice(-8);
  const h = hex.slice(0, -8) + tail;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function stripUndefined<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/**
 * Verificación estructural mínima (sin servidor FHIR): toda referencia
 * urn:uuid apunta a un recurso del Bundle y cada recurso trae lo obligatorio.
 * La validación contra los perfiles Core-CL se hace con el validador oficial de HL7.
 */
export function checkBundle(bundle: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const entries = (bundle.entry as { fullUrl: string; resource: Resource }[]) ?? [];
  const urls = new Set(entries.map((e) => e.fullUrl));
  const required: Record<string, string[]> = {
    Patient: ["identifier", "name", "birthDate"],
    Practitioner: ["name"],
    Encounter: ["status", "class", "subject"],
    Condition: ["code", "subject"],
    Observation: ["status", "code", "subject"],
    MedicationRequest: ["status", "intent", "subject", "medicationCodeableConcept"],
    Consent: ["status", "scope", "category", "patient", "policyRule"],
    DocumentReference: ["status", "content", "subject"],
  };
  const walk = (v: unknown, where: string) => {
    if (Array.isArray(v)) v.forEach((x, k) => walk(x, `${where}[${k}]`));
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (k === "reference" && typeof x === "string" && x.startsWith("urn:uuid:") && !urls.has(x)) {
          errors.push(`${where}: referencia rota ${x}`);
        }
        walk(x, `${where}.${k}`);
      }
    }
  };
  if (new Set(entries.map((e) => e.fullUrl)).size !== entries.length) errors.push("fullUrl duplicado");
  for (const e of entries) {
    for (const f of required[e.resource.resourceType] ?? []) {
      if (e.resource[f] === undefined) errors.push(`${e.resource.resourceType}/${e.resource.id}: falta ${f}`);
    }
    walk(e.resource, `${e.resource.resourceType}/${e.resource.id}`);
  }
  return errors;
}
