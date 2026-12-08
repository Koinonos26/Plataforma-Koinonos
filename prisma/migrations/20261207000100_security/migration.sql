-- =============================================================================
-- KOINONOS — Migración de seguridad (Fase 1)
-- =============================================================================
-- Contenido:
--   1. Roles de base de datos y privilegios mínimos.
--   2. Contexto de sesión (app.user_id / app.role) verificado contra user_roles.
--   3. Row Level Security en clinical_core, education, billing, platform y audit_core.
--   4. audit_core: append-only (WORM) + cadena SHA-256 serializada.
--   5. Ficha clínica: inmutabilidad de evoluciones firmadas, adendas, plazo
--      de conservación de 15 años, consentimiento obligatorio y receta solo
--      con RNPI validado.
--   6. Ring-fencing Psiquiatría IJ con SELECT ... FOR UPDATE.
--   7. org_anonymous: inversión de ítems (R), reporte con k-anonimato (n >= 5)
--      y consumo de bolsas PAE.
--
-- Supuestos:
--   * Esta migración la ejecuta el rol dueño del esquema (MIGRATION_DATABASE_URL).
--     El dueño NO queda sujeto a RLS (no se usa FORCE): las funciones
--     SECURITY DEFINER dependen de eso. La aplicación nunca debe conectarse
--     con el rol dueño.
--   * La aplicación se conecta con un usuario LOGIN miembro de koinonos_app.
--     Los procesos programados (ROM, recordatorios, ARCOP) con un usuario
--     miembro de koinonos_jobs.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Roles
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'koinonos_app') THEN
    CREATE ROLE koinonos_app NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'koinonos_jobs') THEN
    CREATE ROLE koinonos_jobs NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'koinonos_survey') THEN
    -- Rol exclusivo del endpoint público IDOK-42 (QR sin login).
    CREATE ROLE koinonos_survey NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

GRANT koinonos_app TO koinonos_jobs;

REVOKE ALL ON SCHEMA platform, clinical_core, education, org_anonymous, billing, audit_core FROM PUBLIC;
GRANT USAGE ON SCHEMA platform, clinical_core, education, billing, audit_core TO koinonos_app;
GRANT USAGE ON SCHEMA org_anonymous TO koinonos_app, koinonos_survey;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA platform, clinical_core, education, billing TO koinonos_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA platform, clinical_core, education, billing TO koinonos_app;

-- -----------------------------------------------------------------------------
-- 2. Contexto de sesión
-- -----------------------------------------------------------------------------
-- La aplicación ejecuta, dentro de cada transacción:
--   SELECT set_config('app.user_id', '<uuid>', true),
--          set_config('app.role', '<UserRole>', true),
--          set_config('app.org_id', '<uuid|vacío>', true);
-- ctx_role() solo devuelve el rol si el usuario efectivamente lo tiene
-- asignado y vigente. 'SYSTEM' solo es válido para miembros de koinonos_jobs.

CREATE OR REPLACE FUNCTION platform.ctx_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION platform.ctx_org_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.org_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION platform.ctx_role() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
DECLARE
  v_role text := NULLIF(current_setting('app.role', true), '');
  v_user uuid := platform.ctx_user_id();
BEGIN
  IF v_role IS NULL THEN
    RETURN NULL;
  END IF;
  IF v_role = 'SYSTEM' THEN
    IF pg_has_role(session_user, 'koinonos_jobs', 'MEMBER') THEN
      RETURN 'SYSTEM';
    END IF;
    RETURN NULL;
  END IF;
  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM platform.user_roles ur
    WHERE ur.user_id = v_user
      AND ur.role::text = v_role
      AND ur.revoked_at IS NULL
  ) THEN
    RETURN v_role;
  END IF;
  RETURN NULL;
END $$;

-- Nunca devuelve NULL: sin rol válido es false. Un NULL aquí haría que
-- "IF NOT platform.ctx_is(...)" no se cumpla y se salte el control de acceso.
CREATE OR REPLACE FUNCTION platform.ctx_is(VARIADIC roles text[]) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(platform.ctx_role() = ANY(roles), false)
$$;

CREATE OR REPLACE FUNCTION clinical_core.ctx_practitioner_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
  SELECT p.id FROM clinical_core.practitioners p
  WHERE p.user_id = platform.ctx_user_id() AND p.is_active
$$;

-- Roles clínicos con acceso a la ficha (siempre sujeto a relación de cuidado).
CREATE OR REPLACE FUNCTION platform.ctx_is_clinician() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT platform.ctx_is('PSYCHOLOGIST','PSYCHIATRIST','PSYCHIATRIST_IJ','MEV_PHYSICIAN')
$$;

/**
 * ¿Puede el contexto actual leer el contenido clínico de este paciente?
 *  - Clínico con relación de cuidado activa.
 *  - Director médico (supervisión, alertas tempranas).
 *  - Procesos SYSTEM (ROM, exportación ARCOP).
 * ADMIN, FINANCE, SCHOOL_COORD, ORG_CLIENT_ADMIN y AUDITOR: nunca.
 */
