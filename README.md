# KOINONOS — Propósito Compartido

Plataforma web progresiva (PWA) de salud mental, Medicina del Estilo de Vida (MEV), convivencia escolar (MTSS) y desarrollo organizacional (DO) para Chile.

**Estado:** Fases 1, 2 y 3 de 5 completas (arquitectura y base de datos; seguridad y Portal Paciente; ficha clínica, agenda, sala de video y billetera). Ver [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) para las decisiones de diseño y [docs/FASES.md](docs/FASES.md) para el plan.

## Stack

| Capa | Tecnología |
|---|---|
| Frontend y BFF | Next.js 16 (App Router), React 19, TypeScript estricto |
| Estilos | Tailwind CSS 4 (tokens en `src/app/globals.css`) y Shadcn/UI |
| Video | LiveKit (WebRTC con cifrado de extremo a extremo, sin grabación) |
| Base de datos | PostgreSQL 16+, Prisma 7 con adaptador `pg` |
| Validación | Zod 4 |
| Pruebas | Vitest 4 (unitarias y contra PostgreSQL real) |

## Puesta en marcha local

Requisitos: Node.js 22.12 o superior y PostgreSQL 16.

```bash
npm install
cp .env.example .env            # completar DATABASE_URL y MIGRATION_DATABASE_URL

# 1. Crear la base y el usuario dueño (una vez)
createdb koinonos
psql -d koinonos -c "CREATE ROLE koinonos_owner LOGIN PASSWORD 'CAMBIAR'; ALTER DATABASE koinonos OWNER TO koinonos_owner;"

# 2. Aplicar migraciones (crea esquemas, RLS, triggers y roles de grupo)
npm run db:migrate
npm run db:generate

# 3. Crear los usuarios de conexión de la aplicación
psql -d koinonos -c "CREATE ROLE koinonos_web  LOGIN PASSWORD 'CAMBIAR' IN ROLE koinonos_app;"
psql -d koinonos -c "CREATE ROLE koinonos_cron LOGIN PASSWORD 'CAMBIAR' IN ROLE koinonos_jobs;"
psql -d koinonos -c "CREATE ROLE koinonos_qr   LOGIN PASSWORD 'CAMBIAR' IN ROLE koinonos_survey;"

npm run dev                     # http://localhost:3000 y /design
```

La migración `20261207000100_security` crea roles de grupo, por lo que el usuario que la ejecuta necesita el atributo `CREATEROLE` (en servicios administrados como RDS o Supabase, el usuario administrador lo tiene).

La puesta en marcha (base, usuarios, variables, procesos y verificación) está en [docs/DESPLIEGUE.md](docs/DESPLIEGUE.md).

## Procesos programados

Se disparan con `POST /api/jobs/<nombre>` y `Authorization: Bearer $JOBS_SECRET` (al menos 32 caracteres), desde Vercel Schedules o el cron del servidor:

| Proceso | Frecuencia | Qué hace |
|---|---|---|
| `reminders` | cada 15 min | Deja en la bandeja los recordatorios de 48 h y 2 h |
| `rom` | cada hora | Aviso del cuestionario de seguimiento 24 h antes |
| `inactivity` | diario, 10:00 Chile | Aviso de créditos pagados sin usar (12 días) |
| `rx-expiry` | diario, 09:00 Chile | Aviso del día 25 de recetas retenidas y cheque |
| `outbox` | cada minuto | Envía la bandeja: WhatsApp, reintentos a +5 y +15 min, correo de respaldo e incidencias |
| `late-cancel` | cada hora | Liquida las cancelaciones tardías |
| `release-held` | cada hora | Libera honorarios retenidos cuando la cuota se recupera |
| `crisis-sla` | cada 15 min | Marca las activaciones de crisis que superaron 24 horas hábiles sin respuesta (incidencia `CRISIS_SLA_BREACH`) |
| `settlement-cycle` | cada 15 min | Liquidación mensual: vista previa del mes, cierre 23:59 del último día, aviso del día 2 a las 09:00 (correo y billetera), Lote 1 (día 5) y Lote 2 (día 10), o el siguiente día hábil bancario |
| `craft-settle` | cada hora | Liquida al facilitador cada cuota CRAFT recaudada y emite la boleta exenta de la cuota |
| `pat-charge` | cada hora | Cobra con Oneclick las cuotas vencidas y los reintentos (día 1, 3 y 7 después del vencimiento, 10:00 Chile); agotados, abre la incidencia `PAT_RETRIES_EXHAUSTED` |
| `dte-dispatch` | cada 5 min | Asigna folio CAF, timbra (TED), arma el XML y lo envía al proveedor DTE; si el proveedor o el SII no responden, deja el documento en contingencia y reintenta con espera creciente |
| `caf-alert` | diario, 08:00 Chile | Incidencia `CAF_LOW_STOCK` cuando a un emisor y tipo le queda menos del 15 % de folios |
| `f29-draft` | diario, 07:00 Chile | Borrador F29 del mes anterior por emisor (IVA con crédito proporcional, retenciones y PPM) |

