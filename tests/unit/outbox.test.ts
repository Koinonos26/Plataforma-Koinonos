import { describe, expect, it } from "vitest";
import { patientRetention } from "@/config/koinonos.config";
import { decideAfterWhatsApp, idempotencyKey, isHighRisk, noticeContent, primaryChannel } from "@/modules/retention/domain/outbox";
import { WhatsAppCloudSender, type WhatsAppResult } from "@/lib/notify/messenger";

const now = new Date("2026-12-07T12:00:00Z");
const transient: WhatsAppResult = { ok: false, kind: "TRANSIENT", status: 503, code: null, error: "Service Unavailable", wamid: null };

describe("bandeja de avisos: idempotencia y canal (reglas 5 y 6)", () => {
  it("idempotency_key = sha256(ref_id:trigger), estable y distinta por disparador", () => {
    const a = idempotencyKey("11111111-1111-4111-8111-111111111111", "recordatorio_48h");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(idempotencyKey("11111111-1111-4111-8111-111111111111", "recordatorio_48h")).toBe(a);
    expect(idempotencyKey("11111111-1111-4111-8111-111111111111", "recordatorio_2h")).not.toBe(a);
  });

  it("las 4 plantillas aprobadas son UTILITY y van por WhatsApp; la receta va por correo", () => {
    expect(Object.keys(patientRetention.whatsappTemplates).sort()).toEqual(["alerta_rom_24h", "inactividad_12d", "recordatorio_2h", "recordatorio_48h"]);
    for (const t of Object.values(patientRetention.whatsappTemplates)) expect(t.category).toBe("UTILITY");
    expect(primaryChannel("recordatorio_48h")).toBe("WHATSAPP");
    expect(primaryChannel("receta_vence_25d")).toBe("EMAIL");
  });

  it("si Meta reclasifica a MARKETING: correo + in-app, WhatsApp solo para alto riesgo", () => {
    const cfg = patientRetention.whatsappTemplates.inactividad_12d;
    const original = cfg.category;
    cfg.category = "MARKETING";
    try {
      expect(primaryChannel("inactividad_12d")).toBe("EMAIL");
      expect(primaryChannel("inactividad_12d", { highRisk: true })).toBe("WHATSAPP");
    } finally {
      cfg.category = original;
    }
  });

  it("alto riesgo: créditos pagados por vencer en 30 días o 24+ días sin actividad", () => {
    const soon = new Date(now.getTime() + 20 * 86_400_000);
    const later = new Date(now.getTime() + 90 * 86_400_000);
    expect(isHighRisk({ creditsLeft: 3, endsAt: soon, daysInactive: 12 }, now)).toBe(true);
    expect(isHighRisk({ creditsLeft: 3, endsAt: later, daysInactive: 24 }, now)).toBe(true);
    expect(isHighRisk({ creditsLeft: 3, endsAt: later, daysInactive: 12 }, now)).toBe(false);
    expect(isHighRisk({ creditsLeft: 0, endsAt: soon, daysInactive: 40 }, now)).toBe(false);
  });

  it("textos transaccionales sin datos clínicos; inactividad habla solo de créditos pagados", () => {
    const c = noticeContent({ trigger: "inactividad_12d", firstName: "Ana", creditsLeft: 3, expiresOn: "15 de enero de 2027", link: "/portal/agenda" }, "https://app.koinonos.cl");
    expect(c.whatsapp).toEqual(["Ana", "3", "15 de enero de 2027", "https://app.koinonos.cl/portal/agenda"]);
    expect(c.email.text).toContain("3 sesiones pagadas disponibles");
    const all = ["recordatorio_48h", "recordatorio_2h", "alerta_rom_24h"].map((t) =>
      noticeContent({ trigger: t, firstName: "Ana", when: "lunes", time: "10:30", link: "/portal" } as never, "https://x.cl"));
    for (const n of [c, ...all]) {
      const text = `${n.email.text} ${n.inApp.body} ${n.whatsapp.join(" ")}`.toLowerCase();
      expect(text).not.toMatch(/psiquiatr|psicoterap|depresi|ansiedad|diagn[oó]stic|\bphq|\bgad-?7|\bbat-?12|medicamento/);
    }
  });
});

