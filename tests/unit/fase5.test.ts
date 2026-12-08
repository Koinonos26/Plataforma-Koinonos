/**
 * Fase 5: reglas puras de pagos, DTE, nómina BCI, ZIP/XLSX, flujo de caja
 * y paquetes de auditoría.
 */
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  bciVerdict, BUY_ORDER_RE, cardLast4, childBuyOrder, failureMessage, gatewaysForInstallment, gatewaysForPlan,
  khipuVerdict, newBuyOrder, oneclickUsername, oneclickVerdict, signKhipu, verifyKhipuSignature, webpayVerdict,
} from "@/modules/payments/domain/payments";
import { buildDteXml, buildTed, checkAmounts, DteError, issuerFromEnv, parseCaf, tedDD, verifyTed, xmlText, type IssuerData } from "@/modules/billing-sii/domain/dte";
import { bankCode, CHILE_BANKS, isKnownBank } from "@/modules/retention/domain/banks";
import { BCI_PAYROLL_HEADER, bciPayrollRows } from "@/modules/retention/domain/monthly";
import { buildZip, readZip } from "@/shared/lib/zip";
import { buildXlsx } from "@/shared/lib/xlsx";
import { csvCell, rowsToCsv } from "@/shared/lib/csv";
import { addMonths, churnPct, projectCashFlow, retentionPctFor } from "@/modules/executive/domain/cashflow";
import { AUDIT_PACKAGES, buildManifest, isAuditPackage, parsePeriod, sha256Hex } from "@/modules/audit/domain/packages";

/* -------------------------------------------------------------------------- */
describe("pasarelas por plan", () => {
  it("plan de pago único: Webpay, Bci Pagos o Khipu; en cuotas: Oneclick o Khipu", () => {
    expect(gatewaysForPlan("D1")).toEqual(["WEBPAY_PLUS", "BCI_PAGOS", "KHIPU"]);
    const multi = gatewaysForPlan("S1");
    expect(multi).toContain("ONECLICK");
    expect(multi).not.toContain("WEBPAY_PLUS");
  });
  it("una cuota pendiente se puede pagar a mano; Oneclick solo si el plan es en cuotas", () => {
    expect(gatewaysForInstallment(1)).toEqual(["WEBPAY_PLUS", "BCI_PAGOS", "KHIPU"]);
    expect(gatewaysForInstallment(4)).toContain("ONECLICK");
  });
});

describe("órdenes de compra", () => {
  it("cumplen el formato de Transbank y no se repiten", () => {
    const a = newBuyOrder();
    const b = newBuyOrder();
    expect(a).toMatch(BUY_ORDER_RE);
    expect(a.length).toBeLessThanOrEqual(26);
    expect(a).not.toBe(b);
    const child = childBuyOrder(a);
    expect(child).toMatch(BUY_ORDER_RE);
    expect(child).not.toBe(a);
  });
  it("el usuario Oneclick no expone datos personales", () => {
    expect(oneclickUsername("ABC-123")).toBe("k-abc-123");
    expect(cardLast4("XXXXXXXXXXXX6623")).toBe("6623");
    expect(cardLast4(null)).toBeNull();
  });
});

describe("firma Khipu", () => {
  const secret = "s3cr3t";
  const body = JSON.stringify({ payment_id: "p1", amount: 1000 });
  it("acepta la firma correcta dentro de la ventana", () => {
    const now = Date.now();
    expect(verifyKhipuSignature(body, signKhipu(body, secret, String(now)), secret, { now })).toBe(true);
    // t en segundos también vale
    const ts = String(Math.floor(now / 1000));
    expect(verifyKhipuSignature(body, signKhipu(body, secret, ts), secret, { now })).toBe(true);
  });
  it("rechaza cuerpo alterado, secreto distinto, cabecera ausente y repetición antigua", () => {
    const now = Date.now();
    const h = signKhipu(body, secret, String(now));
    expect(verifyKhipuSignature(`${body} `, h, secret, { now })).toBe(false);
    expect(verifyKhipuSignature(body, h, "otro", { now })).toBe(false);
    expect(verifyKhipuSignature(body, null, secret, { now })).toBe(false);
    expect(verifyKhipuSignature(body, h, secret, { now: now + 301_000 })).toBe(false);
  });
});

