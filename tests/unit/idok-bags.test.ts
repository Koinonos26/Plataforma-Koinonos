import { describe, expect, it } from "vitest";
import { idok42 } from "@/config/koinonos.config";
import { band, blockApplies, calibrationNote, Thresholds, thresholdsSnapshot, CreateCampaignInput, groupReport, IdokSubmission, itemsFor, QrToken, tokenMark, type FormItem } from "@/modules/org-idok/domain/idok";
import { blindInvoiceText, Composition, CreateBagInput, RedeemInput, totalCredits, unachCalaComposition } from "@/modules/pastoral-pae/domain/bags";

describe("IDOK-42 · dominio", () => {
  const t = Thresholds.parse(thresholdsSnapshot(idok42.bands));

  it("cortes provisorios desde la configuración: VERDE 1,0–2,2 · AMARILLO 2,3–3,3 · ROJO ≥ 3,4", () => {
    expect(idok42.bands.calibrationStatus).toBe("PROVISIONAL");
    expect(t.cuts).toEqual([{ band: "VERDE", min: 1, max: 2.2 }, { band: "AMARILLO", min: 2.3, max: 3.3 }, { band: "ROJO", min: 3.4, max: 5 }]);
    expect(calibrationNote(idok42.bands.calibrationMinN)).toBe("Cortes provisorios sujetos a calibración local (N >= 300)");
    expect(idok42.instrumentVersion).toBe("v0.9-draft");
  });

  it("la banda redondea a un decimal y respeta la orientación de cada bloque", () => {
    expect(band("BAT12", 2.2, t)).toBe("VERDE");
    expect(band("BAT12", 2.24, t)).toBe("VERDE");   // 2,2
    expect(band("BAT12", 2.25, t)).toBe("AMARILLO"); // 2,3
    expect(band("BAT12", 3.3, t)).toBe("AMARILLO");
    expect(band("BAT12", 3.35, t)).toBe("ROJO");     // 3,4
    expect(band("RUMOR_KARIN", 4.2, t)).toBe("ROJO");
    expect(band("AWS12", 4.2, t)).toBe("VERDE");     // riesgo 1,8
    expect(band("AWS12", 1.5, t)).toBe("ROJO");      // riesgo 4,5
    expect(band("HOL8", 3.0, t)).toBe("AMARILLO");   // riesgo 3,0
  });

  it("HoL-8 solo para colaboradores y la rama pastoral solo si la campaña la incluye", () => {
    expect(blockApplies("HOL8", "COLLABORATOR", false)).toBe(true);
    expect(blockApplies("HOL8", "LEADER", false)).toBe(false);
    expect(blockApplies("PASTORAL", "PASTOR", false)).toBe(false);
    expect(blockApplies("PASTORAL", "PASTOR_SPOUSE", true)).toBe(true);
    expect(blockApplies("PASTORAL", "COLLABORATOR", true)).toBe(false);
    const items: FormItem[] = [
      { code: "BAT01", block: "BAT12", text: "", min: 1, max: 5, collaboratorsOnly: false },
      { code: "HOL01", block: "HOL8", text: "", min: 1, max: 5, collaboratorsOnly: true },
      { code: "PAS01", block: "PASTORAL", text: "", min: 1, max: 5, collaboratorsOnly: false },
    ];
    expect(itemsFor({ items, includesPastoral: true }, "PASTOR").map((i) => i.code)).toEqual(["BAT01", "PAS01"]);
  });

  it("valida token, respuestas y campañas", () => {
    expect(QrToken.parse(" q-abcd-efgh-jkmn-pq23 ")).toBe("Q-ABCD-EFGH-JKMN-PQ23");
    expect(QrToken.safeParse("Q-ABCD-EFGH-JKMN-PQ2O").success).toBe(false); // O no existe en el alfabeto
    expect(tokenMark("q-abcd-efgh-jkmn-pq23")).toBe("PQ23");
    expect(IdokSubmission.safeParse({ unitId: crypto.randomUUID(), respondentType: "LEADER", answers: { BAT01: 6 } }).success).toBe(false);
    expect(CreateCampaignInput.safeParse({ clientId: crypto.randomUUID(), title: "Clima", opensOn: "2027-03-10", closesOn: "2027-03-01", units: ["A"] }).success).toBe(false);
    expect(CreateCampaignInput.safeParse({ clientId: crypto.randomUUID(), title: "Clima", opensOn: "2027-03-01", closesOn: "2027-03-10", units: ["A", "a"] }).success).toBe(false);
  });

  it("agrupa el reporte por grupo con su banda", () => {
    const g = groupReport([
      { groupLabel: "Total", respondents: 12, block: "BAT12", blockRespondents: 12, mean: 3.9, mergedUnits: 3 },
      { groupLabel: "Total", respondents: 12, block: "AWS12", blockRespondents: 12, mean: 3.9, mergedUnits: 3 },
    ], t);
    expect(g).toHaveLength(1);
    expect(g[0]!.blocks.BAT12!.band).toBe("ROJO");
    expect(g[0]!.blocks.AWS12!.band).toBe("VERDE");
  });
});

describe("Bolsas anónimas · dominio", () => {
  it("composición UnACh/CALA: 120 + 12 + 10", () => {
    expect(totalCredits(unachCalaComposition)).toBe(142);
    expect(Composition.safeParse({}).success).toBe(false);
    expect(Composition.safeParse({ MASAJE: 3 }).success).toBe(false);
  });
  it("valida vigencia, código y glosa ciega", () => {
    expect(CreateBagInput.safeParse({ clientId: crypto.randomUUID(), kind: "PAE_PASTORAL", composition: { PSYCHOTHERAPY: 2 }, validFrom: "2027-01-01", validUntil: "2026-12-31" }).success).toBe(false);
    expect(RedeemInput.parse({ patientId: crypto.randomUUID(), code: " pa-abcd-efgh-jk23 " }).code).toBe("PA-ABCD-EFGH-JK23");
    expect(RedeemInput.safeParse({ patientId: crypto.randomUUID(), code: "XX-ABCD-EFGH-JK23" }).success).toBe(false);
    expect(blindInvoiceText(104, 7)).toBe("Bolsa Institucional Anónima N° 104 — 7 créditos ejecutados");
  });
});