Los textos de WhatsApp que deben aprobarse en Meta están en [docs/plantillas-whatsapp.md](docs/plantillas-whatsapp.md).

## Pruebas

```bash
npm test                                         # unitarias + base de datos
TEST_DATABASE_ADMIN_URL=postgresql://postgres@localhost:5432/postgres npm test
```

Las pruebas de base de datos crean una base desechable, aplican las migraciones reales y se conectan con los mismos roles que producción. Si `TEST_DATABASE_ADMIN_URL` no está definida, se omiten. Resultado tras la Fase 5 (8 de diciembre de 2026): **485 de 485 pruebas aprobadas** (276 unitarias y 209 de base de datos; la muestra FHIR se omite si no se pide el validador) en PostgreSQL 16. `npx tsc --noEmit`, `npm run lint` y `next build` terminan sin errores.

### Datos de demostración

```bash
SEED_DATABASE_URL=postgresql://dueño@localhost:5432/koinonos_demo SEED_DEMO_PASSWORD='una-clave-larga' npm run db:seed:demo
```

Crea usuarios `@demo.koinonos.cl` (administración, finanzas, auditoría, 3 profesionales y 6 pacientes), agenda del mes, sesiones, notas NPS, planes pagados por Oneclick, Webpay, Bci Pagos y Khipu, una cuota en reintento y boletas en cola. Se niega a correr en producción o en una base con usuarios reales. No crea CAF: se suben desde `/admin/tributario`.

### Validación FHIR (obligatoria antes de producción o de enviar a CENS)

```bash
npm run fhir:validate            # HL7 FHIR Validator CLI contra hl7.fhir.cl.clcore 1.9.4
```

El script descarga el validador si falta, genera un Bundle de muestra con el exportador real y falla si el validador informa errores. El informe queda en `.fhir-validator/report.txt`. Necesita Java 17 o superior y acceso a `packages.fhir.org` y al servidor de terminología (`FHIR_TX`, por defecto el de HL7).

Lo que verifican:

- RLS: el clínico tratante ve la ficha; un clínico sin relación de cuidado, ADMIN y un rol suplantado no ven nada.
- DS 41: una evolución firmada no se edita ni se borra (ni siquiera el dueño de la base); solo admite adendas.
- Conservación: cada ingreso clínico fija 15 años de custodia y bloquea el borrado del paciente.
- Consentimiento: ninguna sesión inicia sin consentimiento firmado con OTP e IP; NNA exige representante y asentimiento.
- Receta: solo profesional con RNPI validado.
- Auditoría: la bitácora rechaza UPDATE, DELETE y TRUNCATE; la cadena SHA-256 detecta la fila manipulada.
- Ring-fencing: 16 solicitudes simultáneas para 12 cupos dan exactamente 12; la válvula se abre en 34 y el total nunca pasa de 40.
- IDOK-42: n < 5 nunca se reporta, las unidades pequeñas se fusionan, los ítems (R) se invierten y el rol del QR no puede leer respuestas.
- PAE: consumo sin identidad y glosa "Bolsa Institucional Anónima N° X".
- Autoregistro: solo PATIENT o GUARDIAN; la aplicación no puede leer refresh tokens, códigos OTP ni contadores de rate limit.
- Refresh rotativo: presentar un token ya rotado revoca toda la familia de sesiones.
- OTP: un solo uso, vencimiento y bloqueo tras los intentos fallidos, aun con el código correcto.
- Triaje anónimo: un bloqueo vital sin incidente de seguridad no se confirma; el visitante solo accede a su resultado con su token y el reclamo a la ficha ocurre una vez.
- Registro de fichas: un adulto crea una sola ficha propia; el menor lo registra su representante con relación válida.
- ROM: `rom_submit` puntúa en la base, cierra la medición y genera las alertas (ítem 9 y deterioro en sesión 5); el paciente no puede editar la medición directamente.
- ARCOP: la supresión no se cumple mientras rige la custodia de 15 años.
- Agenda: el paciente reserva solo para sí, dentro de un bloque público y con créditos de su plan; dos citas no se cruzan; cancelar con menos de 24 h cuenta como inasistencia; la inasistencia se marca tras 15 minutos y solo por el profesional de la cita.
- Atención: solo el profesional de la cita la inicia, desde 15 minutos antes, y nunca sin consentimiento.
- Billetera: la liquidación usa el nivel de mérito y el régimen tributario del profesional (no los elige quien llama), es idempotente y el profesional no puede editar su perfil financiero. Una boleta exenta por sesión realizada.
- SMA: 8 cupos como máximo, solo adultos con crédito grupal; el cierre exige asistencia y evolución firmada de cada asistente; los ausentes quedan como inasistencia.
- Procesos programados: recordatorios, ROM y alertas de inactividad se reclaman una sola vez y solo con el rol de procesos.
- Profesionales: nadie se habilita a sí mismo para recetar ni fija su RNPI; el directorio no expone datos de contacto.
- Telemetría de video, alertas ROM (solo avanzan de estado) y ARCOP (solo el director médico responde).
- Reglas aprobadas: la línea de honorarios queda retenida si el plan no ha cobrado lo suficiente y se libera en orden cuando se paga la cuota; un contracargo deja de contar como cobrado; el pool de phantom equity no pasa del 5 %, la fecha del anexo no cambia y el *bad leaver* exige causal y es definitivo; retenida y cheque solo valen 30 días y quedan pendientes hasta la FEA, que se registra una sola vez; la vigencia se cuenta con la fecha de Chile; la bandeja de avisos no repite una clave ni reenvía un mensaje con `wamid`; el paciente solo marca sus avisos como leídos; las encuestas se responden una vez por sesión realizada y el profesional ve solo su resumen.