describe("lectura de respuestas de pasarelas", () => {
  it("Webpay y Oneclick: solo AUTHORIZED con código 0", () => {
    expect(webpayVerdict({ status: "AUTHORIZED", response_code: 0, amount: 5000 })).toEqual({ ok: true, amount: 5000, code: "OK" });
    expect(webpayVerdict({ status: "FAILED", response_code: -1, amount: 5000 }).ok).toBe(false);
    expect(oneclickVerdict({ details: [{ status: "AUTHORIZED", response_code: 0, amount: 7000 }] }).amount).toBe(7000);
    expect(oneclickVerdict({}).code).toBe("TBK_NO_DETAIL");
  });
  it("Bci Pagos: SUCCESS y CAPTURED; Khipu: done", () => {
    expect(bciVerdict({ result: "SUCCESS", status: "CAPTURED", totalCapturedAmount: 12000 })).toEqual({ ok: true, amount: 12000, code: "OK" });
    expect(bciVerdict({ result: "SUCCESS", status: "AUTHORIZED", totalCapturedAmount: 0 }).ok).toBe(false);
    expect(khipuVerdict({ status: "done", amount: "3000" })).toEqual({ ok: true, amount: 3000, code: "OK" });
    expect(khipuVerdict({ status: "verifying" }).ok).toBe(false);
  });
  it("mensajes al paciente", () => {
    expect(failureMessage("ABORTED")).toMatch(/Anulaste/);
    expect(failureMessage("BCI_CANCELLED")).toMatch(/Bci Pagos/);
    expect(failureMessage("TBK_-1")).toMatch(/banco/);
  });
});

