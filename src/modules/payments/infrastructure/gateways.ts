/**
 * Adaptadores HTTP de las pasarelas (sin SDK, solo fetch):
 *   - Transbank Webpay Plus y Oneclick Mall, API REST v1.2.
 *   - Khipu, API v3 (payment-api.khipu.com).
 *   - Bci Pagos: comercio electrónico sobre Mastercard Gateway (MPGS),
 *     integración Hosted Checkout (INITIATE_CHECKOUT + RETRIEVE ORDER).
 *
 * Variables de entorno:
 *   TRANSBANK_ENV=integration|production (por defecto integration)
 *   TRANSBANK_WEBPAY_COMMERCE_CODE, TRANSBANK_WEBPAY_API_KEY
 *   TRANSBANK_ONECLICK_COMMERCE_CODE (mall), TRANSBANK_ONECLICK_CHILD_COMMERCE_CODE, TRANSBANK_ONECLICK_API_KEY
 *   KHIPU_API_KEY, KHIPU_WEBHOOK_SECRET
 *   BCIPAGOS_GATEWAY_HOST (p. ej. https://na-gateway.mastercard.com, lo indica Bci Pagos),
 *   BCIPAGOS_MERCHANT_ID, BCIPAGOS_API_PASSWORD, BCIPAGOS_API_VERSION (por defecto 100)
 *   PAYMENTS_FAKE=1 → pasarela simulada (desarrollo y pruebas; prohibida en producción)
 *
 * En integración, si faltan las credenciales se usan las públicas de prueba
 * que Transbank publica para su ambiente de integración.
 */
import { isRealProduction } from "@/lib/env";

const TBK_HOSTS = { integration: "https://webpay3gint.transbank.cl", production: "https://webpay3g.transbank.cl" } as const;
const TBK_INTEGRATION = {
  webpayCommerce: "597055555532",
  mallCommerce: "597055555541",
  childCommerce: "597055555542",
  secret: "579B532A7440BB0C9079DED94D31EA1615BACEB56610332264630D42D0A36B1C",
};
const KHIPU_HOST = "https://payment-api.khipu.com";

export interface WebpayCreate { token: string; url: string }
export interface OneclickStart { token: string; url_webpay: string }
export interface OneclickFinish { response_code: number; tbk_user?: string; card_type?: string; card_number?: string; authorization_code?: string }
export interface KhipuCreate { payment_id: string; payment_url: string }
export interface BciSession { sessionId: string; successIndicator: string | null; host: string }
export type Json = Record<string, unknown>;

export interface PaymentGateways {
  readonly name: string;
  webpayCreate(i: { buyOrder: string; sessionId: string; amount: number; returnUrl: string }): Promise<WebpayCreate>;
  webpayCommit(token: string): Promise<Json>;
  webpayStatus(token: string): Promise<Json>;
  webpayRefund(token: string, amount: number): Promise<Json>;
  oneclickStart(i: { username: string; email: string; responseUrl: string }): Promise<OneclickStart>;
  oneclickFinish(token: string): Promise<OneclickFinish>;
  oneclickDelete(i: { username: string; tbkUser: string }): Promise<void>;
  oneclickAuthorize(i: { username: string; tbkUser: string; buyOrder: string; childBuyOrder: string; amount: number }): Promise<Json>;
  /** null si Transbank no conoce la orden (nunca se autorizó). */
  oneclickStatus(buyOrder: string): Promise<Json | null>;
  oneclickRefund(i: { buyOrder: string; childBuyOrder: string; amount: number }): Promise<Json>;
  khipuCreate(i: { amount: number; subject: string; transactionId: string; notifyUrl: string; returnUrl: string; cancelUrl: string; payerEmail?: string }): Promise<KhipuCreate>;
  khipuGet(paymentId: string): Promise<Json>;
  /** true si hay credenciales de Bci Pagos. */
  bciConfigured(): boolean;
  bciCreateSession(i: { orderId: string; amount: number; description: string; returnUrl: string; cancelUrl: string }): Promise<BciSession>;
  /** null si el gateway no conoce la orden. */
  bciRetrieveOrder(orderId: string): Promise<Json | null>;
  bciRefund(i: { orderId: string; amount: number; transactionId: string }): Promise<Json>;
}

