"use client";
/**
 * Cliente HTTP del navegador.
 * - Agrega el token CSRF de doble envío (cookie k_csrf → encabezado x-csrf-token).
 * - Si el JWT de acceso venció (401), renueva la sesión una vez y reintenta.
 */
const CSRF_COOKIE = "k_csrf";

function readCookie(name: string): string | undefined {
  return document.cookie
    .split("; ")
    .find((c) => c.startsWith(`${name}=`))
    ?.split("=")[1];
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly body: Record<string, unknown>) {
    super(code);
  }
}

let refreshing: Promise<boolean> | null = null;
async function refreshOnce(): Promise<boolean> {
  refreshing ??= fetch("/api/auth/refresh", {
    method: "POST",
    headers: { "x-csrf-token": readCookie(CSRF_COOKIE) ?? "" },
    credentials: "same-origin",
  })
    .then((r) => r.ok)
    .finally(() => setTimeout(() => (refreshing = null), 0));
  return refreshing;
}

export async function api<T = Record<string, unknown>>(
  path: string,
  init: { method?: "GET" | "POST"; body?: unknown } = {},
  retry = true,
): Promise<T> {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      "x-csrf-token": readCookie(CSRF_COOKIE) ?? "",
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 401 && retry && !path.startsWith("/api/auth/")) {
    if (await refreshOnce()) return api<T>(path, init, false);
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, String(body.error ?? "ERROR"), body);
  return body as T;
}

/** Envía un formulario con archivo (multipart). El navegador fija el content-type. */
export async function apiUpload<T = Record<string, unknown>>(path: string, form: FormData, retry = true): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "x-csrf-token": readCookie(CSRF_COOKIE) ?? "" },
    body: form,
  });
  if (res.status === 401 && retry) {
    if (await refreshOnce()) return apiUpload<T>(path, form, false);
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, String(body.error ?? "ERROR"), body);
  return body as T;
}

/** Mensajes para los códigos de error de la API, en lenguaje claro. */
export const errorText: Record<string, string> = {
  INVALID_CREDENTIALS: "El correo o la contraseña no coinciden.",
  RATE_LIMITED: "Hiciste demasiados intentos. Espera unos minutos y vuelve a probar.",
  EMAIL_OR_RUT_IN_USE: "Ya existe una cuenta con ese correo o RUT. Prueba ingresando.",
  MFA_INVALID: "El código no es correcto. Revisa tu app autenticadora.",
  MFA_EXPIRED: "Pasó demasiado tiempo. Vuelve a ingresar tu contraseña.",
  DEMO_SLOT_BUSY: "La paciente o el profesional de prueba ya tiene una hora en este momento. Intenta en unos minutos.",
  GOOGLE_SIGNUP_EXPIRED: "Pasó demasiado tiempo. Vuelve a hacer clic en \"Crear mi cuenta con Google\".",
  OTP_INVALID: "El código no es correcto.",
  OTP_EXPIRED: "El código venció. Pide uno nuevo.",
  OTP_LOCKED: "Se agotaron los intentos. Pide un código nuevo.",
  NO_PHONE: "Necesitamos un celular registrado para enviarte el código.",
  ALREADY_SIGNED: "Este consentimiento ya está firmado.",
  ALREADY_REGISTERED: "Ya existe una ficha con ese RUT.",
  AGE_MISMATCH: "La fecha de nacimiento no corresponde a este tipo de registro.",
  DATE_NOT_ALLOWED: "Puedes registrar hoy o los últimos 7 días.",
  VALIDATION: "Revisa los datos marcados.",
  CSRF: "Tu sesión de navegación expiró. Recarga la página.",
  UNAUTHENTICATED: "Tu sesión terminó. Vuelve a ingresar.",
  INTERNAL: "Algo falló de nuestro lado. Inténtalo de nuevo en unos minutos.",
};

export function messageFor(e: unknown): string {
  if (e instanceof ApiError) {
    const m = e.body.message;
    return (typeof m === "string" && m) || errorText[e.code] || errorText.INTERNAL!;
  }
  return errorText.INTERNAL!;
}
