# Plan de fases

| Fase | Contenido | Estado |
|---|---|---|
| 1 | Arquitectura, carpetas, `koinonos.config.ts`, esquema Prisma, migraciones con RLS, WORM, ring-fencing y k-anonimato, sistema de diseño, `.env.example`, pruebas de base de datos | **Completa** |
| 2 | Seguridad de aplicación (CSP con nonce, CSRF, rate limit, JWT + refresh rotativo, MFA TOTP/Passkey, servicio AES-256-GCM con KMS, validador RUT módulo 11), motor de triaje de 12 ítems con pruebas, consentimiento OTP, Portal Paciente (Dos Caminos, D0, Mi Camino, Bitácora MEV, ARCOP), Shadcn/UI | **Completa** |
| 3 | Ficha clínica (UI y servicios), exportador HL7 FHIR R4, sala WebRTC con prueba pre-sala y fallback a audio, agenda y no-show, sala SMA, alertas ROM, billetera del especialista | **Completa** |
| 4 | Portal colegios MTSS y protocolos, IDOK-42 con QR, PAE pastoral, módulos Ola 1 | **Completa** (pendiente: Hijos de Pastores #1) |
| 5 | Webpay Plus, Oneclick (PAT con reintentos), Khipu y Bci Pagos; nómina BCI en Excel; DTE SII multiemisor (41, 33, 34, 61) con timbre, contingencia y F29; panel ejecutivo con flujo de caja; centro de auditoría con los 4 paquetes; datos de demostración y suite completa | **Completa** (pendiente: credenciales de pasarelas, CAF y proveedor DTE) |

Entre las fases 3 y 4 se aplicaron las 7 reglas de negocio aprobadas el 7 de diciembre de 2026 (ver ARQUITECTURA, sección 8.3). Después de la Fase 4 se aplicaron las 6 definiciones cerradas y el ciclo de liquidación mensual (ARQUITECTURA, sección 10).

La Fase 5 se cerró el 8 de diciembre de 2026 tras el contrato con el Banco BCI (ARQUITECTURA, sección 11).
