/**
 * RUT chileno: limpieza, dígito verificador (Módulo 11), validación y formato.
 * El RUT normalizado ("12345678-5") es la forma que se cifra y se hashea.
 */

/** Quita puntos, guiones y espacios; pasa la K a mayúscula. */
export function cleanRut(input: string): string {
  return input.replace(/[^0-9kK]/g, "").toUpperCase();
}

/** Calcula el dígito verificador con el algoritmo Módulo 11. */
export function computeDv(body: string): string {
  if (!/^\d+$/.test(body)) throw new Error("El cuerpo del RUT debe ser numérico");
  let sum = 0;
  let factor = 2;
  for (let i = body.length - 1; i >= 0; i--) {
    sum += Number(body[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const dv = 11 - (sum % 11);
  if (dv === 11) return "0";
  if (dv === 10) return "K";
  return String(dv);
}

/** Valida formato y dígito verificador. Acepta "12.345.678-5", "12345678-5" o "123456785". */
export function isValidRut(input: string): boolean {
  const c = cleanRut(input);
  if (c.length < 2 || c.length > 9) return false;
  const body = c.slice(0, -1);
  const dv = c.slice(-1);
  if (!/^\d+$/.test(body) || Number(body) < 1_000_000) return false;
  return computeDv(body) === dv;
}

/** "12345678-5" (forma canónica para cifrar y hashear). Lanza si no es válido. */
export function normalizeRut(input: string): string {
  if (!isValidRut(input)) throw new Error("RUT inválido");
  const c = cleanRut(input);
  return `${c.slice(0, -1)}-${c.slice(-1)}`;
}

/** "12.345.678-5" para mostrar en pantalla y documentos. */
export function formatRut(input: string): string {
  const [body, dv] = normalizeRut(input).split("-") as [string, string];
  return `${body.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}-${dv}`;
}
