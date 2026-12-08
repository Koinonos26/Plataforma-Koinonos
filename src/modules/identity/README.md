# Identidad y sesiones

**Se implementa en:** Fase 2.

Registro de pacientes y apoderados, ingreso con contraseña, segundo factor
(TOTP y passkeys), ClaveÚnica (tras el flag `integrations.claveunica`),
sesiones con JWT de acceso de 10 minutos y refresh token rotativo.

## Reglas

- Las credenciales solo se tocan mediante funciones `SECURITY DEFINER` de la
  migración `20261207000200_auth`; `koinonos_app` no lee `refresh_tokens` ni
  `otp_challenges`.
- Todo rol distinto de PATIENT y GUARDIAN exige segundo factor. Si el usuario
  aún no tiene uno, el ingreso lo lleva a enrolar TOTP antes de entregar sesión.
- Un refresh token reutilizado revoca la familia completa (posible robo).
- Mensajes de error genéricos: el login no revela si el correo existe.

## Capas

- `domain/`: esquemas de entrada (Zod) y tipos de resultado.
- `application/`: `AuthService` (registro, ingreso, MFA, renovación, salida).
- `infrastructure/`: passkeys (WebAuthn), ClaveÚnica (OIDC), cookies de Next.
- `ui/`: formularios de ingreso, registro y segundo factor.