CREATE OR REPLACE FUNCTION clinical_core.can_read_clinical(p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT CASE
    WHEN platform.ctx_is('SYSTEM','MEDICAL_DIRECTOR') THEN true
    WHEN platform.ctx_is_clinician() THEN EXISTS (
      SELECT 1 FROM clinical_core.care_team_members ct
      WHERE ct.patient_id = p_patient
        AND ct.practitioner_id = clinical_core.ctx_practitioner_id()
        AND ct.ended_at IS NULL)
    ELSE false
  END
$$;

/** Acceso a datos administrativos propios (paciente o su representante legal). */
CREATE OR REPLACE FUNCTION clinical_core.is_own_patient(p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT CASE
    WHEN platform.ctx_is('PATIENT') THEN EXISTS (
      SELECT 1 FROM clinical_core.patients p
      WHERE p.id = p_patient AND p.user_id = platform.ctx_user_id())
    WHEN platform.ctx_is('GUARDIAN') THEN EXISTS (
      SELECT 1 FROM clinical_core.legal_representatives lr
      WHERE lr.patient_id = p_patient AND lr.user_id = platform.ctx_user_id())
    ELSE false
  END
$$;

-- -----------------------------------------------------------------------------
-- 3. Row Level Security
-- -----------------------------------------------------------------------------

-- 3.1 Contenido clínico: solo equipo tratante, director médico y SYSTEM.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'clinical_notes','diagnoses','rom_assessments','early_warning_alerts',
    'prescriptions','certificates','psychometric_tests','safety_incidents'
  ] LOOP
    EXECUTE format('ALTER TABLE clinical_core.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY clinical_read ON clinical_core.%I
      FOR SELECT USING (clinical_core.can_read_clinical(patient_id))$p$, t);
    EXECUTE format($p$CREATE POLICY clinical_write ON clinical_core.%I
      FOR INSERT WITH CHECK (clinical_core.can_read_clinical(patient_id))$p$, t);
    EXECUTE format($p$CREATE POLICY clinical_update ON clinical_core.%I
      FOR UPDATE USING (clinical_core.can_read_clinical(patient_id))
      WITH CHECK (clinical_core.can_read_clinical(patient_id))$p$, t);
  END LOOP;
END $$;

-- Paciente: puede ver sus propias mediciones ROM (gráfico "Mi Camino") y responderlas.
CREATE POLICY rom_own_read ON clinical_core.rom_assessments
  FOR SELECT USING (clinical_core.is_own_patient(patient_id));
CREATE POLICY rom_own_answer ON clinical_core.rom_assessments
  FOR UPDATE USING (clinical_core.is_own_patient(patient_id) AND status = 'SENT')
  WITH CHECK (clinical_core.is_own_patient(patient_id));

-- Incidentes del triaje anónimo (sin paciente aún): los crea la app en nombre del visitante.
CREATE POLICY incident_triage_insert ON clinical_core.safety_incidents
  FOR INSERT WITH CHECK (patient_id IS NULL AND triage_session_id IS NOT NULL);

-- Adendas: heredan el acceso de la nota.
ALTER TABLE clinical_core.clinical_addenda ENABLE ROW LEVEL SECURITY;
CREATE POLICY addenda_read ON clinical_core.clinical_addenda FOR SELECT USING (
  EXISTS (SELECT 1 FROM clinical_core.clinical_notes n
          WHERE n.id = note_id AND clinical_core.can_read_clinical(n.patient_id)));
CREATE POLICY addenda_insert ON clinical_core.clinical_addenda FOR INSERT WITH CHECK (
  author_id = clinical_core.ctx_practitioner_id() AND EXISTS (
    SELECT 1 FROM clinical_core.clinical_notes n
    WHERE n.id = note_id AND clinical_core.can_read_clinical(n.patient_id)));

-- 3.2 Datos del paciente (identificación y plan): equipo clínico + el propio paciente.
--     ADMIN y FINANCE ven agenda y planes (metadatos operativos), no la ficha.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patients','consents','care_plans','appointments','habit_logs',
                           'arcop_requests','legal_representatives','care_team_members',
                           'triage_sessions','ring_fence_bookings','sma_participants'] LOOP
    EXECUTE format('ALTER TABLE clinical_core.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

CREATE POLICY patients_access ON clinical_core.patients FOR ALL
  USING (clinical_core.can_read_clinical(id) OR clinical_core.is_own_patient(id))
  WITH CHECK (clinical_core.can_read_clinical(id) OR clinical_core.is_own_patient(id)
              OR platform.ctx_is('SYSTEM'));
CREATE POLICY patients_self_register ON clinical_core.patients FOR INSERT
  WITH CHECK (platform.ctx_is('PATIENT','GUARDIAN') AND (user_id IS NULL OR user_id = platform.ctx_user_id()));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['consents','habit_logs','arcop_requests','legal_representatives',
                           'sma_participants','ring_fence_bookings'] LOOP
    EXECUTE format($p$CREATE POLICY patient_scoped ON clinical_core.%I FOR ALL
      USING (clinical_core.can_read_clinical(patient_id) OR clinical_core.is_own_patient(patient_id))
      WITH CHECK (clinical_core.can_read_clinical(patient_id) OR clinical_core.is_own_patient(patient_id))$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['care_plans','appointments'] LOOP
    EXECUTE format($p$CREATE POLICY patient_scoped ON clinical_core.%I FOR ALL
      USING (clinical_core.can_read_clinical(patient_id) OR clinical_core.is_own_patient(patient_id)
             OR platform.ctx_is('ADMIN','SUPER_ADMIN','FINANCE'))
      WITH CHECK (clinical_core.can_read_clinical(patient_id) OR clinical_core.is_own_patient(patient_id)
             OR platform.ctx_is('ADMIN','SUPER_ADMIN'))$p$, t);
  END LOOP;
END $$;

-- Un clínico ve su propia agenda aunque aún no tenga relación de cuidado (primera cita).
CREATE POLICY appointments_own_agenda ON clinical_core.appointments FOR SELECT
  USING (practitioner_id = clinical_core.ctx_practitioner_id());

-- Equipo de cuidado: solo el director médico, ADMIN clínico y SYSTEM lo modifican.
CREATE POLICY care_team_read ON clinical_core.care_team_members FOR SELECT
  USING (clinical_core.can_read_clinical(patient_id) OR clinical_core.is_own_patient(patient_id));
CREATE POLICY care_team_write ON clinical_core.care_team_members FOR ALL
  USING (platform.ctx_is('MEDICAL_DIRECTOR','SYSTEM','ADMIN'))
  WITH CHECK (platform.ctx_is('MEDICAL_DIRECTOR','SYSTEM','ADMIN'));

-- Triaje: el visitante anónimo lo crea; luego lo leen el paciente y el equipo.
CREATE POLICY triage_insert ON clinical_core.triage_sessions FOR INSERT WITH CHECK (true);
CREATE POLICY triage_read ON clinical_core.triage_sessions FOR SELECT
  USING (patient_id IS NOT NULL AND (clinical_core.can_read_clinical(patient_id)
         OR clinical_core.is_own_patient(patient_id)));

-- Las reservas de ring-fencing solo se crean por la función SECURITY DEFINER.
REVOKE INSERT, UPDATE, DELETE ON clinical_core.ring_fence_bookings, clinical_core.ring_fence_months FROM koinonos_app;

-- Consentimientos y plantillas: firma solo por la app, nunca se borran.
REVOKE DELETE ON clinical_core.consents, clinical_core.consent_templates FROM koinonos_app;
REVOKE UPDATE ON clinical_core.consent_templates FROM koinonos_app;

-- Contenido clínico: sin DELETE para la aplicación (las notas en borrador se descartan por función).
REVOKE DELETE ON clinical_core.clinical_notes, clinical_core.clinical_addenda, clinical_core.diagnoses,
  clinical_core.rom_assessments, clinical_core.prescriptions, clinical_core.certificates,
  clinical_core.psychometric_tests, clinical_core.safety_incidents, clinical_core.patients
  FROM koinonos_app;

-- 3.3 Education: SCHOOL_COORD solo su colegio; ADMIN todo; clínicos nada.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['screening_aggregates','protocol_cases','school_referrals',
                           'training_records','sep_monthly_folders'] LOOP
    EXECUTE format('ALTER TABLE education.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY school_scoped ON education.%I FOR ALL
      USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR (
        platform.ctx_is('SCHOOL_COORD') AND EXISTS (
          SELECT 1 FROM education.schools s
          JOIN platform.user_roles ur ON ur.organization_id = s.organization_id
          WHERE s.id = school_id AND ur.user_id = platform.ctx_user_id()
            AND ur.role = 'SCHOOL_COORD' AND ur.revoked_at IS NULL)))
      WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR (
        platform.ctx_is('SCHOOL_COORD') AND EXISTS (
          SELECT 1 FROM education.schools s
          JOIN platform.user_roles ur ON ur.organization_id = s.organization_id
          WHERE s.id = school_id AND ur.user_id = platform.ctx_user_id()
            AND ur.role = 'SCHOOL_COORD' AND ur.revoked_at IS NULL)))$p$, t);
  END LOOP;
