import { describe, expect, it } from "vitest";
import { suggestActions } from "@/modules/org-idok/domain/suggestions";
import type { Band, IdokBlock, ReportGroup } from "@/modules/org-idok/domain/idok";

const g = (label: string, blocks: Partial<Record<IdokBlock, Band>>): ReportGroup => ({
  label, respondents: 10, mergedUnits: 1,
  blocks: Object.fromEntries(Object.entries(blocks).map(([b, band]) => [b, { mean: 3, n: 10, band }])),
});
const ctx = { bagCreditsLeft: 0, programs: { rtw: true, crisis: true } };
const codes = (s: ReturnType<typeof suggestActions>) => s.map((x) => x.action.code);

describe("IDOK-42 en riesgo sugiere una acción del catálogo", () => {
  it("todo verde: sin sugerencias", () => {
    expect(suggestActions([g("Total", { BAT12: "VERDE", AWS12: "VERDE" })], ctx)).toEqual([]);
  });

  it("agotamiento en rojo: bolsa (contratar o usar la vigente) y Retorno al Trabajo", () => {
    const groups = [g("Obra", { BAT12: "ROJO" }), g("Oficina", { BAT12: "VERDE" }), g("Total", { BAT12: "AMARILLO" })];
    const s = suggestActions(groups, ctx);
    expect(codes(s)).toEqual(["BOLSA_CONTRATAR", "RETORNO_TRABAJO"]);
    expect(s[0]!.groups).toEqual(["Obra"]);
    expect(codes(suggestActions(groups, { ...ctx, bagCreditsLeft: 12 }))[0]).toBe("BOLSA_USAR");
  });

  it("no sugiere programas apagados", () => {
    const s = suggestActions([g("Total", { BAT12: "ROJO", RUMOR_KARIN: "ROJO" })], { bagCreditsLeft: 0, programs: { rtw: false, crisis: false } });
    expect(codes(s)).toEqual(["BOLSA_CONTRATAR", "LEY_KARIN_CLIMA"]);
  });

  it("cada bloque en rojo tiene su acción", () => {
    const s = suggestActions([g("Total", { AWS12: "ROJO", HOL8: "ROJO", RUMOR_KARIN: "ROJO", PASTORAL: "ROJO" })], ctx);
    expect(codes(s)).toEqual(["TALLER_DISENO_TRABAJO", "TALLER_LIDERAZGO", "LEY_KARIN_CLIMA", "CRISIS_DUELO", "BOLSA_PAE_PASTORAL"]);
    expect(s.find((x) => x.action.code === "CRISIS_DUELO")!.action.what).toMatch(/evento crítico/);
  });

  it("amarillo sin rojo: una sola charla preventiva que nombra los bloques", () => {
    const s = suggestActions([g("Jefaturas", { HOL8: "AMARILLO" }), g("Total", { AWS12: "AMARILLO", HOL8: "VERDE" })], ctx);
    expect(codes(s)).toEqual(["PSICOEDUCACION"]);
    expect(s[0]!.blocks.sort()).toEqual(["AWS12", "HOL8"]);
    expect(s[0]!.groups.sort()).toEqual(["Jefaturas", "Total"]);
  });
});
