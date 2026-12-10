# Puesta en marcha

Guía para levantar un entorno de **pruebas** (datos ficticios) y, después, el de **producción**. Sirve para cualquier proveedor que ejecute Node.js 22 o superior y PostgreSQL 16 o superior con las extensiones `btree_gist` y `citext`.

## 0. Entorno de pruebas en Vercel + Supabase (São Paulo)

Es la vía elegida para pruebas. La compilación en Vercel (`vercel.json` → `node scripts/vercel-build.mjs`) hace sola lo que las secciones 2 a 5 describen a mano: migra, crea los tres usuarios de la base con claves derivadas, carga los datos de demostración si la base está vacía y programa los procesos con `pg_cron`. Nadie copia claves de base de datos ni de cifrado.

**Ya hecho:** proyecto Supabase `koinonos-pruebas` en `sa-east-1` (plan gratuito).

**Pasos en el panel (una vez):**

1. Subir el código a un repositorio privado de GitHub.
2. En Vercel: *Add New → Project*, importar el repositorio. La región de funciones queda en `gru1` (São Paulo) por `vercel.json`.
3. En Vercel: *Integrations → Supabase*, conectar el proyecto `koinonos-pruebas`. La integración agrega `POSTGRES_URL` y `POSTGRES_URL_NON_POOLING`.
4. En Vercel: *Settings → Environment Variables* (entorno Production), agregar:

   | Variable | Valor |
   |---|---|
   | `APP_ENV` | `staging` |
   | `KOINONOS_STAGING_SECRET` | Texto aleatorio de 32 caracteres o más. Generarlo con `openssl rand -base64 36` y no compartirlo. |
   | `SEED_DEMO_PASSWORD` | Clave para los usuarios de demostración (opcional; sin ella no se cargan datos). |

5. *Deployments → Redeploy*. Al terminar, `https://<proyecto>.vercel.app/api/salud` debe responder `{"status":"ok"}`.

**De dónde sale cada variable.** `src/lib/staging-env.ts` deriva, solo con `APP_ENV=staging`, `JOBS_SECRET`, `HASH_PEPPER_BASE64`, `JWT_SIGNING_KEY_BASE64`, `DATA_KEYS_JSON`, `PAYMENTS_FAKE=1`, `APP_URL`, `WEBAUTHN_RP_ID` y las tres URL de la base (`DATABASE_URL`, `JOBS_DATABASE_URL`, `SURVEY_DATABASE_URL`, todas por el pooler). Una variable definida a mano en Vercel siempre gana sobre la derivada.

**Si la migración no conecta.** La conexión directa de Supabase (`db.<ref>.supabase.co`) solo tiene IPv6. Si el log de compilación muestra un error de red, copiar en Supabase *Connect → Session pooler* la URL (puerto 5432) y guardarla en Vercel como `MIGRATION_DATABASE_URL`; esa variable tiene prioridad sobre `POSTGRES_URL_NON_POOLING`.

**Procesos programados.** El build crea las extensiones `pg_cron` y `pg_net` y registra 17 tareas `koinonos-*` que llaman a `/api/jobs/*` con el token derivado. Las horas están en UTC, que en verano coincide con UTC−3 de Chile. Para revisarlas: `select jobname, schedule from cron.job;` en el editor SQL de Supabase. Si el build avisa que las extensiones no están disponibles, activarlas en *Database → Extensions* y volver a desplegar.

**Lo que no cubre.** Esta derivación es solo para pruebas. En producción cada secreto se genera y guarda por separado (secciones 2 a 5) y `KOINONOS_STAGING_SECRET` no debe existir.

## 1. Lo que necesita cada entorno

| Pieza | Pruebas | Producción |
|---|---|---|
| Aplicación Next.js | Cualquier servicio con Node.js 22+ | Igual, con HTTPS y dominio propio |
| PostgreSQL 16+ | Base nueva | Base nueva, con respaldo diario y punto de restauración |
| Llaves de cifrado | `DATA_KEYS_JSON` o `LOCAL_DATA_KEY_BASE64` | `KMS_PROVIDER` aws, gcp o azure |
| `APP_ENV` | `staging` | `production` |
| Pagos, DTE, WhatsApp, correo, firma | Simuladores (`PAYMENTS_FAKE=1`) o credenciales de integración | Credenciales reales |
| Procesos programados | Recomendado | Obligatorio |