END $$;

ALTER TABLE education.schools ENABLE ROW LEVEL SECURITY;
CREATE POLICY schools_scoped ON education.schools FOR ALL
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR EXISTS (
    SELECT 1 FROM platform.user_roles ur
    WHERE ur.organization_id = schools.organization_id AND ur.user_id = platform.ctx_user_id()
      AND ur.role = 'SCHOOL_COORD' AND ur.revoked_at IS NULL))
  WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));

-- 3.4 Billing: FINANCE/ADMIN; cada especialista ve solo su billetera.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payments','payment_attempts','webhook_events','caf_folio_ranges',
                           'dte_documents','f29_drafts'] LOOP
    EXECUTE format('ALTER TABLE billing.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY finance_only ON billing.%I FOR ALL
      USING (platform.ctx_is('FINANCE','ADMIN','SUPER_ADMIN','SYSTEM'))
      WITH CHECK (platform.ctx_is('FINANCE','ADMIN','SUPER_ADMIN','SYSTEM'))$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['specialist_finance_profiles','specialist_settlement_lines'] LOOP
    EXECUTE format('ALTER TABLE billing.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY wallet_access ON billing.%I FOR SELECT
      USING (platform.ctx_is('FINANCE','ADMIN','SUPER_ADMIN','SYSTEM')
             OR practitioner_id = clinical_core.ctx_practitioner_id())$p$, t);
    EXECUTE format($p$CREATE POLICY wallet_write ON billing.%I FOR ALL
      USING (platform.ctx_is('FINANCE','SUPER_ADMIN','SYSTEM'))
      WITH CHECK (platform.ctx_is('FINANCE','SUPER_ADMIN','SYSTEM'))$p$, t);
  END LOOP;
END $$;

-- Pacientes: ven sus propios pagos (billetera de créditos y reembolsos).
CREATE POLICY payments_own ON billing.payments FOR SELECT
  USING (payer_user_id = platform.ctx_user_id());
CREATE POLICY dte_own ON billing.dte_documents FOR SELECT
  USING (EXISTS (SELECT 1 FROM billing.payments p
                 WHERE p.id = payment_id AND p.payer_user_id = platform.ctx_user_id()));

-- Los DTE emitidos no se borran; se anulan con Nota de Crédito (tipo 61).
REVOKE DELETE ON billing.dte_documents, billing.payments, billing.specialist_settlement_lines FROM koinonos_app;

-- 3.5 Platform: datos de cuenta propios; administración por ADMIN.
ALTER TABLE platform.users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_self ON platform.users FOR SELECT
  USING (id = platform.ctx_user_id() OR platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));
CREATE POLICY users_self_update ON platform.users FOR UPDATE
  USING (id = platform.ctx_user_id() OR platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));
CREATE POLICY users_insert ON platform.users FOR INSERT WITH CHECK (true);

ALTER TABLE platform.mfa_factors ENABLE ROW LEVEL SECURITY;
CREATE POLICY mfa_self ON platform.mfa_factors FOR ALL
  USING (user_id = platform.ctx_user_id() OR platform.ctx_is('SYSTEM'))
  WITH CHECK (user_id = platform.ctx_user_id() OR platform.ctx_is('SYSTEM'));

ALTER TABLE platform.user_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY roles_read ON platform.user_roles FOR SELECT
  USING (user_id = platform.ctx_user_id() OR platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));
CREATE POLICY roles_admin ON platform.user_roles FOR ALL
  USING (platform.ctx_is('SUPER_ADMIN','SYSTEM'))
  WITH CHECK (platform.ctx_is('SUPER_ADMIN','SYSTEM'));

ALTER TABLE platform.system_feature_flags ENABLE ROW LEVEL SECURITY;
CREATE POLICY flags_read ON platform.system_feature_flags FOR SELECT USING (true);
CREATE POLICY flags_write ON platform.system_feature_flags FOR ALL
  USING (platform.ctx_is('SUPER_ADMIN')) WITH CHECK (platform.ctx_is('SUPER_ADMIN'));

ALTER TABLE platform.system_parameters ENABLE ROW LEVEL SECURITY;
CREATE POLICY params_read ON platform.system_parameters FOR SELECT USING (true);
CREATE POLICY params_write ON platform.system_parameters FOR ALL
  USING (platform.ctx_is('SUPER_ADMIN')) WITH CHECK (platform.ctx_is('SUPER_ADMIN'));

-- -----------------------------------------------------------------------------
-- 4. audit_core: WORM + cadena SHA-256
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION audit_core.canonical_row(
  p_prev text, p_event uuid, p_at timestamptz, p_module text, p_actor uuid, p_actor_role text,
  p_action text, p_entity_type text, p_entity_id text, p_before text, p_after text, p_metadata jsonb
) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT concat_ws('|',
    p_prev, p_event::text,
    to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    p_module, coalesce(p_actor::text, '-'), p_actor_role, p_action, p_entity_type,
    coalesce(p_entity_id, '-'), coalesce(p_before, '-'), coalesce(p_after, '-'),
    coalesce(p_metadata, '{}'::jsonb)::text)
$$;

CREATE OR REPLACE FUNCTION audit_core.chain_before_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, audit_core AS $$
DECLARE
  v_prev text;
