/**
 * Respuesta de los retornos de pasarela. Las cookies de sesión son
 * SameSite=Strict: una redirección HTTP iniciada desde Transbank o Bci Pagos
 * sigue siendo "cross-site" y llegaría sin sesión. Por eso se responde una
 * página mínima propia que navega al portal: esa navegación ya es del mismo
 * sitio y el navegador envía la sesión.
 */
import { NextResponse } from "next/server";

const RESULTS = new Set(["ok", "rechazado", "anulado", "pendiente", "revisar", "tarjeta-ok", "tarjeta-rechazada"]);

export function returnToPortal(result: string): NextResponse {
  const r = RESULTS.has(result) ? result : "revisar";
  const target = `/portal/pagos?resultado=${r}`;
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="0;url=${target}"><title>Volviendo a Koinonos…</title></head>
<body style="font-family:system-ui,sans-serif;padding:2rem"><p>Volviendo a Koinonos… Si no avanza, <a href="${target}">sigue aquí</a>.</p></body></html>`;
  return new NextResponse(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    },
  });
}
