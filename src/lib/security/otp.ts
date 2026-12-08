/**
 * Códigos OTP de un solo uso (consentimiento informado, verificación de teléfono).
 * El código nunca se guarda: solo su HMAC ligado al propósito y al sujeto.
 */
import { randomInt } from "node:crypto";
import { lookupHash, safeEqual } from "./crypto";

export function generateNumericOtp(digits = 6): string {
  return randomInt(0, 10 ** digits).toString().padStart(digits, "0");
}

export function otpHash(code: string, purpose: string, subjectId: string): string {
  return lookupHash(`${subjectId}:${code}`, `otp:${purpose}`);
}

export function otpMatches(code: string, purpose: string, subjectId: string, storedHash: string): boolean {
  return safeEqual(otpHash(code, purpose, subjectId), storedHash);
}