BEGIN
  -- El candado ya lo tomó next_chain_seq() al numerar la fila (DEFAULT de seq);
  -- se vuelve a pedir por si alguien inserta un seq explícito.
  PERFORM pg_advisory_xact_lock(hashtext('koinonos.audit_chain'));
  IF NEW.seq IS NULL THEN NEW.seq := audit_core.next_chain_seq(); END IF;
  NEW.occurred_at := clock_timestamp();
  IF NEW.event_id IS NULL THEN NEW.event_id := gen_random_uuid(); END IF;
  SELECT current_row_hash INTO v_prev FROM audit_core.audit_logs ORDER BY seq DESC LIMIT 1;
  NEW.prev_row_hash := coalesce(v_prev, repeat('0', 64));
  NEW.current_row_hash := encode(sha256(convert_to(audit_core.canonical_row(
    NEW.prev_row_hash, NEW.event_id, NEW.occurred_at, NEW.module::text, NEW.actor_id,
    NEW.actor_role, NEW.action, NEW.entity_type, NEW.entity_id, NEW.before_hash,
    NEW.after_hash, NEW.metadata), 'UTF8')), 'hex');
  RETURN NEW;
END $$;

CREATE TRIGGER audit_chain BEFORE INSERT ON audit_core.audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_core.chain_before_insert();

CREATE OR REPLACE FUNCTION audit_core.reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'WORM: % no permitido en %.%', TG_OP, TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit_core.audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_core.reject_mutation();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_core.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_core.reject_mutation();