/* -------------------------------------------------------------------------- */
describe("DTE: CAF, timbre y XML", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
  const priv = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  const pub = publicKey.export({ type: "spki", format: "pem" }).toString();
  const cafXml = (td: number, d = 1, h = 100) => `<?xml version="1.0"?>
<AUTORIZACION>
  <CAF version="1.0">
    <DA>
      <RE>76123456-7</RE><RS>KOINONOS SPA</RS><TD>${td}</TD>
      <RNG><D>${d}</D><H>${h}</H></RNG><FA>2026-12-01</FA>
      <RSAPK><M>AA==</M><E>Aw==</E></RSAPK><IDK>100</IDK>
    </DA>
    <FRMA algoritmo="SHA1withRSA">ZmFrZQ==</FRMA>
  </CAF>
  <RSASK>${priv}</RSASK>
  <RSAPUBK>${pub}</RSAPUBK>
</AUTORIZACION>`;
  const issuer: IssuerData = { rut: "76123456-7", legalName: "Koinonos SpA", activity: "Servicios de salud mental", acteco: "869010", address: "Av. Siempre Viva 123", commune: "Santiago" };

  it("lee el CAF y rechaza archivos que no lo son", () => {
    const caf = parseCaf(cafXml(41));
    expect(caf).toMatchObject({ issuerRut: "76123456-7", dteType: 41, from: 1, to: 100 });
    expect(caf.cafNode.startsWith("<CAF")).toBe(true);
    expect(caf.cafNode).not.toMatch(/>\s+</);
    expect(() => parseCaf("<x/>")).toThrow(DteError);
  });

  it("firma el TED con la llave del CAF y la firma se verifica", () => {
    const caf = parseCaf(cafXml(41));
    const t = { issuerRut: "76123456-7", type: 41 as const, folio: 7, issuedOn: "2026-12-08", receiverRut: "66666666-6", receiverName: "Sin receptor", total: 35000, firstItem: "Sesión de psicología", timestamp: "2026-12-08T10:00:00" };
    const ted = buildTed(t, caf);
    const sig = /<FRMT algoritmo="SHA1withRSA">([^<]+)<\/FRMT>/.exec(ted)![1]!;
    expect(verifyTed(tedDD(t, caf), sig, pub)).toBe(true);
    expect(verifyTed(tedDD({ ...t, total: 1 }, caf), sig, pub)).toBe(false);
    expect(() => buildTed({ ...t, folio: 101 }, caf)).toThrow(/no corresponde/);
    expect(() => buildTed({ ...t, type: 33 }, caf)).toThrow(DteError);
  });

  it("boleta exenta 41 con receptor anónimo e IndServicio 3", () => {
    const xml = buildDteXml(
      { id: "d1", type: 41, folio: 7, issuedOn: "2026-12-08", amounts: { net: 0, exempt: 35000, iva: 0, total: 35000 }, description: "Sesión de psicología", receiverRut: null, receiverName: null },
      issuer, parseCaf(cafXml(41)), new Date("2026-12-08T13:00:00Z"),
    );
    expect(xml).toContain("<IndServicio>3</IndServicio>");
    expect(xml).toContain("<RUTRecep>66666666-6</RUTRecep>");
    expect(xml).toContain("<RznSocEmisor>");
    expect(xml).toContain("<MntExe>35000</MntExe>");
    expect(xml).toContain("<IndExe>1</IndExe>");
  });

  it("factura afecta 33 con IVA y nota de crédito 61 que la anula", () => {
    const xml33 = buildDteXml(
      { id: "d2", type: 33, folio: 3, issuedOn: "2026-12-08", amounts: { net: 100000, exempt: 0, iva: 19000, total: 119000 }, description: "Bolsa Institucional Anónima N° 12", receiverRut: "77777777-7", receiverName: "Iglesia" },
      issuer, parseCaf(cafXml(33)),
    );
    expect(xml33).toContain("<TasaIVA>19</TasaIVA><IVA>19000</IVA>");
    expect(xml33).toContain("<Acteco>869010</Acteco>");
    const nc = buildDteXml(
      { id: "d3", type: 61, folio: 1, issuedOn: "2026-12-09", amounts: { net: 100000, exempt: 0, iva: 19000, total: 119000 }, description: "Anula factura", receiverRut: "77777777-7", receiverName: "Iglesia",
        reference: { type: 33, folio: 3, date: "2026-12-08", reason: "Devolución total", code: 1 } },
      issuer, parseCaf(cafXml(61)),
    );
    expect(nc).toContain("<TpoDocRef>33</TpoDocRef><FolioRef>3</FolioRef>");
    expect(nc).toContain("<CodRef>1</CodRef>");
    expect(() => buildDteXml({ id: "d4", type: 61, folio: 2, issuedOn: "2026-12-09", amounts: { net: 0, exempt: 1000, iva: 0, total: 1000 }, description: "x", receiverRut: null, receiverName: null },
      issuer, parseCaf(cafXml(61)))).toThrow(/referencia/);
  });

  it("montos: IVA al 19 % en la 33, todo exento en 34 y 41", () => {
    expect(() => checkAmounts(33, { net: 100, exempt: 0, iva: 19, total: 119 })).not.toThrow();
    expect(() => checkAmounts(33, { net: 100, exempt: 0, iva: 10, total: 110 })).toThrow(DteError);
    expect(() => checkAmounts(34, { net: 0, exempt: 500, iva: 0, total: 500 })).not.toThrow();
    expect(() => checkAmounts(41, { net: 100, exempt: 0, iva: 19, total: 119 })).toThrow(DteError);
    expect(() => checkAmounts(61, { net: 0, exempt: 500, iva: 0, total: 500 }, 41)).not.toThrow();
  });

  it("texto en ISO-8859-1 y escapado", () => {
    expect(xmlText("Sesión — <niños> & “padres”")).toBe("Sesión - &lt;niños&gt; &amp; &quot;padres&quot;");
    expect(xmlText("abcdef", 3)).toBe("abc");
  });

  it("no emite si faltan datos del emisor", () => {
    expect(() => issuerFromEnv("FOUNDATION", { SII_FOUNDATION_RUT: "65.111.222-3" }, "Fundación")).toThrow(/activity/);
    const ok = issuerFromEnv("SPA", { SII_SPA_RUT: "76.123.456-7", SII_SPA_GIRO: "Salud", SII_SPA_ACTECO: "869010", SII_SPA_ADDRESS: "Calle 1", SII_SPA_COMMUNE: "Santiago" }, "Koinonos SpA");
    expect(ok.rut).toBe("76123456-7");
  });
});