describe("reintentos de WhatsApp", () => {
  it("5xx sin wamid: reintenta a +5 y +15 min, luego respaldo por correo", () => {
    const d1 = decideAfterWhatsApp(0, transient, now);
    expect(d1).toMatchObject({ action: "RETRY", attempts: 1 });
    expect(d1.action === "RETRY" && d1.nextAttemptAt.getTime() - now.getTime()).toBe(5 * 60_000);
    const d2 = decideAfterWhatsApp(1, transient, now);
    expect(d2.action === "RETRY" && d2.nextAttemptAt.getTime() - now.getTime()).toBe(15 * 60_000);
    expect(decideAfterWhatsApp(2, transient, now)).toMatchObject({ action: "FALLBACK_EMAIL", attempts: 3, incident: "WHATSAPP_RETRIES_EXHAUSTED" });
  });

  it("timeout sin wamid también se reintenta", () => {
    expect(decideAfterWhatsApp(0, { ...transient, status: null, error: "TimeoutError" }, now).action).toBe("RETRY");
  });

  it("con wamid o error permanente no hay reintento: correo + incidencia", () => {
    expect(decideAfterWhatsApp(0, { ...transient, wamid: "wamid.X" }, now)).toMatchObject({ action: "FALLBACK_EMAIL", wamid: "wamid.X", incident: "WHATSAPP_PERMANENT_ERROR" });
    expect(decideAfterWhatsApp(0, { ok: false, kind: "PERMANENT", status: 400, code: 131026, error: "Message undeliverable", wamid: null }, now))
      .toMatchObject({ action: "FALLBACK_EMAIL", incident: "WHATSAPP_PERMANENT_ERROR" });
  });

  it("éxito guarda el wamid", () => {
    expect(decideAfterWhatsApp(1, { ok: true, wamid: "wamid.OK" }, now)).toEqual({ action: "SENT", wamid: "wamid.OK" });
  });
});

describe("cliente WhatsApp Cloud: clasificación de respuestas", () => {
  const cfg = { phoneNumberId: "1", accessToken: "t", graphVersion: "v21.0", language: "es" };
  const respond = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("200 con wamid → ok", async () => {
    const s = new WhatsAppCloudSender(cfg, respond(200, { messages: [{ id: "wamid.A" }] }) as unknown as typeof fetch);
    expect(await s.send("+56911111111", "recordatorio_2h", ["Ana", "10:30", "https://x"])).toEqual({ ok: true, wamid: "wamid.A" });
  });

  it("503 → TRANSIENT; 400 (sin WhatsApp) → PERMANENT con código de Meta", async () => {
    const s5 = new WhatsAppCloudSender(cfg, respond(503, {}) as unknown as typeof fetch);
    expect(await s5.send("+56911111111", "recordatorio_2h", [])).toMatchObject({ ok: false, kind: "TRANSIENT", status: 503, wamid: null });
    const s4 = new WhatsAppCloudSender(cfg, respond(400, { error: { code: 131026, message: "Message undeliverable" } }) as unknown as typeof fetch);
    expect(await s4.send("+56911111111", "recordatorio_2h", [])).toMatchObject({ ok: false, kind: "PERMANENT", code: 131026 });
  });

  it("error de red o timeout → TRANSIENT sin wamid", async () => {
    const s = new WhatsAppCloudSender(cfg, (async () => { throw new DOMException("timeout", "TimeoutError"); }) as unknown as typeof fetch);
    expect(await s.send("+56911111111", "recordatorio_2h", [])).toMatchObject({ ok: false, kind: "TRANSIENT", status: null, wamid: null });
  });
});
