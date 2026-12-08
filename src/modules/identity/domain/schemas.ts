/**
 * Esquemas de entrada del módulo de identidad.
 */
import { z } from "zod";
import { isValidRut, normalizeRut } from "@/lib/security/rut";
import { passwordPolicyError } from "@/lib/security/password";

export const Email = z.email({ error: "Correo no válido" }).max(254).transform((v) => v.trim().toLowerCase());

export const Password = z.string().superRefine((v, ctx) => {
  const err = passwordPolicyError(v);
  if (err) ctx.addIssue({ code: "custom", message: err });
});

export const Rut = z
  .string()
  .refine(isValidRut, { message: "RUT no válido" })
  .transform((v) => normalizeRut(v));

/** Teléfono chileno en formato E.164 (+569XXXXXXXX), usado para OTP por WhatsApp. */
export const PhoneCl = z
  .string()
  .transform((v) => v.replace(/[\s()-]/g, ""))
  .transform((v) => (v.startsWith("+") ? v : v.startsWith("56") ? `+${v}` : `+56${v}`))
  .refine((v) => /^\+569\d{8}$/.test(v), { message: "Use un celular chileno: +56 9 XXXX XXXX" });

export const LoginInput = z.object({
  email: Email,
  password: z.string().min(1).max(256),
});
export type LoginInput = z.infer<typeof LoginInput>;

export const RegisterInput = z.object({
  email: Email,
  password: Password,
  displayName: z.string().trim().min(2).max(120),
  phone: PhoneCl,
  rut: Rut,
  role: z.enum(["PATIENT", "GUARDIAN"]),
  acceptPrivacy: z.literal(true, { error: "Debe aceptar la política de privacidad" }),
});
export type RegisterInput = z.infer<typeof RegisterInput>;

/** Registro con Google: el correo viene verificado de Google y no hay contraseña. */
export const GoogleRegisterInput = RegisterInput.omit({ email: true, password: true });
export type GoogleRegisterInput = z.infer<typeof GoogleRegisterInput>;

export const TotpCode = z.string().regex(/^\d{6}$/, "El código tiene 6 dígitos");
