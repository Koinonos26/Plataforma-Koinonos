import QRCode from "qrcode";

/**
 * Código QR (SVG como data URL) del enlace otpauth:// para que la persona lo
 * escanee con Google Authenticator u otra app. Se genera en el servidor: el
 * secreto no pasa por ningún servicio externo.
 */
export async function totpQrDataUrl(otpauth: string): Promise<string> {
  const svg = await QRCode.toString(otpauth, { type: "svg", errorCorrectionLevel: "M", margin: 2, width: 240 });
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