`APP_ENV` decide si se permiten simuladores. `next build` fija `NODE_ENV=production` en todos los despliegues, así que sin `APP_ENV=staging` la aplicación rechaza los simuladores. Esto es intencional: un despliegue mal configurado nunca simula un pago.

## 2. Base de datos

1. Crear la base y un usuario **dueño** del esquema (solo para migrar). Ese usuario debe poder crear roles.
2. Migrar con el dueño:
   ```bash
   MIGRATION_DATABASE_URL=postgresql://dueño:...@host/koinonos?sslmode=require npm run db:migrate
   ```
3. Crear los usuarios de la aplicación, de los procesos y del QR (una vez):
   ```bash
   psql "$MIGRATION_DATABASE_URL" -v web_pw="$(openssl rand -base64 24)" -v cron_pw="$(openssl rand -base64 24)" \
        -v qr_pw="$(openssl rand -base64 24)" -f scripts/bootstrap-db-users.sql
   ```
   Al final el script muestra que ninguno puede saltarse RLS ni es dueño de tablas. Guardar las tres claves en el gestor de secretos del proveedor, no en el repositorio.
4. Solo en pruebas, datos ficticios: `SEED_DATABASE_URL=$MIGRATION_DATABASE_URL SEED_DEMO_PASSWORD='...' npm run db:seed:demo`.

## 3. Variables de entorno

Partir de `.env.example`. Antes de cada despliegue:

```bash
npm run env:check            # pruebas
npm run env:check produccion # producción
```

El script imprime solo nombres de variables, nunca valores, y falla si falta algo obligatorio para ese entorno.

## 4. Aplicación

```bash
npm ci
npm run db:generate
npm run build
npm start   # o el comando del proveedor
```

Chequeo de salud: `GET /api/salud` responde 200 con la base alcanzable y las migraciones al día; 503 si no.

## 5. Procesos programados

Todos son `POST /api/jobs/<nombre>` con `Authorization: Bearer $JOBS_SECRET`. Las horas son de Chile (`America/Santiago`).

| Proceso | Programación (cron, hora de Chile) |
|---|---|
| `outbox` | `* * * * *` |
| `dte-dispatch` | `*/5 * * * *` |
| `reminders`, `crisis-sla`, `settlement-cycle` | `*/15 * * * *` |
| `rom`, `late-cancel`, `release-held`, `craft-settle`, `pat-charge`, `protocols-overdue` | `0 * * * *` |
| `sep-folders` | `0 6 1 * *` |
| `referrals-expire` | `30 6 * * *` |
| `f29-draft` | `0 7 * * *` |
| `caf-alert` | `0 8 * * *` |
| `rx-expiry` | `0 9 * * *` |
| `inactivity` | `0 10 * * *` |

## 6. Retornos y webhooks que hay que registrar en cada proveedor

| Proveedor | URL |
|---|---|
| Webpay Plus (retorno) | `{APP_URL}/api/pagos/webpay/retorno` |
| Oneclick (fin de inscripción) | `{APP_URL}/api/pagos/oneclick/inscripcion` |
| Bci Pagos (retorno) | `{APP_URL}/api/pagos/bci/retorno` |
| Khipu (notificación) | `{APP_URL}/api/webhooks/khipu` |
| WhatsApp Cloud | `{APP_URL}/api/webhooks/whatsapp` |
| Firma electrónica avanzada (FEA) | `{APP_URL}/api/webhooks/fea` |

## 7. Lista de verificación antes de abrir el entorno

- [ ] `npm run env:check` sin faltantes.
- [ ] `GET /api/salud` responde 200.
- [ ] El script de usuarios muestra `rolbypassrls = f` y 0 tablas propias.
- [ ] Ingreso con un usuario de cada rol (paciente, profesional, finanzas, auditoría) y segundo factor en los roles internos.
- [ ] Un pago de prueba en cada pasarela habilitada (o simulado en pruebas) y su boleta en `/admin/tributario`.
- [ ] `/admin/auditoria` muestra la cadena íntegra y descarga un paquete.
- [ ] En producción: respaldo restaurado al menos una vez, compuerta FHIR oficial aprobada (README) y revisión legal de consentimientos.