/* -------------------------------------------------------------------------- */
describe("bancos y nómina BCI", () => {
  it("códigos CMF de los bancos", () => {
    expect(bankCode("BCI / MACH")).toBe(16);
    expect(bankCode("BancoEstado")).toBe(12);
    expect(isKnownBank("Banco Inventado")).toBe(false);
    expect(new Set(CHILE_BANKS.map((b) => b.code)).size).toBe(CHILE_BANKS.length);
  });

  it("arma las 13 columnas y separa los bancos desconocidos", () => {
    const base = { holderRut: "12.345.678-5", holderName: "Ana Pérez", accountType: "CORRIENTE", accountNumber: "00123456", email: "ana@example.cl", liquidoClp: 254250, glosa: "Liquidación N° 2026-12-001" };
    const r = bciPayrollRows("98765432", [
      { ...base, settlementNo: "L-1", bankName: "BancoEstado", invoiceFolio: "345" },
      { ...base, settlementNo: "L-2", bankName: "Banco Inventado" },
    ]);
    expect(r.rows[0]).toEqual([...BCI_PAYROLL_HEADER]);
    expect(r.rows[0]).toHaveLength(13);
    expect(r.rows).toHaveLength(2);
    const row = r.rows[1]!;
    expect(row[0]).toBe(98765432);
    expect(row[1]).toBe("00123456"); // conserva el cero a la izquierda
    expect(row[2]).toBe(12);
    expect(row[3]).toBe(12345678);
    expect(row[4]).toBe("5");
    expect(row[6]).toBe(254250);
    expect(row[7]).toBe("345");
    expect(row[9]).toBe("OTR");
    expect(r.unknownBanks).toEqual(["L-2"]);
  });
});

describe("ZIP, XLSX y CSV", () => {
  it("el ZIP se lee de vuelta con nombres UTF-8 y CRC correcto", () => {
    const zip = buildZip([{ name: "a.txt", data: "hola" }, { name: "señal/b.csv", data: Buffer.from("x,y\r\n1,2\r\n") }]);
    const m = readZip(zip);
    expect(m.get("a.txt")!.toString()).toBe("hola");
    expect(m.get("señal/b.csv")!.toString()).toBe("x,y\r\n1,2\r\n");
  });
  it("el XLSX es un ZIP con libro, hoja y tipos", () => {
    const m = readZip(buildXlsx("Nomina", [["A", "B"], [1, "dos"], [null, "x&y"]]));
    expect([...m.keys()]).toEqual(expect.arrayContaining(["[Content_Types].xml", "xl/workbook.xml", "xl/worksheets/sheet1.xml"]));
    const sheet = m.get("xl/worksheets/sheet1.xml")!.toString();
    expect(sheet).toContain("<v>1</v>");
    expect(sheet).toContain("x&amp;y");
  });
  it("CSV: comillas, saltos y protección contra fórmulas", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("-5")).toBe("-5");
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(rowsToCsv([{ a: 1 }, { b: 2 }])).toBe("a,b\r\n1,\r\n,2\r\n");
  });
});

