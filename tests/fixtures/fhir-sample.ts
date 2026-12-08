/**
 * Ficha de ejemplo para el exportador FHIR: la usan las pruebas unitarias y
 * `npm run fhir:validate`, que la valida con el HL7 FHIR Validator contra Core-CL.
 * Datos ficticios (RUN de prueba con dígito verificador válido).
 */
import type { FhirExportInput } from "@/modules/clinical/domain/fhir";

export const fhirIds = {
  pat: "11111111-1111-4111-8111-111111111111",
  pr: "22222222-2222-4222-8222-222222222222",
  enc: "33333333-3333-4333-8333-333333333333",
  cond: "44444444-4444-4444-8444-444444444444",
  obs: "55555555-5555-4555-8555-555555555555",
  med: "66666666-6666-4666-8666-666666666666",
  cons: "77777777-7777-4777-8777-777777777777",
  doc: "88888888-8888-4888-8888-888888888888",
  add: "99999999-9999-4999-8999-999999999999",
  med2: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};
const ids = fhirIds;

export const fhirSampleInput: FhirExportInput = {
  generatedAt: new Date("2026-12-07T15:00:00Z"),
  patient: { id: ids.pat, run: "123456785", fullName: "Ana María Pérez Soto", birthDate: "1990-04-02", sexAtBirth: "F", region: "RM", commune: "Ñuñoa", insurance: "ISAPRE" },
  practitioners: [{ id: ids.pr, name: "Pedro Soto Rojas", rnpi: "123456", run: "8336277-3", profession: "PSYCHIATRIST" }],
  encounters: [{ id: ids.enc, practitionerId: ids.pr, status: "COMPLETED", modality: "ONLINE", serviceKind: "PSYCHIATRY", startsAt: new Date("2026-11-01T13:00:00Z"), endsAt: new Date("2026-11-01T13:40:00Z") }],
  conditions: [{ id: ids.cond, system: "ICD10", code: "F32.1", label: "Episodio depresivo moderado", recordedAt: new Date("2026-11-01T13:30:00Z"), resolvedAt: null }],
  observations: [{ id: ids.obs, instrument: "PHQ9", total: 14, sessionNumber: 1, completedAt: new Date("2026-10-31T13:00:00Z") }],
  medications: [
    {
      id: ids.med, practitionerId: ids.pr, kind: "RETAINED", issuedAt: new Date("2026-11-01T13:35:00Z"), validUntil: "2026-12-01", isPermanent: false, signed: true,
      verificationCode: "ABCD-EFGH-JKLM",
      items: [{ drug: "Sertralina", presentation: "50 mg", dose: "1 comp", frequency: "cada 24 h", durationDays: 30, quantity: "30" }],
    },
    {
      id: ids.med2, practitionerId: ids.pr, kind: "SIMPLE", issuedAt: new Date("2026-11-01T13:36:00Z"), validUntil: null, isPermanent: true, signed: false,
      verificationCode: "NPQR-STUV-WXYZ",
      items: [{ drug: "Levotiroxina", presentation: "100 mcg", dose: "1 comp", frequency: "cada 24 h", durationDays: 30, quantity: "30" }],
    },
  ],
  consents: [{ id: ids.cons, status: "SIGNED", signerRole: "PATIENT", templateVersion: "1.0", signedAt: new Date("2026-10-30T12:00:00Z"), revokedAt: null }],
  documents: [{
    id: ids.doc, practitionerId: ids.pr, title: "Evolución SOAP", signedAt: new Date("2026-11-01T13:45:00Z"), text: "S: ánimo bajo", sha256: "a".repeat(64), encounterId: ids.enc,
    addenda: [{ id: ids.add, practitionerId: ids.pr, signedAt: new Date("2026-11-02T10:00:00Z"), text: "Adenda", sha256: "b".repeat(64) }],
  }],
};
