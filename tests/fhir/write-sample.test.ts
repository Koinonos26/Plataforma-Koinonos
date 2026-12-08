/**
 * Escribe los recursos de ejemplo que valida `npm run fhir:validate`.
 * Solo se ejecuta desde ese script (FHIR_SAMPLE_OUT definido).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildFhirBundle, checkBundle } from "@/modules/clinical/domain/fhir";
import { fhirSampleInput } from "../fixtures/fhir-sample";

const out = process.env.FHIR_SAMPLE_OUT;

describe.skipIf(!out)("muestras FHIR para el validador HL7", () => {
  it("escribe el Bundle y cada recurso por separado", () => {
    const bundle = buildFhirBundle(fhirSampleInput) as { entry: { resource: { resourceType: string; id: string } }[] };
    expect(checkBundle(bundle)).toEqual([]);
    mkdirSync(out!, { recursive: true });
    writeFileSync(join(out!, "bundle.json"), JSON.stringify(bundle, null, 2));
    for (const e of bundle.entry) {
      writeFileSync(join(out!, `${e.resource.resourceType}-${e.resource.id}.json`), JSON.stringify(e.resource, null, 2));
    }
  });
});
