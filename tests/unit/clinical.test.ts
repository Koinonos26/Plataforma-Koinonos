import { describe, expect, it } from "vitest";
import { canonicalJson, contentSha256, isSignable, NoteInput, AddendumInput } from "@/modules/clinical/domain/notes";
import { DiagnosisInput, Icd10Code, searchIcd10 } from "@/modules/clinical/domain/diagnoses";
import {
  CertificateInput, PrescriptionInput, prescriptionDocument, prescriptionRequiresFea, prescriptionState, prescriptionValidUntil,
  PsychometricInput, resolvePrescriptionValidity, verificationCode,
} from "@/modules/clinical/domain/prescriptions";
import { buildFhirBundle, checkBundle, derivedId, formatRun, plainRun, RNPI_SYSTEM, SEGUNDO_APELLIDO_URL, splitChileanName } from "@/modules/clinical/domain/fhir";
import { resolveCommune, resolveRegion } from "@/modules/clinical/domain/cl-dpa";
import { fhirIds as ids, fhirSampleInput as input } from "../fixtures/fhir-sample";

describe("evoluciones", () => {
  it("canonicalJson ordena claves y omite undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[2,{"y":2,"z":1}]},"b":1}');
  });

  it("el hash no depende del orden de las claves", () => {
    expect(contentSha256({ a: 1, b: "x" })).toBe(contentSha256({ b: "x", a: 1 }));
    expect(contentSha256({ a: 1 })).not.toBe(contentSha256({ a: 2 }));
    expect(contentSha256({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });

  it("valida cada formato y rechaza campos de otro formato", () => {
    const soap = NoteInput.parse({ format: "SOAP", content: { subjective: " Refiere ánimo bajo ", objective: "", assessment: "", plan: "" } });
    expect(soap.content).toMatchObject({ subjective: "Refiere ánimo bajo" });
    expect(() => NoteInput.parse({ format: "STRUCTURED", content: { reason: "x", intervention: "", response: "", agreements: "", riskAssessment: "EXTREMO" } })).toThrow();
    expect(() => NoteInput.parse({ format: "OTRO", content: {} })).toThrow();
  });

  it("una evolución casi vacía no se puede firmar", () => {
    const empty = NoteInput.parse({ format: "SOAP", content: { subjective: "ok", objective: "", assessment: "", plan: "" } });
    const full = NoteInput.parse({ format: "SOAP", content: { subjective: "Refiere mejor sueño esta semana", objective: "", assessment: "", plan: "Continuar" } });
    expect(isSignable(empty)).toBe(false);
    expect(isSignable(full)).toBe(true);
  });

  it("la adenda exige texto mínimo", () => {
    expect(() => AddendumInput.parse({ text: "ok" })).toThrow();
    expect(AddendumInput.parse({ text: "  Corrige la dosis indicada  " }).text).toBe("Corrige la dosis indicada");
  });
});

describe("diagnósticos", () => {
  it("normaliza y valida códigos CIE-10 / CIE-10-MC", () => {
    expect(Icd10Code.parse(" f32.1 ")).toBe("F32.1");
    expect(Icd10Code.parse("Z63")).toBe("Z63");
    expect(Icd10Code.parse("F43.10")).toBe("F43.10");
    expect(() => Icd10Code.parse("32.1")).toThrow();
    expect(() => Icd10Code.parse("F3")).toThrow();
  });

  it("DiagnosisInput aplica isPrimary por defecto", () => {
    expect(DiagnosisInput.parse({ system: "DSM5TR", code: "f41.1", label: "Ansiedad generalizada" })).toEqual({
      system: "DSM5TR", code: "F41.1", label: "Ansiedad generalizada", isPrimary: false,
    });
  });

  it("busca en el catálogo por código y por texto sin tildes", () => {
    expect(searchIcd10("F32").length).toBeGreaterThan(0);
    expect(searchIcd10("dependencia").some((r) => r.code === "F10.2")).toBe(true);
  });
});

describe("recetas, certificados y psicometría", () => {
  it("el código de verificación es legible y no usa 0, O, 1 ni I", () => {
    const code = verificationCode(Buffer.alloc(12, 255));
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    for (let i = 0; i < 50; i++) expect(verificationCode()).not.toMatch(/[01OI]/);
  });

  it("calcula la vigencia de la receta en hora de Chile", () => {
    expect(prescriptionValidUntil({ validDays: 30, isPermanent: false }, new Date("2026-12-07T12:00:00Z"))).toBe("2027-01-06");
    // 01:00 UTC del 8 de diciembre todavía es 7 de diciembre en Chile.
    expect(prescriptionValidUntil({ validDays: 30, isPermanent: false }, new Date("2026-12-08T01:00:00Z"))).toBe("2027-01-06");
    expect(prescriptionValidUntil({ validDays: 180, isPermanent: false }, new Date("2026-12-07T12:00:00Z"))).toBe("2027-06-05");
    expect(prescriptionValidUntil({ validDays: 30, isPermanent: true }, new Date("2026-12-07T12:00:00Z"))).toBeNull();
  });

  const rxItem = { drug: "Clonazepam", presentation: "0,5 mg", dose: "1 comp", frequency: "noche", durationDays: 30, quantity: "30" };

  it("retenida y cheque: 30 días fijos, sin opción permanente", () => {
    for (const kind of ["RETAINED", "CHEQUE"] as const) {
      expect(resolvePrescriptionValidity(PrescriptionInput.parse({ kind, items: [rxItem] }))).toEqual({ validDays: 30, isPermanent: false });
      expect(() => PrescriptionInput.parse({ kind, validDays: 60, items: [rxItem] })).toThrow();
      expect(() => PrescriptionInput.parse({ kind, permanent: true, items: [rxItem] })).toThrow();
      expect(prescriptionRequiresFea(kind)).toBe(true);
    }
  });

  it("simple: 30 por defecto, 60/90/180 o tratamiento permanente", () => {
    expect(resolvePrescriptionValidity(PrescriptionInput.parse({ kind: "SIMPLE", items: [rxItem] }))).toEqual({ validDays: 30, isPermanent: false });
    for (const d of [60, 90, 180]) {
      expect(resolvePrescriptionValidity(PrescriptionInput.parse({ kind: "SIMPLE", validDays: d, items: [rxItem] })).validDays).toBe(d);
    }
    expect(() => PrescriptionInput.parse({ kind: "SIMPLE", validDays: 45, items: [rxItem] })).toThrow();
    expect(resolvePrescriptionValidity(PrescriptionInput.parse({ kind: "SIMPLE", permanent: true, items: [rxItem] }))).toEqual({ validDays: 30, isPermanent: true });
    expect(() => PrescriptionInput.parse({ kind: "SIMPLE", permanent: true, validDays: 90, items: [rxItem] })).toThrow();
    expect(prescriptionRequiresFea("SIMPLE")).toBe(false);
  });

  it("estado: pendiente de FEA, vigente o vencida", () => {
    expect(prescriptionState({ kind: "RETAINED", signed: false, validUntil: "2027-01-06" }, "2026-12-10")).toBe("PENDIENTE_FEA");
    expect(prescriptionState({ kind: "CHEQUE", signed: true, validUntil: "2027-01-06" }, "2026-12-10")).toBe("VIGENTE");
    expect(prescriptionState({ kind: "CHEQUE", signed: true, validUntil: "2027-01-06" }, "2027-01-07")).toBe("VENCIDA");
    expect(prescriptionState({ kind: "SIMPLE", signed: false, validUntil: null }, "2035-01-01")).toBe("VIGENTE");
  });

  it("el documento a firmar es estable y su hash cambia si cambia el contenido", () => {
    const base = { id: ids.med, patientId: ids.pat, practitionerId: ids.pr, kind: "CHEQUE" as const, issuedAt: new Date("2026-12-07T12:00:00Z"), validUntil: "2027-01-06", verificationCode: "ABCD-EFGH-JKLM", items: [rxItem] };
    const a = prescriptionDocument(base);
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(prescriptionDocument(base).sha256).toBe(a.sha256);
    expect(prescriptionDocument({ ...base, items: [{ ...rxItem, quantity: "60" }] }).sha256).not.toBe(a.sha256);
  });

  it("rechaza recetas vacías o con duración fuera de rango", () => {
    expect(() => PrescriptionInput.parse({ kind: "SIMPLE", items: [] })).toThrow();
    const item = { drug: "Sertralina", presentation: "50 mg comprimidos", dose: "1 comprimido", frequency: "cada 24 h", durationDays: 200, quantity: "30" };
    expect(() => PrescriptionInput.parse({ kind: "RETAINED", items: [item] })).toThrow();
    expect(PrescriptionInput.parse({ kind: "RETAINED", items: [{ ...item, durationDays: 30 }] }).items).toHaveLength(1);
  });

  it("valida certificados y tests psicométricos", () => {
    expect(() => CertificateInput.parse({ kind: "NO_EXISTE", body: "Certifico que..." })).toThrow();
    expect(() => PsychometricInput.parse({ instrument: "WISC_V", administeredAt: "2026-12-01", scores: [], interpretation: "" })).toThrow();
  });
});

describe("exportador FHIR Core-CL", () => {
  it("separa nombres chilenos con apellido materno", () => {
    expect(splitChileanName("Ana María Pérez Soto")).toEqual({ given: ["Ana", "María"], family: "Pérez", mothersFamily: "Soto" });
    expect(splitChileanName("Juan Rojas")).toEqual({ given: ["Juan"], family: "Rojas" });
  });

  it("formatea el RUN con puntos y guion", () => {
    expect(formatRun("123456785")).toBe("12.345.678-5");
    expect(formatRun("7.654.321-K")).toBe("7.654.321-k");
  });

  it("derivedId produce UUID estables y distintos", () => {
    const base = "8d0b6c1e-5f2a-4c1b-9b8e-1a2b3c4d5e6f";
    expect(derivedId(base, 1)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(derivedId(base, 1)).toBe(derivedId(base, 1));
    expect(derivedId(base, 1)).not.toBe(derivedId(base, 2));
  });

  it("arma un Bundle sin referencias rotas ni campos obligatorios faltantes", () => {
    const bundle = buildFhirBundle(input);
    expect(bundle.resourceType).toBe("Bundle");
    expect(checkBundle(bundle)).toEqual([]);
    const types = (bundle.entry as { resource: { resourceType: string } }[]).map((e) => e.resource.resourceType);
    for (const t of ["Patient", "Practitioner", "Encounter", "Condition", "Observation", "MedicationRequest", "Consent", "DocumentReference"]) {
      expect(types).toContain(t);
    }
  });

  it("Practitioner lleva los slices run (01) y rnpi (13) de CorePrestadorCl", () => {
    const bundle = buildFhirBundle(input) as { entry: { resource: Record<string, unknown> }[] };
    const pr = bundle.entry.find((e) => e.resource.resourceType === "Practitioner")!.resource as { identifier: { use: string; type: { coding: { code: string }[] }; system: string; value: string }[]; meta: { profile: string[] } };
    expect(pr.meta.profile[0]).toBe("https://hl7chile.cl/fhir/ig/clcore/StructureDefinition/CorePrestadorCl");
    const run = pr.identifier.find((i) => i.type.coding[0]!.code === "01")!;
    expect(run).toMatchObject({ use: "official", system: "http://regcivil.cl/Validacion/RUN", value: "8336277-3" });
    const rnpi = pr.identifier.find((i) => i.type.coding[0]!.code === "13")!;
    expect(rnpi).toMatchObject({ use: "official", system: "https://rnpi.superdesalud.gob.cl", value: "123456" });
    expect(RNPI_SYSTEM).toBe("https://rnpi.superdesalud.gob.cl");
    expect(plainRun("8.336.277-3")).toBe("8336277-3");
  });

  it("usa la extensión SegundoApellido de Core-CL", () => {
    const bundle = buildFhirBundle(input) as { entry: { resource: Record<string, unknown> }[] };
    const pat = bundle.entry.find((e) => e.resource.resourceType === "Patient")!.resource as { name: { _family: { extension: { url: string; valueString: string }[] } }[] };
    expect(pat.name[0]!._family.extension[0]).toEqual({ url: SEGUNDO_APELLIDO_URL, valueString: "Soto" });
  });

  it("MedicationRequest: categoría, receta permanente sin término y retenida sin FEA en borrador", () => {
    const bundle = buildFhirBundle(input) as { entry: { resource: Record<string, unknown> }[] };
    const meds = bundle.entry.filter((e) => e.resource.resourceType === "MedicationRequest").map((e) => e.resource);
    const permanent = meds.find((m) => m.id === ids.med2) as unknown as { dispenseRequest: { validityPeriod: Record<string, string> }; courseOfTherapyType: { coding: { code: string }[] } };
    expect(permanent.dispenseRequest.validityPeriod.end).toBeUndefined();
    expect(permanent.courseOfTherapyType.coding[0]!.code).toBe("continuous");
    const unsigned = buildFhirBundle({ ...input, medications: [{ ...input.medications[0]!, kind: "CHEQUE", signed: false }] }) as { entry: { resource: Record<string, unknown> }[] };
    const m = unsigned.entry.find((e) => e.resource.resourceType === "MedicationRequest")!.resource as { status: string; category: { text: string }[] };
    expect(m.status).toBe("draft");
    expect(m.category[0]!.text).toBe("Receta cheque");
  });

  it("codifica comuna, región y país según cl-address (DPA oficial)", () => {
    expect(resolveRegion("RM")?.code).toBe("13");
    expect(resolveRegion("Región del Biobío")?.code).toBe("08");
    expect(resolveRegion("XIII")?.code).toBe("13");
    expect(resolveCommune("Nunoa", "13")?.code).toBe("13120");
    expect(resolveCommune("Comuna inventada")).toBeNull();
    const bundle = buildFhirBundle(input) as { entry: { resource: Record<string, unknown> }[] };
    const pat = bundle.entry.find((e) => e.resource.resourceType === "Patient")!.resource as { address: Record<string, { extension: { valueCodeableConcept: { coding: { code: string }[] } }[] }>[] };
    expect(pat.address[0]!._city!.extension[0]!.valueCodeableConcept.coding[0]!.code).toBe("13120");
    expect(pat.address[0]!._state!.extension[0]!.valueCodeableConcept.coding[0]!.code).toBe("13");
    expect(pat.address[0]!._country!.extension[0]!.valueCodeableConcept.coding[0]!.code).toBe("152");
    // Sin comuna ni región reconocibles no se informa dirección (el perfil exige códigos).
    const none = buildFhirBundle({ ...input, patient: { ...input.patient, region: "Otra", commune: "Inventada" } }) as { entry: { resource: Record<string, unknown> }[] };
    expect(none.entry.find((e) => e.resource.resourceType === "Patient")!.resource.address).toBeUndefined();
  });

  it("checkBundle detecta referencias rotas y campos faltantes", () => {
    const bundle = buildFhirBundle(input) as { entry: { fullUrl: string; resource: Record<string, unknown> }[] };
    const broken = { ...bundle, entry: bundle.entry.filter((e) => e.resource.resourceType !== "Practitioner") };
    expect(checkBundle(broken).some((e) => e.includes("referencia rota"))).toBe(true);
    const missing = { ...bundle, entry: bundle.entry.map((e) => (e.resource.resourceType === "Patient" ? { ...e, resource: { ...e.resource, birthDate: undefined } } : e)) };
    expect(checkBundle(missing).some((e) => e.includes("falta birthDate"))).toBe(true);
  });
});