## Estructura

```
prisma/
  schema.prisma                 Modelo de datos (6 esquemas, 57 tablas)
  migrations/
    20261207000000_init/        Tablas, enums, índices (generado por Prisma)
    20261207000100_security/    RLS, WORM, triggers, ring-fencing, k-anonimato (SQL a mano)
    20261207000200_auth/        Rate limit, refresh rotativo, OTP, triaje anónimo, ARCOP, ROM
    20261207000300_patient_onboarding/  Registro de fichas, textos de consentimiento, rom_submit
    20261207000400_clinical_portal/     Agenda, SMA, liquidaciones, boletas por sesión, procesos programados, directorio
    20261207000500_approved_rules/      Reglas 1 a 7: devengo por cuota, phantom equity, recetas y FEA, bandeja de avisos, incidencias, encuestas
src/
  config/
    koinonos.config.ts          Tarifas, repartos, cupos, plazos: única fuente de cifras
    feature-flags.ts            Flags por defecto + sobrescritura desde la BD
  proxy.ts                      CSP con nonce, CSRF y protección de portales por rol
  lib/security/                 JWT, RBAC, CSRF, rate limit, AES-256-GCM, TOTP, OTP, RUT, archivos
  lib/db/
    prisma.ts                   Cliente Prisma (usuario sin privilegios)
    rls.ts                      withRlsContext(): fija app.user_id / app.role por transacción
  modules/<módulo>/             domain · application · infrastructure · ui
  shared/ui/                    Componentes de marca
  app/                          Rutas Next.js: /portal (paciente), /clinico (profesional), /sala (video), /api
tests/
  unit/                         Configuración, seguridad, triaje, Portal Paciente, ficha, FHIR, agenda, billetera, video
  db/                           Reglas de seguridad contra PostgreSQL real
```

## Reglas para editar

1. **Cifras de negocio:** se cambian en `src/config/koinonos.config.ts` o en la tabla `platform.system_parameters`. Nunca en el código de un módulo.
2. **Encender o apagar módulos:** `featureFlagDefaults` en el config o la tabla `platform.system_feature_flags`.
3. **Acceso a datos protegidos:** siempre dentro de `withRlsContext`. El usuario de `DATABASE_URL` no puede saltarse RLS aunque el código lo intente.
4. **Cambios de esquema:** editar `schema.prisma` y crear una migración nueva con `npm run db:migrate:dev`. Las reglas de seguridad nuevas van en SQL dentro de la misma migración.
5. **Logotipo:** `public/brand/koinonos-logo.jpeg` (completo, para documentos), `koinonos-symbol.png` (símbolo, para la barra) e íconos PWA, todos recortados del archivo oficial `koinonos-logo-original.jpeg`.