/* -------------------------------------------------------------------------- */
describe("flujo de caja proyectado", () => {
  it("meses y retención BHE por año", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    const t = { 2026: 15.25, 2027: 16, 2028: 17 };
    expect(retentionPctFor(2027, t)).toBe(16);
    expect(retentionPctFor(2030, t)).toBe(17);
    expect(retentionPctFor(2020, t)).toBe(15.25);
  });

  it("paga a profesionales, PPM y retención el mes siguiente; reserva IDPC sobre el margen", () => {
    const rows = projectCashFlow({
      receivables: [{ month: "2026-11", clp: 100_000 }, { month: "2026-12", clp: 1_000_000 }, { month: "2027-01", clp: 1_000_000 }],
      startMonth: "2026-12", months: 3, platformSharePct: 35, ppmPct: 0.125, idpcPct: 12.5,
      bheRetentionPctByYear: { 2026: 15.25, 2027: 16 }, pendingF29Clp: 50_000, pendingPayoutsClp: 200_000,
    });
    expect(rows.map((r) => r.month)).toEqual(["2026-12", "2027-01", "2027-02"]);
    const [dec, jan] = rows as [typeof rows[0], typeof rows[0]];
    expect(dec.inflowClp).toBe(1_100_000); // incluye lo atrasado
    expect(dec.payoutsNetClp).toBe(200_000);
    expect(dec.f29OtherClp).toBe(50_000);
    expect(dec.idpcReserveClp).toBe(Math.round(1_100_000 * 0.35 * 0.125));
    // Enero: profesionales 65 % de 1.100.000 = 715.000, retención 2026 15,25 %
    expect(jan.bheRetentionClp).toBe(Math.round(715_000 * 0.1525));
    expect(jan.payoutsNetClp).toBe(715_000 - jan.bheRetentionClp);
    expect(jan.ppmClp).toBe(Math.round(1_100_000 * 0.00125));
    expect(rows[2]!.cumulativeClp).toBe(rows.reduce((a, r) => a + r.netClp, 0));
  });

  it("churn PAT", () => {
    expect(churnPct(0, 0)).toBeNull();
    expect(churnPct(40, 3)).toBe(7.5);
  });
});

describe("paquetes de auditoría", () => {
  it("cuatro paquetes y todos verifican la cadena", () => {
    expect(Object.keys(AUDIT_PACKAGES)).toEqual(["SANITARIA", "EDUCACIONAL", "TRIBUTARIA", "PRIVACIDAD"]);
    for (const p of Object.values(AUDIT_PACKAGES)) expect(p.datasets[0]).toBe("chain_verification");
    expect(isAuditPackage("TRIBUTARIA")).toBe(true);
    expect(isAuditPackage("toString")).toBe(false);
  });
  it("periodo: por defecto 12 meses, máximo 3 años, desde antes que hasta", () => {
    const now = new Date("2026-12-08T12:00:00Z");
    const d = parsePeriod(null, null, now)!;
    expect(d.to).toEqual(now);
    expect(Math.round((d.to.getTime() - d.from.getTime()) / 86400_000)).toBe(365);
    expect(parsePeriod("2026-12-10", "2026-12-01")).toBeNull();
    expect(parsePeriod("2020-01-01", "2026-01-01")).toBeNull();
    expect(parsePeriod("2026-01-01", "2026-06-30")).not.toBeNull();
  });
  it("manifiesto con hash por archivo y estado de la cadena", () => {
    const m = buildManifest("PRIVACIDAD", new Date("2026-01-01T03:00:00Z"), new Date("2026-12-01T03:00:00Z"), new Date("2026-12-08T00:00:00Z"),
      [{ name: "arcop.csv", rows: 2, sha256: sha256Hex("x") }], null);
    expect(m.chainOk).toBe(true);
    expect(m.files[0]!.sha256).toBe("2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881");
    expect(buildManifest("SANITARIA", new Date(), new Date(), new Date(), [], 42).chainOk).toBe(false);
  });
});
