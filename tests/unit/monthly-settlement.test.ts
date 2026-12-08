/**
 * Ciclo de liquidación mensual: fórmula, tasa de retención por año de emisión,
 * glosa obligatoria, lectura de BHE/factura (XML y PDF) y nómina CSV.
 */
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  extractInvoice, glosa, monthLabel, normRut, parseInvoiceXml, payoutCsv, pdfMentions, pdfText, retentionForPeriod, settlementAmounts, specialtyLabel,
} from "@/modules/retention/domain/monthly";
import { specialistCompensation } from "@/config/koinonos.config";

function pdf(content: string, compress = true): Uint8Array {
  const body = compress ? deflateSync(Buffer.from(content, "latin1")) : Buffer.from(content, "latin1");
  return Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj << /Length " + body.length + (compress ? " /Filter /FlateDecode" : "") + " >>\nstream\n", "latin1"),
    body,
    Buffer.from("\nendstream\nendobj\n%%EOF\n", "latin1"),
  ]);
}

describe("fórmula de la liquidación", () => {
  it("total − descuento = bruto; bruto − retención = líquido", () => {
    expect(settlementAmounts(150_000, 65, 15.25)).toMatchObject({
      descuentoPlataformaClp: 52_500, montoBrutoBoletaClp: 97_500, retencionSiiClp: 14_869, liquidoAPagarClp: 82_631,
    });
    expect(settlementAmounts(200_000, 70, 0)).toMatchObject({ montoBrutoBoletaClp: 140_000, retencionSiiClp: 0, liquidoAPagarClp: 140_000 });
    // Diciembre 2026 se boletea en enero 2027: 16 %.
    expect(settlementAmounts(100_000, 68, retentionForPeriod("2026-12-01", "BHE"))).toMatchObject({ montoBrutoBoletaClp: 68_000, retencionSiiClp: 10_880, liquidoAPagarClp: 57_120 });
  });

  it("la tasa BHE sale de la configuración según el año de emisión", () => {
    expect(retentionForPeriod("2026-10-01", "BHE")).toBe(15.25);
    expect(retentionForPeriod("2026-12-01", "BHE")).toBe(16);
    expect(retentionForPeriod("2027-12-01", "BHE")).toBe(17);
    expect(retentionForPeriod("2026-12-01", "PROFESSIONAL_SOCIETY")).toBe(0);
  });

  it("el calendario es el aprobado: aviso día 2 09:00, plazo día 4 18:00, lotes 5 y 10", () => {
    expect(specialistCompensation.monthlyCycle).toMatchObject({ noticeDay: 2, noticeHour: 9, window1EndDay: 4, window1EndHour: 18, batch1Day: 5, window2LastDay: 9, batch2Day: 10 });
  });
});

describe("glosa obligatoria", () => {
  it("usa especialidad, mes y número de liquidación", () => {
    expect(monthLabel("2026-12-01")).toBe("diciembre 2026");
    expect(specialtyLabel("PSIQUIATRIA")).toBe("Psiquiatría");
    expect(specialtyLabel("MEDICO_MEV")).toBe("Medicina del Estilo de Vida");
    expect(glosa("PSICOLOGIA", "2026-12-01", 1042)).toBe("Servicios profesionales de Psicología prestados a Koinonos SpA durante diciembre 2026 — Liquidación N° 1042");
  });
});

describe("lectura del documento", () => {
  const declared = { folio: 321, grossClp: 97_500, issuerRut: "12.345.678-5" };

  it("normaliza RUT igual que la base", () => {
    expect(normRut("78.432.617-9")).toBe("78432617-9");
    expect(normRut("7.654.321-k")).toBe("7654321-K");
  });

  it("XML de BHE: toma emisor, receptor, folio y monto", () => {
    const xml = `<?xml version="1.0"?><BHE><RutEmisor>12.345.678-5</RutEmisor><RutReceptor>78432617-9</RutReceptor><NroBoleta>321</NroBoleta><TotalHonorarios>97.500</TotalHonorarios></BHE>`;
    expect(parseInvoiceXml(xml)).toEqual({ issuerRut: "12345678-5", receiverRut: "78432617-9", folio: 321, grossClp: 97_500 });
    const r = extractInvoice(Buffer.from(xml), declared);
    expect(r).toMatchObject({ extraction: "XML", fieldsVerified: true, mime: "application/xml", receiverRut: "78432617-9" });
  });

  it("XML de factura exenta con prefijo de espacio de nombres", () => {
    const xml = `<sii:DTE><sii:Folio>55</sii:Folio><sii:RUTEmisor>76543210-3</sii:RUTEmisor><sii:RUTRecep>78432617-9</sii:RUTRecep><sii:MntExe>140000</sii:MntExe></sii:DTE>`;
    expect(parseInvoiceXml(xml)).toEqual({ issuerRut: "76543210-3", receiverRut: "78432617-9", folio: 55, grossClp: 140_000 });
  });

  it("XML que no coincide con lo declarado se rechaza", () => {
    const xml = `<BHE><RutEmisor>12345678-5</RutEmisor><RutReceptor>78432617-9</RutReceptor><NroBoleta>321</NroBoleta><TotalHonorarios>97499</TotalHonorarios></BHE>`;
    expect(extractInvoice(Buffer.from(xml), declared)).toEqual({ error: "El monto del XML no coincide con el declarado." });
  });

  it("PDF: verifica receptor y monto en el texto (comprimido o no)", () => {
    const content = "BT (Receptor: Koinonos SpA RUT 78.432.617-9) Tj [(Total hono) -20 (rarios: $ 97.500)] TJ ET";
    expect(pdfText(pdf(content))).toContain("78.432.617-9");
    for (const doc of [pdf(content), pdf(content, false)]) {
      expect(extractInvoice(doc, declared)).toMatchObject({ extraction: "PDF_TEXT", fieldsVerified: true, mime: "application/pdf", problems: [] });
    }
  });

  it("PDF sin el monto exacto o sin texto queda para revisión de Finanzas", () => {
    const wrong = extractInvoice(pdf("BT (RUT 78.432.617-9 Total $ 197.500) Tj ET"), declared);
    expect(wrong).toMatchObject({ fieldsVerified: false, problems: ["No se encontró el monto bruto en el PDF."] });
    const scanned = extractInvoice(pdf("q 100 0 0 100 0 0 cm /Im1 Do Q"), declared);
    expect(scanned).toMatchObject({ extraction: "DECLARED", fieldsVerified: false });
    expect(pdfMentions("Monto 1.975.000", "78432617-9", 975_000).amount).toBe(false);
  });

  it("otros formatos se rechazan", () => {
    expect(extractInvoice(Buffer.from("GIF89a....."), declared)).toEqual({ error: "Sube la boleta en PDF o XML." });
  });
});

describe("nómina CSV", () => {
  it("separador ; y escapa comillas y separadores", () => {
    const csv = payoutCsv([{ settlementNo: "1001", holderRut: "12345678-5", holderName: "Ana \"Anita\" Pérez", bankName: "Banco; Uno", accountType: "CORRIENTE",
      accountNumber: "0012345678", email: "ana@test.cl", liquidoClp: 82_631, glosa: "Servicios profesionales" }]);
    const [head, row] = csv.trim().split("\n");
    expect(head).toBe("liquidacion;rut_beneficiario;nombre;banco;tipo_cuenta;numero_cuenta;email;monto;glosa");
    expect(row).toBe('1001;12345678-5;"Ana ""Anita"" Pérez";"Banco; Uno";CORRIENTE;0012345678;ana@test.cl;82631;Servicios profesionales');
  });
});
