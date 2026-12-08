-- =============================================================================
-- Usuarios LOGIN de un entorno nuevo (pruebas o producción).
-- Correr UNA vez, DESPUÉS de `npm run db:migrate` (las migraciones crean los
-- roles de grupo koinonos_app, koinonos_jobs y koinonos_survey), con un
-- usuario que pueda crear roles:
--
--   psql "$ADMIN_URL" -v web_pw="..." -v cron_pw="..." -v qr_pw="..." -f scripts/bootstrap-db-users.sql
--
-- Claves: al menos 24 caracteres aleatorios (openssl rand -base64 24).
-- Ninguno de estos usuarios es dueño de tablas ni tiene BYPASSRLS.
-- =============================================================================
\set ON_ERROR_STOP on
SELECT length(:'web_pw') >= 24 AND length(:'cron_pw') >= 24 AND length(:'qr_pw') >= 24 AS claves_ok \gset
\if :claves_ok
\else
  \echo 'Las tres claves deben tener al menos 24 caracteres.'
  \quit
\endif

SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'koinonos_web') AS crear_web,
       NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'koinonos_cron') AS crear_cron,
       NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'koinonos_qr') AS crear_qr \gset

\if :crear_web
  CREATE ROLE koinonos_web LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'web_pw' IN ROLE koinonos_app;
\else
  ALTER ROLE koinonos_web PASSWORD :'web_pw';
\endif
\if :crear_cron
  CREATE ROLE koinonos_cron LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'cron_pw' IN ROLE koinonos_jobs;
\else
  ALTER ROLE koinonos_cron PASSWORD :'cron_pw';
\endif
\if :crear_qr
  CREATE ROLE koinonos_qr LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'qr_pw' IN ROLE koinonos_survey;
\else
  ALTER ROLE koinonos_qr PASSWORD :'qr_pw';
\endif

-- Verificación: ninguno puede saltarse RLS ni es dueño de una tabla.
SELECT r.rolname, r.rolbypassrls, r.rolsuper,
       (SELECT count(*) FROM pg_class c WHERE c.relowner = r.oid) AS tablas_propias
  FROM pg_roles r WHERE r.rolname IN ('koinonos_web','koinonos_cron','koinonos_qr') ORDER BY 1;
