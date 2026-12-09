import { describe, expect, it } from "vitest";
import { channelForKind, describeOrigin, isShareStatus, shareConsentText, shareStatusLabel } from "@/modules/institutions/domain/origins";
import { TriageInput } from "@/modules/triage/domain/engine";

describe("Puerta de entrada por institución", () => {
  it("el canal del triaje depende del tipo de institución", () => {
    expect(channelForKind("SCHOOL")).toBe("COLEGIO_ADVENTISTA");
    expect(channelForKind("CONVENIO_UNION_CHILENA")).toBe("CONVENIO_UNION");
    expect(channelForKind("COMPANY")).toBe("CONVENIO_INSTITUCION");
    expect(channelForKind("UNIVERSITY")).toBe("CONVENIO_INSTITUCION");
  });

  it("el triaje acepta solo un identificador de enlace con forma válida", () => {
    expect(TriageInput.shape.institution.safeParse("constructora-cordillera-demo").success).toBe(true);
    expect(TriageInput.shape.institution.safeParse("Robert'); DROP").success).toBe(false);
    expect(TriageInput.shape.institution.safeParse(undefined).success).toBe(true);
  });

  it("describe el origen sin exponer a quién financia una bolsa", () => {
    const since = new Date("2026-12-01T12:00:00Z");
    const bag = describeOrigin({ source: "BOLSA", orgName: null, orgKind: null, detail: "INSTITUTIONAL_BAG:101", since });
    expect(bag.text).toContain("N° 101");
    const ft = describeOrigin({ source: "FAST_TRACK", orgName: "Colegio Los Aromos (demo)", orgKind: "SCHOOL", detail: "KF-ABCD-EFGH", since });
    expect(ft.text).toBe("Colegio Los Aromos (demo) · código KF-ABCD-EFGH");
    const rtw = describeOrigin({ source: "RETORNO_TRABAJO", orgName: "Constructora Cordillera (demo)", orgKind: "COMPANY", detail: "CON_CONSENTIMIENTO:OPEN", since });
    expect(rtw.text).toContain("autorizó informar");
    const conv = describeOrigin({ source: "CONVENIO", orgName: "Constructora Cordillera (demo)", orgKind: "COMPANY", detail: "CONVENIO_INSTITUCION", since });
    expect(conv.text).toBe("Constructora Cordillera (demo) · Enlace de convenio");
  });
});

describe("retorno de estado a la institución", () => {
  it("solo reconoce los tres estados permitidos", () => {
    expect(["HORA_AGENDADA", "EN_ATENCION", "ALTA"].every(isShareStatus)).toBe(true);
    expect(isShareStatus("NO_SHOW")).toBe(false);
    expect(isShareStatus(null)).toBe(false);
    expect(shareStatusLabel.EN_ATENCION).toBe("En atención");
  });

  it("el texto de autorización dice qué ve y qué no ve la institución", () => {
    const t = shareConsentText("Colegio Los Aromos", false);
    expect(t).toContain("Colegio Los Aromos verá solo su nombre");
    expect(t).toMatch(/hora agendada, en atención o alta/);
    expect(t).toMatch(/No verá fechas de sesión, profesional, diagnóstico/);
    expect(t).toMatch(/retirar la autorización/);
    expect(shareConsentText("Empresa", true)).toContain("tu nombre");
  });
});