## 8. Datos clínicos reales

Antes de cargar datos de pacientes reales hay que confirmar con asesoría legal dónde quedan alojados (Ley 21.719 y Ley 20.584), firmar el acuerdo de tratamiento de datos con el proveedor de la base y activar el KMS administrado. El entorno de pruebas no debe recibir datos reales.

## 9. Producción paso a paso (piloto)

Plan completo y tareas de cada persona: documento "Paso a producción de la plataforma Koinonos". Resumen técnico para el ingeniero:

1. **Proyecto separado.** Nuevo proyecto Vercel (`koinonos-produccion`, región `gru1`, plan Pro) conectado al mismo repositorio, y proyecto Supabase Pro `koinonos-produccion` en São Paulo creado en Supabase (no con la integración de Vercel). Nunca reutilizar la base de pruebas.
2. **Secretos.** En el computador del ingeniero: `npm run prod:secretos`. Copiar cada valor a Vercel (entorno Production, marcados *Sensitive*). Guardar `DATA_KEYS_JSON` también en un gestor de contraseñas: sin esa llave la ficha cifrada no se puede leer. No se generan archivos.
3. **Base.** Con la URL del dueño (`MIGRATION_DATABASE_URL`, conexión directa, `sslmode=require`):
   ```bash
   MIGRATION_DATABASE_URL=... npm run db:migrate
   psql "$MIGRATION_DATABASE_URL" -v web_pw=... -v cron_pw=... -v qr_pw=... -f scripts/bootstrap-db-users.sql
   MIGRATION_DATABASE_URL=... npm run prod:primer-admin -- correo@dominio.cl "Nombre Apellido"
   MIGRATION_DATABASE_URL=... npm run prod:verificar
   ```
   No correr ningún `seed`. `prod:verificar` falla si hay migraciones pendientes, usuarios que se saltan RLS, cuentas @demo o ninguna cuenta SUPER_ADMIN.
4. **Variables.** `APP_ENV=production`, `KMS_PROVIDER=variables`, las URL de los tres usuarios (`DATABASE_URL`, `JOBS_DATABASE_URL`, `SURVEY_DATABASE_URL`, con el pooler de Supabase y `sslmode=require`), `APP_URL` con el dominio propio, Google (`GOOGLE_CLIENT_ID/SECRET`, con la URI de retorno del dominio propio), una pasarela completa, DTE, LiveKit y soporte. Sin `KOINONOS_STAGING_SECRET`, `SEED_DEMO_PASSWORD`, `GOOGLE_STAGING_ADMIN_EMAILS` ni `PAYMENTS_FAKE=1`: la compilación se detiene si los encuentra (`scripts/vercel-build.mjs` corre `check-env produccion`).
5. **Procesos programados.** Vercel Pro permite tareas frecuentes: registrar los de la §5 (más `agent-daily` a las 08:00) con `Authorization: Bearer $JOBS_SECRET`, o con pg_cron + pg_net en Supabase como en pruebas.
6. **Cada migración futura:** respaldo manual en Supabase (*Database → Backups*), `npm run db:migrate` con la URL del dueño, `npm run prod:verificar`, y recién entonces publicar el código que la usa.
7. **Equipo.** La cuenta SUPER_ADMIN entra por "Equipo" con Google, configura Google Authenticator y registra al resto en `/admin/equipo` (ADMIN registra roles clínicos, dirección médica y finanzas; solo SUPER_ADMIN otorga administración y auditoría).
8. **Reversa.** Vercel → *Deployments* → publicación anterior → *Promote to Production*. Para la base, restaurar el respaldo del paso 6.

## Ingreso con Google (pruebas)

1. Google Cloud → APIs y servicios → Pantalla de consentimiento de OAuth (público externo, modo prueba con usuarios de prueba).
2. Clientes → Aplicación web → URI de redireccionamiento autorizado: `https://koinonos-plataforma.vercel.app/api/auth/google/callback`.
3. Vercel: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (secreto) y, solo en pruebas, `GOOGLE_STAGING_ADMIN_EMAILS` (el build crea esas cuentas como ADMIN).
4. Volver a publicar. El rol ADMIN pide segundo factor (app autenticadora) la primera vez.
