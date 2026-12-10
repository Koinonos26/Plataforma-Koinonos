#!/usr/bin/env node
/**
 * Revisa las variables de entorno antes de desplegar. Imprime solo NOMBRES,
 * nunca valores.   node scripts/check-env.mjs [pruebas|produccion]
 * Sale con código 1 si falta algo obligatorio para ese entorno.
 */
import { minSecretOk } from "./staging-secrets.mjs";

const target = process.argv[2] === "produccion" ? "produccion" : "pruebas";
const env = { ...process.env };
// En pruebas con KOINONOS_STAGING_SECRET, estas variables se derivan al arrancar (src/lib/staging-env.ts).
if (target === "pruebas" && env.APP_ENV === "staging" && minSecretOk(env.KOINONOS_STAGING_SECRET)) {
  const derived = ["JOBS_SECRET", "HASH_PEPPER_BASE64", "JWT_SIGNING_KEY_BASE64", "DATA_KEYS_JSON", "PAYMENTS_FAKE"];
  if (env.POSTGRES_URL || env.POSTGRES_PRISMA_URL) derived.push("DATABASE_URL", "JOBS_DATABASE_URL", "SURVEY_DATABASE_URL");
  if (env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL) derived.push("APP_URL");
  for (const n of derived) env[n] ??= n === "PAYMENTS_FAKE" ? "1" : n === "APP_URL" ? "https://derivada" : n.endsWith("_URL") ? "derivada?sslmode=require" : "x".repeat(44);
  console.log("Variables derivadas de KOINONOS_STAGING_SECRET: " + derived.join(", "));
}
const missing = [];
const warn = [];
const need = (names, list = missing) => { for (const n of names) if (!env[n]) list.push(n); };

need(["APP_URL", "DATABASE_URL", "JOBS_DATABASE_URL", "SURVEY_DATABASE_URL", "JOBS_SECRET", "HASH_PEPPER_BASE64"]);
if (!env.DATA_KEYS_JSON && !env.LOCAL_DATA_KEY_BASE64 && !env.KMS_KEY_ID) missing.push("DATA_KEYS_JSON | LOCAL_DATA_KEY_BASE64 | KMS_KEY_ID");
if (env.JOBS_SECRET && env.JOBS_SECRET.length < 32) missing.push("JOBS_SECRET (mínimo 32 caracteres)");
if (env.APP_URL && !env.APP_URL.startsWith("https://")) (target === "produccion" ? missing : warn).push("APP_URL debe ser https");
for (const n of ["DATABASE_URL", "JOBS_DATABASE_URL", "SURVEY_DATABASE_URL"]) {
  if (env[n] && !/sslmode=(require|verify-full)/.test(env[n])) (target === "produccion" ? missing : warn).push(`${n} sin sslmode=require`);
}

if (target === "produccion") {
  if (env.NODE_ENV !== "production") missing.push("NODE_ENV=production");
  if (env.APP_ENV !== "production") missing.push("APP_ENV=production");
  if (env.KOINONOS_STAGING_SECRET) missing.push("KOINONOS_STAGING_SECRET no debe existir en producción");
  if (env.PAYMENTS_FAKE === "1") missing.push("PAYMENTS_FAKE debe ser 0");
  // Llaves de la ficha: mientras no exista el adaptador KMS, el piloto usa llaves como variables
  // "Sensitive" de Vercel (KMS_PROVIDER=variables), generadas con npm run prod:secretos.
  if (env.KMS_PROVIDER !== "variables") missing.push("KMS_PROVIDER=variables (el adaptador KMS aws | gcp | azure aún no está programado)");
  else warn.push("Llaves de la ficha como variables: aceptable para el piloto; programar KMS antes de abrir al público");
  if (!env.DATA_KEYS_JSON) missing.push("DATA_KEYS_JSON (npm run prod:secretos)");
  if (env.LOCAL_DATA_KEY_BASE64) missing.push("LOCAL_DATA_KEY_BASE64 no debe existir en producción");
  need(["JWT_SIGNING_KEY_BASE64"]);
  // Pagos: basta una pasarela completa; las demás se activan después del piloto.
  const gateways = {
    "Webpay Plus": ["TRANSBANK_WEBPAY_COMMERCE_CODE", "TRANSBANK_WEBPAY_API_KEY"],
    Khipu: ["KHIPU_API_KEY", "KHIPU_WEBHOOK_SECRET"],
    "Bci Pagos": ["BCIPAGOS_GATEWAY_HOST", "BCIPAGOS_MERCHANT_ID", "BCIPAGOS_API_PASSWORD"],
  };
  const ready = Object.entries(gateways).filter(([, vars]) => vars.every((v) => env[v])).map(([name]) => name);
  if (ready.length === 0) missing.push("Al menos una pasarela de pago completa (Webpay Plus, Khipu o Bci Pagos)");
  else console.log(`Pasarelas configuradas: ${ready.join(", ")}`);
  if (env.TRANSBANK_WEBPAY_API_KEY && env.TRANSBANK_ENV !== "production") missing.push("TRANSBANK_ENV=production");
  if (!env.TRANSBANK_ONECLICK_API_KEY) warn.push("Oneclick sin configurar: no habrá cobro automático de cuotas");
  need(["DTE_API_URL", "DTE_API_KEY",
        "SII_SPA_RUT", "SII_SPA_GIRO", "SII_SPA_ACTECO", "SII_SPA_ADDRESS", "SII_SPA_COMMUNE",
        "SII_FOUNDATION_RUT", "SII_FOUNDATION_GIRO", "SII_FOUNDATION_ACTECO", "SII_FOUNDATION_ADDRESS", "SII_FOUNDATION_COMMUNE",
        "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]);
  need(["BCI_CHARGE_ACCOUNT", "WHATSAPP_APP_SECRET"], warn);
  for (const n of ["SEED_DEMO_PASSWORD", "GOOGLE_STAGING_ADMIN_EMAILS"]) if (env[n]) missing.push(`${n} no debe existir en producción`);
} else {
  if (env.PAYMENTS_FAKE !== "1" && !env.TRANSBANK_WEBPAY_API_KEY) warn.push("Sin credenciales de pago: use PAYMENTS_FAKE=1 o las de integración de Transbank");
  need(["LIVEKIT_URL", "WHATSAPP_APP_SECRET", "DTE_API_URL", "KHIPU_WEBHOOK_SECRET"], warn);
}

console.log(`Entorno: ${target}`);
if (warn.length) console.log(`Avisos (no bloquean):\n  - ${warn.join("\n  - ")}`);
if (missing.length) {
  console.log(`Falta o está mal:\n  - ${missing.join("\n  - ")}`);
  process.exit(1);
}
console.log("Variables obligatorias completas.");