export class GatewayHttpError extends Error {
  constructor(readonly status: number, readonly body: string) {
    super(`Pasarela respondió ${status}`);
  }
}

async function call(fetchImpl: typeof fetch, url: string, init: RequestInit & { headers: Record<string, string> }): Promise<Json> {
  const res = await fetchImpl(url, { ...init, headers: { "content-type": "application/json", ...init.headers }, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  if (!res.ok) throw new GatewayHttpError(res.status, text.slice(0, 500));
  return text ? (JSON.parse(text) as Json) : {};
}

export class HttpPaymentGateways implements PaymentGateways {
  readonly name = "http";
  private readonly tbk: { host: string; webpayCode: string; webpayKey: string; mallCode: string; childCode: string; oneclickKey: string };
  private readonly khipuKey: string | undefined;
  private readonly bci: { host: string; merchant: string; password: string; version: string } | null;

  constructor(env: NodeJS.ProcessEnv = process.env, private readonly fetchImpl: typeof fetch = fetch) {
    const prod = env.TRANSBANK_ENV === "production";
    const need = (k: string, fallback: string) => {
      const v = env[k];
      if (v) return v;
      if (prod) throw new Error(`${k} es obligatoria con TRANSBANK_ENV=production`);
      return fallback;
    };
    this.tbk = {
      host: TBK_HOSTS[prod ? "production" : "integration"],
      webpayCode: need("TRANSBANK_WEBPAY_COMMERCE_CODE", TBK_INTEGRATION.webpayCommerce),
      webpayKey: need("TRANSBANK_WEBPAY_API_KEY", TBK_INTEGRATION.secret),
      mallCode: need("TRANSBANK_ONECLICK_COMMERCE_CODE", TBK_INTEGRATION.mallCommerce),
      childCode: need("TRANSBANK_ONECLICK_CHILD_COMMERCE_CODE", TBK_INTEGRATION.childCommerce),
      oneclickKey: need("TRANSBANK_ONECLICK_API_KEY", TBK_INTEGRATION.secret),
    };
    this.khipuKey = env.KHIPU_API_KEY;
    this.bci =
      env.BCIPAGOS_GATEWAY_HOST && env.BCIPAGOS_MERCHANT_ID && env.BCIPAGOS_API_PASSWORD
        ? {
            host: env.BCIPAGOS_GATEWAY_HOST.replace(/\/$/, ""),
            merchant: env.BCIPAGOS_MERCHANT_ID,
            password: env.BCIPAGOS_API_PASSWORD,
            version: env.BCIPAGOS_API_VERSION ?? "100",
          }
        : null;
    if (this.bci && !this.bci.host.startsWith("https://")) throw new Error("BCIPAGOS_GATEWAY_HOST debe ser https");
  }

  private mpgs(path: string, method: string, body?: Json) {
    if (!this.bci) throw new Error("Bci Pagos no está configurado (BCIPAGOS_*)");
    const auth = Buffer.from(`merchant.${this.bci.merchant}:${this.bci.password}`).toString("base64");
    return call(this.fetchImpl, `${this.bci.host}/api/rest/version/${this.bci.version}/merchant/${encodeURIComponent(this.bci.merchant)}${path}`, {
      method,
      headers: { authorization: `Basic ${auth}` },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  bciConfigured(): boolean {
    return this.bci !== null;
  }
  async bciCreateSession(i: { orderId: string; amount: number; description: string; returnUrl: string; cancelUrl: string }): Promise<BciSession> {
    const r = await this.mpgs("/session", "POST", {
      apiOperation: "INITIATE_CHECKOUT",
      interaction: {
        operation: "PURCHASE",
        merchant: { name: "Koinonos" },
        returnUrl: i.returnUrl,
        cancelUrl: i.cancelUrl,
        locale: "es_CL",
      },
      // CLP no tiene decimales.
      order: { id: i.orderId, amount: String(i.amount), currency: "CLP", description: i.description.slice(0, 127) },
    });
    const session = r.session as { id?: unknown } | undefined;
    if (typeof session?.id !== "string") throw new Error("Bci Pagos sin session.id");
    return { sessionId: session.id, successIndicator: typeof r.successIndicator === "string" ? r.successIndicator : null, host: this.bci!.host };
  }
  async bciRetrieveOrder(orderId: string): Promise<Json | null> {
    try {
      return await this.mpgs(`/order/${encodeURIComponent(orderId)}`, "GET");
    } catch (e) {
      if (e instanceof GatewayHttpError && (e.status === 400 || e.status === 404)) return null;
      throw e;
    }
  }
  bciRefund(i: { orderId: string; amount: number; transactionId: string }) {
    return this.mpgs(`/order/${encodeURIComponent(i.orderId)}/transaction/${encodeURIComponent(i.transactionId)}`, "PUT", {
      apiOperation: "REFUND",
      transaction: { amount: String(i.amount), currency: "CLP" },
    });
  }

  private webpay(path: string, method: string, body?: Json) {
    return call(this.fetchImpl, `${this.tbk.host}/rswebpaytransaction/api/webpay/v1.2${path}`, {
      method,
      headers: { "Tbk-Api-Key-Id": this.tbk.webpayCode, "Tbk-Api-Key-Secret": this.tbk.webpayKey },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  private oneclick(path: string, method: string, body?: Json) {
    return call(this.fetchImpl, `${this.tbk.host}/rswebpaytransaction/api/oneclick/v1.2${path}`, {
      method,
      headers: { "Tbk-Api-Key-Id": this.tbk.mallCode, "Tbk-Api-Key-Secret": this.tbk.oneclickKey },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  private khipu(path: string, method: string, body?: Json) {
    if (!this.khipuKey) throw new Error("KHIPU_API_KEY no está definida");
    return call(this.fetchImpl, `${KHIPU_HOST}/v3${path}`, { method, headers: { "x-api-key": this.khipuKey }, body: body ? JSON.stringify(body) : undefined });
  }

  async webpayCreate(i: { buyOrder: string; sessionId: string; amount: number; returnUrl: string }): Promise<WebpayCreate> {
    const r = await this.webpay("/transactions", "POST", { buy_order: i.buyOrder, session_id: i.sessionId, amount: i.amount, return_url: i.returnUrl });
    if (typeof r.token !== "string" || typeof r.url !== "string") throw new Error("Webpay sin token");
    return { token: r.token, url: r.url };
  }
  webpayCommit(token: string) {
    return this.webpay(`/transactions/${encodeURIComponent(token)}`, "PUT");
  }
  webpayStatus(token: string) {
    return this.webpay(`/transactions/${encodeURIComponent(token)}`, "GET");
  }
  webpayRefund(token: string, amount: number) {
    return this.webpay(`/transactions/${encodeURIComponent(token)}/refunds`, "POST", { amount });
  }

  async oneclickStart(i: { username: string; email: string; responseUrl: string }): Promise<OneclickStart> {
    const r = await this.oneclick("/inscriptions", "POST", { username: i.username, email: i.email, response_url: i.responseUrl });
    if (typeof r.token !== "string" || typeof r.url_webpay !== "string") throw new Error("Oneclick sin token");
    return { token: r.token, url_webpay: r.url_webpay };
  }
  async oneclickFinish(token: string): Promise<OneclickFinish> {
    return (await this.oneclick(`/inscriptions/${encodeURIComponent(token)}`, "PUT")) as unknown as OneclickFinish;
  }
  async oneclickDelete(i: { username: string; tbkUser: string }): Promise<void> {
    await this.oneclick("/inscriptions", "DELETE", { tbk_user: i.tbkUser, username: i.username });
  }
  oneclickAuthorize(i: { username: string; tbkUser: string; buyOrder: string; childBuyOrder: string; amount: number }) {
    return this.oneclick("/transactions", "POST", {
      username: i.username,
      tbk_user: i.tbkUser,
      buy_order: i.buyOrder,
      details: [{ commerce_code: this.tbk.childCode, buy_order: i.childBuyOrder, amount: i.amount, installments_number: 1 }],
    });
  }
  async oneclickStatus(buyOrder: string): Promise<Json | null> {
    try {
      return await this.oneclick(`/transactions/${encodeURIComponent(buyOrder)}`, "GET");
    } catch (e) {
      if (e instanceof GatewayHttpError && (e.status === 404 || e.status === 422)) return null;
      throw e;
    }
  }
  oneclickRefund(i: { buyOrder: string; childBuyOrder: string; amount: number }) {
    return this.oneclick(`/transactions/${encodeURIComponent(i.buyOrder)}/refunds`, "POST", {
      commerce_code: this.tbk.childCode,
      detail_buy_order: i.childBuyOrder,
      amount: i.amount,
    });
  }

  async khipuCreate(i: { amount: number; subject: string; transactionId: string; notifyUrl: string; returnUrl: string; cancelUrl: string; payerEmail?: string }): Promise<KhipuCreate> {
    const r = await this.khipu("/payments", "POST", {
      amount: i.amount,
      currency: "CLP",
      subject: i.subject,
      transaction_id: i.transactionId,
      notify_url: i.notifyUrl,
      notify_api_version: "3.0",
      return_url: i.returnUrl,
      cancel_url: i.cancelUrl,
      ...(i.payerEmail ? { payer_email: i.payerEmail } : {}),
    });
    if (typeof r.payment_id !== "string" || typeof r.payment_url !== "string") throw new Error("Khipu sin payment_id");
    return { payment_id: r.payment_id, payment_url: r.payment_url };
  }
  khipuGet(paymentId: string) {
    return this.khipu(`/payments/${encodeURIComponent(paymentId)}`, "GET");
  }
}

/**
 * Pasarela simulada: aprueba todo salvo montos terminados en 13 (rechazo) o
 * tarjetas marcadas para rechazo. Guarda las operaciones para las pruebas.
 */
export class FakePaymentGateways implements PaymentGateways {
  readonly name = "fake";
  readonly calls: { op: string; args: unknown }[] = [];
  /** Montos que el siguiente cargo Oneclick rechazará (pruebas de reintentos). */
  rejectNext = 0;
  /** Simula que el cargo Oneclick se cae por timeout tras autorizar en Transbank. */
  timeoutAfterAuthorize = false;
  private readonly webpayTx = new Map<string, { buyOrder: string; amount: number; committed: boolean; status: string }>();
  private readonly oneclickTx = new Map<string, Json>();
  private readonly khipuTx = new Map<string, { amount: number; status: string; transactionId: string }>();
  private readonly bciOrders = new Map<string, { amount: number; status: string }>();
  private seq = 0;

  constructor() {
    if (isRealProduction()) throw new Error("PAYMENTS_FAKE está prohibido en producción");
  }

  private log(op: string, args: unknown) {
    this.calls.push({ op, args });
  }

  async webpayCreate(i: { buyOrder: string; sessionId: string; amount: number; returnUrl: string }) {
    this.log("webpayCreate", i);
    const token = `fake-wp-${++this.seq}-${i.buyOrder}`;
    this.webpayTx.set(token, { buyOrder: i.buyOrder, amount: i.amount, committed: false, status: i.amount % 100 === 13 ? "FAILED" : "AUTHORIZED" });
    return { token, url: "https://webpay3gint.transbank.cl/webpayserver/initTransaction" };
  }
  async webpayCommit(token: string) {
    this.log("webpayCommit", token);
    const t = this.webpayTx.get(token);
    if (!t) throw new GatewayHttpError(422, "token desconocido");
    if (t.committed) throw new GatewayHttpError(422, "ya confirmada");
    t.committed = true;
    return { status: t.status, response_code: t.status === "AUTHORIZED" ? 0 : -1, amount: t.amount, buy_order: t.buyOrder, authorization_code: "1213" };
  }
  async webpayStatus(token: string) {
    const t = this.webpayTx.get(token);
    if (!t) throw new GatewayHttpError(422, "token desconocido");
    return { status: t.committed ? t.status : "INITIALIZED", response_code: t.committed && t.status === "AUTHORIZED" ? 0 : -1, amount: t.amount, buy_order: t.buyOrder };
  }
  async webpayRefund(token: string, amount: number) {
    this.log("webpayRefund", { token, amount });
    return { type: "NULLIFIED", response_code: 0 };
  }
  async oneclickStart(i: { username: string; email: string; responseUrl: string }) {
    this.log("oneclickStart", i);
    return { token: `fake-ins-${++this.seq}`, url_webpay: "https://webpay3gint.transbank.cl/webpayserver/bp_multicode_inscription.cgi" };
  }
  async oneclickFinish(token: string) {
    this.log("oneclickFinish", token);
    return { response_code: 0, tbk_user: `tbk-${token}`, card_type: "Visa", card_number: "XXXXXXXXXXXX6623", authorization_code: "1213" };
  }
  async oneclickDelete(i: { username: string; tbkUser: string }) {
    this.log("oneclickDelete", i);
  }
  async oneclickAuthorize(i: { username: string; tbkUser: string; buyOrder: string; childBuyOrder: string; amount: number }) {
    this.log("oneclickAuthorize", i);
    const reject = this.rejectNext > 0;
    if (reject) this.rejectNext--;
    const body = {
      buy_order: i.buyOrder,
      details: [{ amount: i.amount, status: reject ? "FAILED" : "AUTHORIZED", response_code: reject ? -1 : 0, buy_order: i.childBuyOrder, installments_number: 1 }],
    };
    this.oneclickTx.set(i.buyOrder, body);
    if (this.timeoutAfterAuthorize) {
      this.timeoutAfterAuthorize = false;
      throw new Error("timeout");
    }
    return body;
  }
  async oneclickStatus(buyOrder: string) {
    this.log("oneclickStatus", buyOrder);
    return this.oneclickTx.get(buyOrder) ?? null;
  }
  async oneclickRefund(i: { buyOrder: string; childBuyOrder: string; amount: number }) {
    this.log("oneclickRefund", i);
    return { type: "NULLIFIED", response_code: 0 };
  }
  async khipuCreate(i: { amount: number; subject: string; transactionId: string; notifyUrl: string; returnUrl: string; cancelUrl: string }) {
    this.log("khipuCreate", i);
    const id = `fakekhipu${++this.seq}`;
    this.khipuTx.set(id, { amount: i.amount, status: "pending", transactionId: i.transactionId });
    return { payment_id: id, payment_url: `https://khipu.com/payment/info/${id}` };
  }
  async khipuGet(paymentId: string) {
    const t = this.khipuTx.get(paymentId);
    if (!t) throw new GatewayHttpError(404, "no existe");
    return { payment_id: paymentId, status: t.status, amount: t.amount, transaction_id: t.transactionId };
  }
  bciConfigured() {
    return true;
  }
  async bciCreateSession(i: { orderId: string; amount: number; description: string; returnUrl: string; cancelUrl: string }) {
    this.log("bciCreateSession", i);
    this.bciOrders.set(i.orderId, { amount: i.amount, status: i.amount % 100 === 13 ? "FAILED" : "CAPTURED" });
    return { sessionId: `SESSION-fake-${++this.seq}`, successIndicator: "fake-indicator", host: "https://na-gateway.mastercard.com" };
  }
  async bciRetrieveOrder(orderId: string) {
    this.log("bciRetrieveOrder", orderId);
    const o = this.bciOrders.get(orderId);
    if (!o) return null;
    return {
      id: orderId,
      result: o.status === "CAPTURED" ? "SUCCESS" : "FAILURE",
      status: o.status,
      amount: o.amount,
      totalCapturedAmount: o.status === "CAPTURED" ? o.amount : 0,
      transaction: [{ transaction: { id: "1", type: "PAYMENT" } }],
    };
  }
  async bciRefund(i: { orderId: string; amount: number; transactionId: string }) {
    this.log("bciRefund", i);
    return { result: "SUCCESS" };
  }

  /** Simulador: Khipu concilia la transferencia. */
  khipuMarkDone(paymentId: string) {
    const t = this.khipuTx.get(paymentId);
    if (t) t.status = "done";
  }
}

let current: PaymentGateways | undefined;
export function paymentGateways(env: NodeJS.ProcessEnv = process.env): PaymentGateways {
  current ??= env.PAYMENTS_FAKE === "1" ? new FakePaymentGateways() : new HttpPaymentGateways(env);
  return current;
}
/** Solo pruebas. */
export function setPaymentGateways(g: PaymentGateways | undefined): void {
  current = g;
}