/** Punto único de escritura para la aplicación. */
CREATE OR REPLACE FUNCTION audit_core.append(
  p_module audit_core."AuditModule", p_action text, p_entity_type text, p_entity_id text,
  p_before_hash text DEFAULT NULL, p_after_hash text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb, p_ip_hash text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, audit_core, platform AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO audit_core.audit_logs (module, actor_id, actor_role, action, entity_type, entity_id,
    before_hash, after_hash, metadata, ip_hash, prev_row_hash, current_row_hash)
  VALUES (p_module, platform.ctx_user_id(), coalesce(platform.ctx_role(), 'ANONYMOUS'), p_action,
    p_entity_type, p_entity_id, p_before_hash, p_after_hash, coalesce(p_metadata, '{}'::jsonb),
    p_ip_hash, '', '')
  RETURNING event_id INTO v_id;
  RETURN v_id;
END $$;

/**
 * Verifica la cadena completa. Devuelve 0 filas si está íntegra; si no,
 * la primera fila alterada con el hash esperado.
 */
CREATE OR REPLACE FUNCTION audit_core.verify_chain()
RETURNS TABLE(broken_seq bigint, expected_hash text, stored_hash text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, audit_core AS $$
DECLARE
  r record;
  v_prev text := repeat('0', 64);
  v_calc text;
BEGIN
  FOR r IN SELECT * FROM audit_core.audit_logs ORDER BY seq LOOP
    v_calc := encode(sha256(convert_to(audit_core.canonical_row(
      v_prev, r.event_id, r.occurred_at, r.module::text, r.actor_id, r.actor_role, r.action,
      r.entity_type, r.entity_id, r.before_hash, r.after_hash, r.metadata), 'UTF8')), 'hex');
    IF r.prev_row_hash <> v_prev OR r.current_row_hash <> v_calc THEN
      broken_seq := r.seq; expected_hash := v_calc; stored_hash := r.current_row_hash;
      RETURN NEXT;
      RETURN;
    END IF;
    v_prev := r.current_row_hash;
  END LOOP;
END $$;

ALTER TABLE audit_core.audit_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_read ON audit_core.audit_logs FOR SELECT
  USING (platform.ctx_is('AUDITOR','SUPER_ADMIN','SYSTEM'));
REVOKE ALL ON audit_core.audit_logs FROM koinonos_app;
GRANT SELECT ON audit_core.audit_logs TO koinonos_app;
GRANT EXECUTE ON FUNCTION audit_core.append(audit_core."AuditModule", text, text, text, text, text, jsonb, text) TO koinonos_app;
GRANT EXECUTE ON FUNCTION audit_core.verify_chain() TO koinonos_app;

-- Auditoría automática de cambios en la ficha clínica (quién, qué, cuándo; sin contenido).
CREATE OR REPLACE FUNCTION audit_core.log_clinical_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, audit_core, platform AS $$
DECLARE
  v_before text;
  v_after text;
BEGIN
  IF TG_OP <> 'INSERT' THEN v_before := encode(sha256(convert_to(row_to_json(OLD)::text, 'UTF8')), 'hex'); END IF;
  IF TG_OP <> 'DELETE' THEN v_after  := encode(sha256(convert_to(row_to_json(NEW)::text, 'UTF8')), 'hex'); END IF;
  PERFORM audit_core.append('CLINICAL', TG_OP, TG_TABLE_NAME,
    (CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END)::text, v_before, v_after, '{}'::jsonb, NULL);
  RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinical_notes','clinical_addenda','diagnoses','prescriptions',
                           'certificates','consents','psychometric_tests','safety_incidents'] LOOP
    EXECUTE format('CREATE TRIGGER audit_change AFTER INSERT OR UPDATE OR DELETE ON clinical_core.%I
                    FOR EACH ROW EXECUTE FUNCTION audit_core.log_clinical_change()', t);
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Ficha clínica: inmutabilidad, conservación, consentimiento, receta
-- -----------------------------------------------------------------------------

/** Una evolución firmada no se edita ni borra. Solo DRAFT -> SIGNED. */
CREATE OR REPLACE FUNCTION clinical_core.enforce_note_immutability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'SIGNED' THEN
      RAISE EXCEPTION 'DS41: la evolución % está firmada y no puede eliminarse', OLD.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'SIGNED' THEN
    RAISE EXCEPTION 'DS41: la evolución % está firmada; use una adenda', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.patient_id <> OLD.patient_id OR NEW.author_id <> OLD.author_id THEN
    RAISE EXCEPTION 'DS41: no se puede reasignar paciente ni autor de una evolución';
  END IF;
  IF NEW.status = 'SIGNED' THEN
    NEW.signed_at := coalesce(NEW.signed_at, now());
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TRIGGER note_immutability BEFORE UPDATE OR DELETE ON clinical_core.clinical_notes
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_note_immutability();

/** El autor de una nota debe ser el clínico del contexto (salvo SYSTEM). */
CREATE OR REPLACE FUNCTION clinical_core.enforce_note_author() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF platform.ctx_role() IS DISTINCT FROM 'SYSTEM'
     AND NEW.author_id IS DISTINCT FROM clinical_core.ctx_practitioner_id() THEN
    RAISE EXCEPTION 'DS41: el autor de la evolución debe ser el profesional autenticado';
  END IF;
  IF NEW.status = 'SIGNED' THEN NEW.signed_at := coalesce(NEW.signed_at, now()); END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER note_author BEFORE INSERT ON clinical_core.clinical_notes
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_note_author();

/** Adendas: append-only y solo sobre notas firmadas. */
CREATE OR REPLACE FUNCTION clinical_core.enforce_addendum() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'DS41: las adendas son inmutables (%)', TG_OP
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM clinical_core.clinical_notes WHERE id = NEW.note_id AND status = 'SIGNED') THEN
    RAISE EXCEPTION 'DS41: solo se agregan adendas a evoluciones firmadas';
  END IF;
  NEW.signed_at := now();
  RETURN NEW;
END $$;

CREATE TRIGGER addendum_rules BEFORE INSERT OR UPDATE OR DELETE ON clinical_core.clinical_addenda
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_addendum();

/** Cada ingreso clínico reinicia el plazo de conservación de 15 años. */
CREATE OR REPLACE FUNCTION clinical_core.touch_retention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
DECLARE v_patient uuid;
BEGIN
  IF TG_TABLE_NAME = 'clinical_addenda' THEN
    SELECT patient_id INTO v_patient FROM clinical_core.clinical_notes WHERE id = NEW.note_id;
  ELSE
    v_patient := NEW.patient_id;
  END IF;
  UPDATE clinical_core.patients
     SET last_clinical_entry_at = now(),
         retention_until = (now() + interval '15 years')::date
   WHERE id = v_patient;
  RETURN NULL;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinical_notes','clinical_addenda','diagnoses','prescriptions',
                           'psychometric_tests','rom_assessments'] LOOP
    EXECUTE format('CREATE TRIGGER retention_touch AFTER INSERT ON clinical_core.%I
                    FOR EACH ROW EXECUTE FUNCTION clinical_core.touch_retention()', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION clinical_core.block_patient_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.retention_until IS NOT NULL AND OLD.retention_until > current_date THEN
    RAISE EXCEPTION 'Ley 20.584: la ficha del paciente % debe conservarse hasta %', OLD.id, OLD.retention_until
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END $$;

CREATE TRIGGER patient_retention BEFORE DELETE ON clinical_core.patients
  FOR EACH ROW EXECUTE FUNCTION clinical_core.block_patient_delete();

/**
 * Ninguna atención inicia sin consentimiento firmado.
 * NNA: se exige firma del representante legal Y asentimiento del menor.
 */
CREATE OR REPLACE FUNCTION clinical_core.has_valid_consent(p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
  SELECT CASE
    WHEN (SELECT age(current_date, birth_date) < interval '18 years'
          FROM clinical_core.patients WHERE id = p_patient)
    THEN EXISTS (SELECT 1 FROM clinical_core.consents c WHERE c.patient_id = p_patient
                   AND c.status = 'SIGNED' AND c.signer_role = 'LEGAL_REPRESENTATIVE')
     AND EXISTS (SELECT 1 FROM clinical_core.consents c WHERE c.patient_id = p_patient
                   AND c.status = 'SIGNED' AND c.signer_role = 'MINOR_ASSENT')
    ELSE EXISTS (SELECT 1 FROM clinical_core.consents c WHERE c.patient_id = p_patient
                   AND c.status = 'SIGNED' AND c.signer_role = 'PATIENT')
  END
$$;

CREATE OR REPLACE FUNCTION clinical_core.enforce_consent_before_session() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status IN ('IN_PROGRESS','COMPLETED')
     AND (TG_OP = 'INSERT' OR OLD.status NOT IN ('IN_PROGRESS','COMPLETED'))
     AND NOT clinical_core.has_valid_consent(NEW.patient_id) THEN
    RAISE EXCEPTION 'CONSENT_REQUIRED: el paciente % no tiene consentimiento informado firmado', NEW.patient_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER consent_gate BEFORE INSERT OR UPDATE ON clinical_core.appointments
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_consent_before_session();

/** Un consentimiento firmado solo puede pasar a REVOKED; no se edita. */
CREATE OR REPLACE FUNCTION clinical_core.enforce_consent_immutability() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'SIGNED' THEN
    IF NEW.status <> 'REVOKED'
       OR (to_jsonb(NEW) - 'status' - 'revoked_at') <> (to_jsonb(OLD) - 'status' - 'revoked_at') THEN
      RAISE EXCEPTION 'Un consentimiento firmado solo puede revocarse';
    END IF;
    NEW.revoked_at := coalesce(NEW.revoked_at, now());
  ELSIF NEW.status = 'SIGNED' THEN
    IF NEW.otp_hash IS NULL OR NEW.signer_ip IS NULL THEN
      RAISE EXCEPTION 'La firma requiere hash OTP e IP del firmante';
    END IF;
    NEW.signed_at := coalesce(NEW.signed_at, now());
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER consent_immutability BEFORE UPDATE ON clinical_core.consents
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_consent_immutability();

/** Receta: solo profesional habilitado con RNPI validado. */
CREATE OR REPLACE FUNCTION clinical_core.enforce_prescriber() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM clinical_core.practitioners p
                 WHERE p.id = NEW.practitioner_id AND p.can_prescribe
                   AND p.rnpi_number IS NOT NULL AND p.rnpi_verified_at IS NOT NULL AND p.is_active) THEN
    RAISE EXCEPTION 'RNPI: el profesional % no está habilitado para prescribir', NEW.practitioner_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF platform.ctx_role() IS DISTINCT FROM 'SYSTEM'
     AND NEW.practitioner_id IS DISTINCT FROM clinical_core.ctx_practitioner_id() THEN
    RAISE EXCEPTION 'RNPI: solo el profesional autenticado puede emitir su receta';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER prescriber_check BEFORE INSERT ON clinical_core.prescriptions
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_prescriber();

CREATE TRIGGER prescription_immutable BEFORE UPDATE OR DELETE ON clinical_core.prescriptions
  FOR EACH ROW EXECUTE FUNCTION audit_core.reject_mutation();
CREATE TRIGGER certificate_immutable BEFORE UPDATE OR DELETE ON clinical_core.certificates
  FOR EACH ROW EXECUTE FUNCTION audit_core.reject_mutation();

-- Restricciones de integridad de dominio.
ALTER TABLE clinical_core.rom_assessments
  ADD CONSTRAINT rom_session_valid CHECK (session_number > 0),
  ADD CONSTRAINT rom_item9_range CHECK (item9_score IS NULL OR item9_score BETWEEN 0 AND 3);
ALTER TABLE clinical_core.triage_sessions
  ADD CONSTRAINT triage_phq4_range CHECK (phq4_score IS NULL OR phq4_score BETWEEN 0 AND 12),
  ADD CONSTRAINT triage_vital_blocks_checkout CHECK (outcome <> 'VITAL_BLOCK' OR checkout_blocked);
ALTER TABLE clinical_core.care_plans
  ADD CONSTRAINT care_plan_amounts CHECK (net_price_clp = list_price_clp - discount_clp - d0_credit_clp
                                          AND net_price_clp >= 0),
  ADD CONSTRAINT care_plan_installments CHECK (installments BETWEEN 1 AND 3);
ALTER TABLE clinical_core.appointments
  ADD CONSTRAINT appointment_time CHECK (ends_at > starts_at);
ALTER TABLE clinical_core.sma_sessions
  ADD CONSTRAINT sma_size CHECK (min_patients >= 1 AND max_patients <= 8 AND min_patients <= max_patients);
ALTER TABLE clinical_core.habit_logs
  ADD CONSTRAINT habit_sleep CHECK (sleep_hours IS NULL OR sleep_hours BETWEEN 0 AND 24);

/** Tope de participantes por SMA (máximo 8). */
CREATE OR REPLACE FUNCTION clinical_core.enforce_sma_capacity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
DECLARE v_max int; v_count int;
BEGIN
  SELECT max_patients INTO v_max FROM clinical_core.sma_sessions WHERE id = NEW.sma_session_id FOR UPDATE;
  SELECT count(*) INTO v_count FROM clinical_core.sma_participants WHERE sma_session_id = NEW.sma_session_id;
  IF v_count >= v_max THEN
    RAISE EXCEPTION 'SMA_FULL: la sesión grupal ya tiene % participantes', v_max;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER sma_capacity BEFORE INSERT ON clinical_core.sma_participants
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_sma_capacity();

-- -----------------------------------------------------------------------------
-- 6. Ring-fencing Psiquiatría Infanto-Juvenil
-- -----------------------------------------------------------------------------
-- Reglas:
--  * 40 cupos/mes: SCHOOL_T3 12, INTERNAL_REF 20, FOLLOWUP 8 (desde config).
--  * INTERNAL_REF exige >= 2 sesiones de psicoterapia completadas y un
--    resumen de derivación firmado del mismo paciente.
--  * Válvula de desborde: cuando la ocupación total llega al umbral (34 = 85%)
--    se marca overflow_open y, si una partición está llena, la reserva puede
--    tomar un cupo libre de otra partición (registrada como OVERFLOW).
--    La capacidad total (40) nunca se supera.
--  * Concurrencia: la fila del mes se bloquea con SELECT ... FOR UPDATE.

CREATE OR REPLACE FUNCTION clinical_core.reserve_ring_fence_slot(
  p_month date,
  p_partition clinical_core."RingFencePartition",
  p_patient uuid,
  p_referral_summary_note uuid DEFAULT NULL,
  p_capacity int DEFAULT 40,
  p_school_t3 int DEFAULT 12,
  p_internal_ref int DEFAULT 20,
  p_followup int DEFAULT 8,
  p_overflow_pct int DEFAULT 85,
  p_min_psych_sessions int DEFAULT 2
) RETURNS TABLE(booking_id uuid, assigned_partition clinical_core."RingFencePartition",
                total_booked int, overflow_open boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE
  v_month date := date_trunc('month', p_month)::date;
  m clinical_core.ring_fence_months%ROWTYPE;
  v_total int;
  v_in_part int;
  v_cap int;
  v_assigned clinical_core."RingFencePartition" := p_partition;
  v_id uuid;
BEGIN
  IF p_partition = 'OVERFLOW' THEN
    RAISE EXCEPTION 'RING_FENCE: OVERFLOW lo asigna el sistema, no se solicita';
  END IF;
  IF NOT platform.ctx_is('SYSTEM','MEDICAL_DIRECTOR','ADMIN','PSYCHIATRIST_IJ','PSYCHOLOGIST','SCHOOL_COORD') THEN
    RAISE EXCEPTION 'RING_FENCE: rol sin permiso para reservar' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_school_t3 + p_internal_ref + p_followup <> p_capacity THEN
    RAISE EXCEPTION 'RING_FENCE: las particiones deben sumar la capacidad';
  END IF;

  INSERT INTO clinical_core.ring_fence_months AS r
    (month, capacity, school_t3_cap, internal_ref_cap, followup_cap, overflow_at_slots)
  VALUES (v_month, p_capacity, p_school_t3, p_internal_ref, p_followup, floor(p_capacity * p_overflow_pct / 100.0))
  ON CONFLICT (month) DO NOTHING;

  SELECT * INTO m FROM clinical_core.ring_fence_months WHERE month = v_month FOR UPDATE;

  IF p_partition = 'INTERNAL_REF' THEN
    IF (SELECT count(*) FROM clinical_core.appointments a
        WHERE a.patient_id = p_patient AND a.service_kind = 'PSYCHOTHERAPY' AND a.status = 'COMPLETED')
       < p_min_psych_sessions THEN
      RAISE EXCEPTION 'RING_FENCE_INTERNAL_REF: se requieren al menos % sesiones psicológicas previas', p_min_psych_sessions;
    END IF;
    IF p_referral_summary_note IS NULL OR NOT EXISTS (
      SELECT 1 FROM clinical_core.clinical_notes n
      WHERE n.id = p_referral_summary_note AND n.patient_id = p_patient AND n.status = 'SIGNED') THEN
      RAISE EXCEPTION 'RING_FENCE_INTERNAL_REF: falta resumen de derivación firmado';
    END IF;
  END IF;

  SELECT count(*) INTO v_total FROM clinical_core.ring_fence_bookings
   WHERE month = v_month AND cancelled_at IS NULL;
  SELECT count(*) INTO v_in_part FROM clinical_core.ring_fence_bookings
   WHERE month = v_month AND cancelled_at IS NULL AND partition = p_partition;

  v_cap := CASE p_partition
             WHEN 'SCHOOL_T3' THEN m.school_t3_cap
             WHEN 'INTERNAL_REF' THEN m.internal_ref_cap
             ELSE m.followup_cap END;

  IF v_total >= m.capacity THEN
    RAISE EXCEPTION 'RING_FENCE_FULL: no quedan cupos de Psiquiatría IJ para %', to_char(v_month, 'YYYY-MM');
  END IF;

  IF v_in_part >= v_cap THEN
    IF v_total >= m.overflow_at_slots THEN
      v_assigned := 'OVERFLOW';
    ELSE
      RAISE EXCEPTION 'RING_FENCE_PARTITION_FULL: la partición % está completa (%/%)', p_partition, v_in_part, v_cap;
    END IF;
  END IF;

  INSERT INTO clinical_core.ring_fence_bookings (month, partition, patient_id, referral_summary_note_id, booked_by)
  VALUES (v_month, v_assigned, p_patient, p_referral_summary_note, platform.ctx_user_id())
  RETURNING id INTO v_id;

  v_total := v_total + 1;
  IF v_total >= m.overflow_at_slots AND NOT m.overflow_open THEN
    UPDATE clinical_core.ring_fence_months SET overflow_open = true WHERE month = v_month;
    m.overflow_open := true;
    PERFORM audit_core.append('RING_FENCING', 'OVERFLOW_OPENED', 'ring_fence_months', v_month::text,
      NULL, NULL, jsonb_build_object('total', v_total, 'threshold', m.overflow_at_slots), NULL);
  END IF;

  PERFORM audit_core.append('RING_FENCING', 'SLOT_RESERVED', 'ring_fence_bookings', v_id::text,
    NULL, NULL, jsonb_build_object('partition', v_assigned::text, 'requested', p_partition::text,
                                   'total', v_total), NULL);

  booking_id := v_id; assigned_partition := v_assigned; total_booked := v_total;
  overflow_open := v_total >= m.overflow_at_slots;
  RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION clinical_core.cancel_ring_fence_slot(p_booking uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE v_month date;
BEGIN
  SELECT month INTO v_month FROM clinical_core.ring_fence_bookings WHERE id = p_booking;
  PERFORM 1 FROM clinical_core.ring_fence_months WHERE month = v_month FOR UPDATE;
  UPDATE clinical_core.ring_fence_bookings SET cancelled_at = now()
   WHERE id = p_booking AND cancelled_at IS NULL;
  PERFORM audit_core.append('RING_FENCING', 'SLOT_CANCELLED', 'ring_fence_bookings', p_booking::text);
END $$;

GRANT EXECUTE ON FUNCTION clinical_core.reserve_ring_fence_slot(date, clinical_core."RingFencePartition", uuid, uuid, int, int, int, int, int, int) TO koinonos_app;
GRANT EXECUTE ON FUNCTION clinical_core.cancel_ring_fence_slot(uuid) TO koinonos_app;

-- -----------------------------------------------------------------------------
-- 7. org_anonymous: IDOK-42 y PAE
-- -----------------------------------------------------------------------------

-- La aplicación general NO lee respuestas individuales. El endpoint QR solo inserta.
REVOKE ALL ON ALL TABLES IN SCHEMA org_anonymous FROM koinonos_app, koinonos_survey;
GRANT SELECT ON org_anonymous.idok_campaigns, org_anonymous.idok_units, org_anonymous.idok_items
  TO koinonos_app, koinonos_survey;
GRANT INSERT, UPDATE ON org_anonymous.idok_campaigns, org_anonymous.idok_units, org_anonymous.idok_items,
  org_anonymous.pae_bags, org_anonymous.pae_access_codes TO koinonos_app;
GRANT SELECT ON org_anonymous.pae_bags TO koinonos_app;
GRANT INSERT ON org_anonymous.idok_responses, org_anonymous.idok_answers TO koinonos_survey, koinonos_app;

/** Inversión automática de ítems (R) y validación de rango. */
CREATE OR REPLACE FUNCTION org_anonymous.score_answer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, org_anonymous AS $$
DECLARE it org_anonymous.idok_items%ROWTYPE;
BEGIN
  SELECT * INTO it FROM org_anonymous.idok_items WHERE code = NEW.item_code;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'IDOK: ítem desconocido %', NEW.item_code;
  END IF;
  IF NEW.raw_value < it.scale_min OR NEW.raw_value > it.scale_max THEN
    RAISE EXCEPTION 'IDOK: valor % fuera de escala [%-%] en %', NEW.raw_value, it.scale_min, it.scale_max, it.code;
  END IF;
  NEW.block := it.block;
  NEW.scored_value := CASE WHEN it.reversed THEN it.scale_max + it.scale_min - NEW.raw_value ELSE NEW.raw_value END;
  RETURN NEW;
END $$;

CREATE TRIGGER idok_score BEFORE INSERT ON org_anonymous.idok_answers
  FOR EACH ROW EXECUTE FUNCTION org_anonymous.score_answer();

/** HoL-8 solo lo responden colaboradores (no jefaturas evaluándose a sí mismas). */
CREATE OR REPLACE FUNCTION org_anonymous.enforce_collaborator_items() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, org_anonymous AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM org_anonymous.idok_items i WHERE i.code = NEW.item_code AND i.collaborators_only)
     AND (SELECT respondent_type FROM org_anonymous.idok_responses WHERE id = NEW.response_id) <> 'COLLABORATOR' THEN
    RAISE EXCEPTION 'IDOK: el ítem % es exclusivo de colaboradores', NEW.item_code;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER idok_collaborators_only BEFORE INSERT ON org_anonymous.idok_answers
  FOR EACH ROW EXECUTE FUNCTION org_anonymous.enforce_collaborator_items();

-- Respuestas: sin edición ni borrado.
CREATE TRIGGER idok_response_worm BEFORE UPDATE OR DELETE ON org_anonymous.idok_responses
  FOR EACH ROW EXECUTE FUNCTION audit_core.reject_mutation();
CREATE TRIGGER idok_answer_worm BEFORE UPDATE OR DELETE ON org_anonymous.idok_answers
  FOR EACH ROW EXECUTE FUNCTION audit_core.reject_mutation();

/**
 * Reporte IDOK-42 con k-anonimato (regla dura en backend).
 *  1. Cuenta respuestas por unidad.
 *  2. Unidades con n < k se fusionan en su `merge_into_unit_id` (si existe)
 *     o en el grupo "Otras unidades (fusionadas)".
 *  3. Tras fusionar, todo grupo con n < k se suprime.
 *  4. Si la campaña completa tiene n < k, no se devuelve nada.
 * Devuelve promedios por bloque; nunca filas individuales.
 */
CREATE OR REPLACE FUNCTION org_anonymous.idok_report(p_campaign uuid, p_k int DEFAULT 5)
RETURNS TABLE(group_label text, respondents int, block text, mean_score numeric, merged_units int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, org_anonymous AS $$
BEGIN
  IF p_k < 5 THEN
    RAISE EXCEPTION 'IDOK: k no puede ser menor que 5';
  END IF;
  IF (SELECT count(*) FROM org_anonymous.idok_responses WHERE campaign_id = p_campaign) < p_k THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH unit_n AS (
    SELECT u.id, u.label, u.merge_into_unit_id, count(r.id)::int AS n
    FROM org_anonymous.idok_units u
    LEFT JOIN org_anonymous.idok_responses r ON r.unit_id = u.id
    WHERE u.campaign_id = p_campaign
    GROUP BY u.id
  ),
  target AS (
    SELECT un.id AS unit_id,
           CASE
             WHEN un.n >= p_k THEN un.label
             WHEN un.merge_into_unit_id IS NOT NULL THEN
               (SELECT t.label FROM unit_n t WHERE t.id = un.merge_into_unit_id)
             ELSE 'Otras unidades (fusionadas)'
           END AS glabel
    FROM unit_n un
  ),
  grp AS (
    SELECT t.glabel, count(DISTINCT r.id)::int AS n, count(DISTINCT t.unit_id)::int AS units
    FROM target t JOIN org_anonymous.idok_responses r ON r.unit_id = t.unit_id
    GROUP BY t.glabel
  )
  SELECT g.glabel, g.n, a.block::text, round(avg(a.scored_value)::numeric, 2), g.units
  FROM grp g
  JOIN target t ON t.glabel = g.glabel
  JOIN org_anonymous.idok_responses r ON r.unit_id = t.unit_id
  JOIN org_anonymous.idok_answers a ON a.response_id = r.id
  WHERE g.n >= p_k
  GROUP BY g.glabel, g.n, g.units, a.block
  ORDER BY g.glabel, a.block::text;
END $$;

GRANT EXECUTE ON FUNCTION org_anonymous.idok_report(uuid, int) TO koinonos_app;

/** Consumo de un crédito PAE con bloqueo; nunca guarda identidad. */
CREATE OR REPLACE FUNCTION org_anonymous.consume_pae_credit(p_bag_public_no int, p_service_kind text)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, org_anonymous AS $$
DECLARE
  b org_anonymous.pae_bags%ROWTYPE;
  v_used int;
BEGIN
  SELECT * INTO b FROM org_anonymous.pae_bags WHERE public_number = p_bag_public_no FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAE: bolsa inexistente'; END IF;
  IF current_date NOT BETWEEN b.valid_from AND b.valid_until THEN
    RAISE EXCEPTION 'PAE: bolsa fuera de vigencia';
  END IF;
  SELECT count(*) INTO v_used FROM org_anonymous.pae_consumptions WHERE bag_id = b.id;
  IF v_used >= b.credits_total THEN RAISE EXCEPTION 'PAE: bolsa sin créditos'; END IF;
  INSERT INTO org_anonymous.pae_consumptions (bag_id, service_kind, executed_on)
  VALUES (b.id, p_service_kind, current_date);
  RETURN b.credits_total - v_used - 1;
END $$;

/** Glosa de factura ciega: solo número de bolsa y créditos ejecutados en el período. */
CREATE OR REPLACE FUNCTION org_anonymous.pae_blind_invoice_line(p_bag_public_no int, p_from date, p_to date)
RETURNS TABLE(description text, credits int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, org_anonymous AS $$
  SELECT format('Bolsa Institucional Anónima N° %s — %s créditos ejecutados', b.public_number, count(c.id)),
         count(c.id)::int
  FROM org_anonymous.pae_bags b
  LEFT JOIN org_anonymous.pae_consumptions c
    ON c.bag_id = b.id AND c.executed_on BETWEEN p_from AND p_to
  WHERE b.public_number = p_bag_public_no
  GROUP BY b.public_number
$$;

GRANT EXECUTE ON FUNCTION org_anonymous.consume_pae_credit(int, text) TO koinonos_app;
GRANT EXECUTE ON FUNCTION org_anonymous.pae_blind_invoice_line(int, date, date) TO koinonos_app;

/**
 * Prueba de aislamiento: devuelve las FK que cruzan la frontera de
 * org_anonymous (debe ser vacío). Usada por el Paquete de Auditoría de Privacidad.
 */
CREATE OR REPLACE FUNCTION org_anonymous.isolation_violations()
RETURNS TABLE(constraint_name text, from_schema text, to_schema text)
LANGUAGE sql STABLE AS $$
  SELECT c.conname::text, fn.nspname::text, tn.nspname::text
  FROM pg_constraint c
  JOIN pg_class f ON f.oid = c.conrelid JOIN pg_namespace fn ON fn.oid = f.relnamespace
  JOIN pg_class t ON t.oid = c.confrelid JOIN pg_namespace tn ON tn.oid = t.relnamespace
  WHERE c.contype = 'f'
    AND (fn.nspname = 'org_anonymous') <> (tn.nspname = 'org_anonymous')
$$;
GRANT EXECUTE ON FUNCTION org_anonymous.isolation_violations() TO koinonos_app;

/** Respuestas: columnas prohibidas. Falla si alguien agrega user_id, rut, email o ip. */
CREATE OR REPLACE FUNCTION org_anonymous.forbidden_columns()
RETURNS TABLE(table_name text, column_name text)
LANGUAGE sql STABLE AS $$
  SELECT c.table_name::text, c.column_name::text
  FROM information_schema.columns c
  WHERE c.table_schema = 'org_anonymous'
    AND c.column_name ~* '(user_id|rut|email|ip$|ip_|patient|practitioner|name_enc)'
$$;
GRANT EXECUTE ON FUNCTION org_anonymous.forbidden_columns() TO koinonos_app;

-- -----------------------------------------------------------------------------
-- 8. Billing: alerta de folios CAF
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW billing.caf_stock AS
SELECT issuer, dte_type,
       sum(folio_to - next_folio + 1) FILTER (WHERE exhausted_at IS NULL) AS remaining,
       sum(folio_to - folio_from + 1) FILTER (WHERE exhausted_at IS NULL) AS authorized,
       round(100.0 * sum(folio_to - next_folio + 1) FILTER (WHERE exhausted_at IS NULL)
             / nullif(sum(folio_to - folio_from + 1) FILTER (WHERE exhausted_at IS NULL), 0), 2) AS remaining_pct
FROM billing.caf_folio_ranges
GROUP BY issuer, dte_type;
ALTER VIEW billing.caf_stock SET (security_invoker = true);
GRANT SELECT ON billing.caf_stock TO koinonos_app;

/** Tipo de DTE permitido por emisor (SpA: 41/33/61; Fundación: 34/61). */
ALTER TABLE billing.dte_documents ADD CONSTRAINT dte_issuer_type CHECK (
  (issuer = 'SPA' AND dte_type IN (33, 41, 61)) OR (issuer = 'FOUNDATION' AND dte_type IN (34, 61)));
ALTER TABLE billing.dte_documents ADD CONSTRAINT dte_credit_note_ref CHECK (
  dte_type <> 61 OR references_dte_id IS NOT NULL);
ALTER TABLE billing.dte_documents ADD CONSTRAINT dte_totals CHECK (total_clp = net_clp + exempt_clp + iva_clp);
ALTER TABLE billing.payments ADD CONSTRAINT payment_positive CHECK (amount_clp > 0);
