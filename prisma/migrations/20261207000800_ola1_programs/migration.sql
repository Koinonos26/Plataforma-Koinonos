-- =============================================================================
-- Migración 0800 · Ola 1 (detrás de feature flags en la aplicación)
--
--   #5 CRAFT        Grupos para familias de personas con consumo problemático.
--                   El familiar es el paciente (CSO); su ser querido no se
--                   registra. Resultado clave: el ser querido inicia tratamiento.
--   #4 Retorno al   Protocolo OMS de 8 semanas por caso: 1 evaluación de
--      Trabajo      preparación, 6 psicoterapias, 2 sesiones tripartitas y
--                   seguimiento a 30 y 60 días. $585.000 por caso.
--   #6 Crisis y     Retainer 25 UF/año (incluye 2 contenciones breves) y
--      Duelo        despliegue complejo 60 UF por evento. SLA de activación
--                   < 24 horas hábiles; seguimiento a 30 días.
--   #3 UnACh/CALA   Contrato institucional (Plan Base o Combo) que referencia
--                   una bolsa anónima INSTITUTIONAL (migración 0700).
--
-- "24 horas hábiles" = 24 horas que corren solo en días hábiles (lunes a
-- viernes no feriados, hora de Chile). Una solicitud del viernes a las 15:00
-- vence el lunes hábil siguiente a las 15:00.
-- =============================================================================

-- ------------------------------------------------------------ feriados

CREATE TABLE platform.cl_holidays (
  day     date NOT NULL,
  name    text NOT NULL CHECK (length(name) BETWEEN 3 AND 80),
  scope   text NOT NULL DEFAULT 'NACIONAL' CHECK (scope IN ('NACIONAL','REGIONAL')),
  region  text CHECK ((scope = 'REGIONAL') = (region IS NOT NULL)),
  PRIMARY KEY (day, name)
);
ALTER TABLE platform.cl_holidays ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON platform.cl_holidays TO koinonos_app;
CREATE POLICY holidays_read ON platform.cl_holidays FOR SELECT USING (true);
CREATE POLICY holidays_write ON platform.cl_holidays FOR INSERT WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN'));
CREATE POLICY holidays_delete ON platform.cl_holidays FOR DELETE USING (platform.ctx_is('ADMIN','SUPER_ADMIN'));

-- Feriados legales (fuente: calendario oficial 2027 publicado en feriados.cl,
-- contrastado con prensa nacional). Los feriados electorales o nuevos se
-- agregan desde administración.
INSERT INTO platform.cl_holidays (day, name, scope, region) VALUES
  ('2026-12-08', 'Inmaculada Concepción', 'NACIONAL', NULL),
  ('2026-12-25', 'Navidad', 'NACIONAL', NULL),
  ('2027-01-01', 'Año Nuevo', 'NACIONAL', NULL),
  ('2027-03-26', 'Viernes Santo', 'NACIONAL', NULL),
  ('2027-03-27', 'Sábado Santo', 'NACIONAL', NULL),
  ('2027-05-01', 'Día Nacional del Trabajo', 'NACIONAL', NULL),
  ('2027-05-21', 'Día de las Glorias Navales', 'NACIONAL', NULL),
  ('2027-06-21', 'Día Nacional de los Pueblos Indígenas', 'NACIONAL', NULL),
  ('2027-06-28', 'San Pedro y San Pablo', 'NACIONAL', NULL),
  ('2027-07-16', 'Día de la Virgen del Carmen', 'NACIONAL', NULL),
  ('2027-08-15', 'Asunción de la Virgen', 'NACIONAL', NULL),
  ('2027-09-17', 'Feriado adicional Fiestas Patrias', 'NACIONAL', NULL),
  ('2027-09-18', 'Independencia Nacional', 'NACIONAL', NULL),
  ('2027-09-19', 'Día de las Glorias del Ejército', 'NACIONAL', NULL),
  ('2027-10-11', 'Encuentro de Dos Mundos', 'NACIONAL', NULL),
  ('2027-10-31', 'Día de las Iglesias Evangélicas y Protestantes', 'NACIONAL', NULL),
  ('2027-11-01', 'Día de Todos los Santos', 'NACIONAL', NULL),
  ('2027-12-08', 'Inmaculada Concepción', 'NACIONAL', NULL),
  ('2027-12-25', 'Navidad', 'NACIONAL', NULL),
  ('2027-06-07', 'Asalto y Toma del Morro de Arica', 'REGIONAL', 'Arica y Parinacota'),
  ('2027-08-20', 'Nacimiento del Prócer de la Independencia', 'REGIONAL', 'Chillán y Chillán Viejo');

CREATE OR REPLACE FUNCTION platform.is_business_day(p_day date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT extract(isodow FROM p_day) < 6
     AND NOT EXISTS (SELECT 1 FROM platform.cl_holidays h WHERE h.day = p_day AND h.scope = 'NACIONAL')
$$;

/** Suma horas que corren solo en días hábiles (hora de Chile). */
CREATE OR REPLACE FUNCTION platform.add_business_hours(p_from timestamptz, p_hours int) RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
DECLARE
  v_local timestamp := p_from AT TIME ZONE 'America/Santiago';
  v_left interval := make_interval(hours => p_hours);
  v_eod timestamp;
BEGIN
  IF p_hours < 0 THEN RAISE EXCEPTION 'BUSINESS_HOURS_NEGATIVE'; END IF;
  FOR i IN 1..400 LOOP
    IF NOT platform.is_business_day(v_local::date) THEN
      v_local := (v_local::date + 1)::timestamp;
      CONTINUE;
    END IF;
    v_eod := (v_local::date + 1)::timestamp;
    IF v_left <= v_eod - v_local THEN
      RETURN (v_local + v_left) AT TIME ZONE 'America/Santiago';
    END IF;
    v_left := v_left - (v_eod - v_local);
    v_local := v_eod;
  END LOOP;
  RAISE EXCEPTION 'BUSINESS_HOURS_OVERFLOW';
END $$;
GRANT EXECUTE ON FUNCTION platform.is_business_day(date), platform.add_business_hours(timestamptz, int) TO koinonos_app;

-- Nuevo tipo de incidente operativo: SLA de crisis vencido.
ALTER TABLE platform.ops_incidents DROP CONSTRAINT IF EXISTS ops_incidents_kind_check;
ALTER TABLE platform.ops_incidents ADD CONSTRAINT ops_incidents_kind_check
  CHECK (kind IN ('WHATSAPP_PERMANENT_ERROR','WHATSAPP_RETRIES_EXHAUSTED','EMAIL_FAILED','NO_CONTACT','CRISIS_SLA_BREACH'));

-- ============================================================== #5 CRAFT

CREATE TABLE clinical_core.craft_groups (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title             text NOT NULL CHECK (length(title) BETWEEN 3 AND 120),
  facilitator_id    uuid NOT NULL REFERENCES clinical_core.practitioners(id),
  starts_on         date NOT NULL,
  sessions_planned  smallint NOT NULL DEFAULT 12 CHECK (sessions_planned BETWEEN 4 AND 24),
  capacity          smallint NOT NULL DEFAULT 10 CHECK (capacity BETWEEN 4 AND 14),
  modality          text NOT NULL DEFAULT 'ONLINE' CHECK (modality IN ('ONLINE','PRESENCIAL','HIBRIDA')),
  status            text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RUNNING','CLOSED')),
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE clinical_core.craft_enrollments (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id              uuid NOT NULL REFERENCES clinical_core.craft_groups(id),
  patient_id            uuid NOT NULL REFERENCES clinical_core.patients(id),
  relation              text NOT NULL CHECK (relation IN ('PAREJA','MADRE_PADRE','HIJO_HIJA','HERMANO_HERMANA','OTRO_FAMILIAR','AMISTAD')),
  referral_source       text NOT NULL DEFAULT 'DIRECTO' CHECK (referral_source IN ('TRIAJE_S6','PLAN_S6','DIRECTO','INSTITUCION')),
  status                text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMPLETED','WITHDRAWN')),
  loved_one_engaged_on  date,
  enrolled_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, patient_id)
);

CREATE TABLE clinical_core.craft_attendance (
  enrollment_id  uuid NOT NULL REFERENCES clinical_core.craft_enrollments(id),
  session_no     smallint NOT NULL CHECK (session_no > 0),
  present        boolean NOT NULL,
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (enrollment_id, session_no)
);

/** ¿Lidera el contexto actual este grupo (o lo supervisa la dirección médica)? */
CREATE OR REPLACE FUNCTION clinical_core.can_manage_craft(p_group uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT platform.ctx_is('MEDICAL_DIRECTOR','SYSTEM') OR EXISTS (
    SELECT 1 FROM clinical_core.craft_groups g
    WHERE g.id = p_group AND g.facilitator_id = clinical_core.ctx_practitioner_id())
$$;

ALTER TABLE clinical_core.craft_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_core.craft_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_core.craft_attendance ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON clinical_core.craft_groups TO koinonos_app;
GRANT SELECT ON clinical_core.craft_enrollments, clinical_core.craft_attendance TO koinonos_app;

-- Catálogo de grupos: visible para clínicos y administración (sin participantes).
CREATE POLICY craft_groups_read ON clinical_core.craft_groups FOR SELECT
  USING (platform.ctx_is_clinician() OR platform.ctx_is('MEDICAL_DIRECTOR','ADMIN','SUPER_ADMIN','SYSTEM'));
CREATE POLICY craft_groups_insert ON clinical_core.craft_groups FOR INSERT
  WITH CHECK (platform.ctx_is('MEDICAL_DIRECTOR') OR facilitator_id = clinical_core.ctx_practitioner_id());
CREATE POLICY craft_groups_update ON clinical_core.craft_groups FOR UPDATE
  USING (clinical_core.can_manage_craft(id)) WITH CHECK (clinical_core.can_manage_craft(id));
CREATE POLICY craft_enroll_read ON clinical_core.craft_enrollments FOR SELECT
  USING (clinical_core.can_manage_craft(group_id) OR clinical_core.is_own_patient(patient_id));
CREATE POLICY craft_att_read ON clinical_core.craft_attendance FOR SELECT
  USING (EXISTS (SELECT 1 FROM clinical_core.craft_enrollments e WHERE e.id = enrollment_id
                 AND (clinical_core.can_manage_craft(e.group_id) OR clinical_core.is_own_patient(e.patient_id))));

/**
 * Inscribe a un familiar. Exige consentimiento vigente, cupo y grupo no
 * cerrado; agrega al facilitador al equipo de cuidado del familiar.
 */
CREATE OR REPLACE FUNCTION clinical_core.craft_enroll(p_group uuid, p_patient uuid, p_relation text, p_source text DEFAULT 'DIRECTO')
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE g clinical_core.craft_groups%ROWTYPE; v_id uuid;
BEGIN
  IF NOT clinical_core.can_manage_craft(p_group) THEN RAISE EXCEPTION 'CRAFT_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  SELECT * INTO g FROM clinical_core.craft_groups WHERE id = p_group FOR UPDATE;
  IF g.status = 'CLOSED' THEN RAISE EXCEPTION 'CRAFT_GROUP_CLOSED'; END IF;
  IF NOT clinical_core.has_valid_consent(p_patient) THEN RAISE EXCEPTION 'CONSENT_REQUIRED'; END IF;
  IF (SELECT count(*) FROM clinical_core.craft_enrollments WHERE group_id = p_group AND status = 'ACTIVE') >= g.capacity THEN
    RAISE EXCEPTION 'CRAFT_GROUP_FULL';
  END IF;
  INSERT INTO clinical_core.craft_enrollments (group_id, patient_id, relation, referral_source)
  VALUES (p_group, p_patient, p_relation, p_source) RETURNING id INTO v_id;
  INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead)
  VALUES (p_patient, g.facilitator_id, false)
  ON CONFLICT (patient_id, practitioner_id) DO UPDATE SET ended_at = NULL;
  PERFORM audit_core.append('CLINICAL', 'CRAFT_ENROLLED', 'craft_enrollments', v_id::text, NULL, NULL,
    jsonb_build_object('group', p_group, 'source', p_source));
  RETURN v_id;
END $$;

/**
 * El familiar (o su representante) se inscribe desde el portal en un grupo
 * abierto. Mismas reglas que craft_enroll; el origen queda como TRIAJE_S6 si
 * su último triaje lo derivó a la ruta de adicciones.
 */
CREATE OR REPLACE FUNCTION clinical_core.craft_join(p_group uuid, p_patient uuid, p_relation text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE g clinical_core.craft_groups%ROWTYPE; v_id uuid; v_source text;
BEGIN
  IF NOT clinical_core.is_own_patient(p_patient) THEN RAISE EXCEPTION 'CRAFT_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  SELECT * INTO g FROM clinical_core.craft_groups WHERE id = p_group FOR UPDATE;
  IF NOT FOUND OR g.status = 'CLOSED' THEN RAISE EXCEPTION 'CRAFT_GROUP_CLOSED'; END IF;
  IF NOT clinical_core.has_valid_consent(p_patient) THEN RAISE EXCEPTION 'CONSENT_REQUIRED'; END IF;
  IF (SELECT count(*) FROM clinical_core.craft_enrollments WHERE group_id = p_group AND status = 'ACTIVE') >= g.capacity THEN
    RAISE EXCEPTION 'CRAFT_GROUP_FULL';
  END IF;
  v_source := CASE WHEN (SELECT t.outcome::text FROM clinical_core.triage_sessions t WHERE t.patient_id = p_patient
                          ORDER BY t.completed_at DESC NULLS LAST LIMIT 1) = 'ADDICTION_S6' THEN 'TRIAJE_S6' ELSE 'DIRECTO' END;
  INSERT INTO clinical_core.craft_enrollments (group_id, patient_id, relation, referral_source)
  VALUES (p_group, p_patient, p_relation, v_source) RETURNING id INTO v_id;
  INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead)
  VALUES (p_patient, g.facilitator_id, false)
  ON CONFLICT (patient_id, practitioner_id) DO UPDATE SET ended_at = NULL;
  PERFORM audit_core.append('CLINICAL', 'CRAFT_JOINED', 'craft_enrollments', v_id::text, NULL, NULL, jsonb_build_object('group', p_group));
  RETURN v_id;
END $$;

/** Grupos abiertos con cupo, para el portal (sin participantes). */
CREATE OR REPLACE FUNCTION clinical_core.craft_open_groups()
RETURNS TABLE(id uuid, title text, starts_on date, sessions_planned int, modality text, seats_left int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
  SELECT g.id, g.title, g.starts_on, g.sessions_planned::int, g.modality,
         (g.capacity - (SELECT count(*) FROM clinical_core.craft_enrollments e WHERE e.group_id = g.id AND e.status = 'ACTIVE'))::int
  FROM clinical_core.craft_groups g
  WHERE g.status <> 'CLOSED'
  ORDER BY g.starts_on
$$;

/** Registra la asistencia de una sesión del grupo (todas las personas activas). */
CREATE OR REPLACE FUNCTION clinical_core.craft_record_session(p_group uuid, p_session int, p_present uuid[])
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE g clinical_core.craft_groups%ROWTYPE; n int;
BEGIN
  IF NOT clinical_core.can_manage_craft(p_group) THEN RAISE EXCEPTION 'CRAFT_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  SELECT * INTO g FROM clinical_core.craft_groups WHERE id = p_group;
  IF p_session NOT BETWEEN 1 AND g.sessions_planned THEN RAISE EXCEPTION 'CRAFT_SESSION_RANGE'; END IF;
  IF g.status = 'CLOSED' THEN RAISE EXCEPTION 'CRAFT_GROUP_CLOSED'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(coalesce(p_present, '{}')) x
             WHERE NOT EXISTS (SELECT 1 FROM clinical_core.craft_enrollments e WHERE e.id = x AND e.group_id = p_group AND e.status = 'ACTIVE')) THEN
    RAISE EXCEPTION 'CRAFT_ENROLLMENT_INVALID';
  END IF;
  INSERT INTO clinical_core.craft_attendance (enrollment_id, session_no, present)
  SELECT e.id, p_session, e.id = ANY(coalesce(p_present, '{}'))
  FROM clinical_core.craft_enrollments e WHERE e.group_id = p_group AND e.status = 'ACTIVE'
  ON CONFLICT (enrollment_id, session_no) DO UPDATE SET present = EXCLUDED.present, recorded_at = now();
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE clinical_core.craft_groups SET status = 'RUNNING' WHERE id = p_group AND status = 'OPEN';
  PERFORM audit_core.append('CLINICAL', 'CRAFT_SESSION_RECORDED', 'craft_groups', p_group::text, NULL, NULL,
    jsonb_build_object('session', p_session, 'present', coalesce(array_length(p_present, 1), 0)));
  RETURN n;
END $$;

/** Cambia el estado de una inscripción o registra que el ser querido inició tratamiento. */
CREATE OR REPLACE FUNCTION clinical_core.craft_update_enrollment(p_enrollment uuid, p_status text, p_engaged_on date)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE e clinical_core.craft_enrollments%ROWTYPE;
BEGIN
  SELECT * INTO e FROM clinical_core.craft_enrollments WHERE id = p_enrollment;
  IF NOT FOUND OR NOT clinical_core.can_manage_craft(e.group_id) THEN RAISE EXCEPTION 'CRAFT_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('ACTIVE','COMPLETED','WITHDRAWN') THEN RAISE EXCEPTION 'CRAFT_STATUS_INVALID'; END IF;
  IF p_engaged_on IS NOT NULL AND (p_engaged_on < e.enrolled_at::date OR p_engaged_on > (now() AT TIME ZONE 'America/Santiago')::date) THEN
    RAISE EXCEPTION 'CRAFT_ENGAGED_DATE';
  END IF;
  UPDATE clinical_core.craft_enrollments
     SET status = p_status, loved_one_engaged_on = coalesce(p_engaged_on, loved_one_engaged_on)
   WHERE id = p_enrollment;
  PERFORM audit_core.append('CLINICAL', 'CRAFT_ENROLLMENT_UPDATED', 'craft_enrollments', p_enrollment::text, NULL, NULL,
    jsonb_build_object('status', p_status, 'engaged', p_engaged_on IS NOT NULL));
END $$;

/** Indicadores del grupo: asistencia y tasa de ingreso a tratamiento del ser querido. */
CREATE OR REPLACE FUNCTION clinical_core.craft_group_summary(p_group uuid)
RETURNS TABLE(enrolled int, active int, sessions_held int, attendance_pct numeric, engaged int, engagement_pct numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
BEGIN
  IF NOT (clinical_core.can_manage_craft(p_group) OR platform.ctx_is('ADMIN','SUPER_ADMIN')) THEN
    RAISE EXCEPTION 'CRAFT_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT count(*)::int,
         count(*) FILTER (WHERE e.status = 'ACTIVE')::int,
         (SELECT count(DISTINCT a.session_no)::int FROM clinical_core.craft_attendance a JOIN clinical_core.craft_enrollments x ON x.id = a.enrollment_id WHERE x.group_id = p_group),
         (SELECT round(100.0 * avg(a.present::int), 1) FROM clinical_core.craft_attendance a JOIN clinical_core.craft_enrollments x ON x.id = a.enrollment_id WHERE x.group_id = p_group),
         count(*) FILTER (WHERE e.loved_one_engaged_on IS NOT NULL)::int,
         CASE WHEN count(*) = 0 THEN NULL ELSE round(100.0 * count(*) FILTER (WHERE e.loved_one_engaged_on IS NOT NULL) / count(*), 1) END
  FROM clinical_core.craft_enrollments e WHERE e.group_id = p_group AND e.status <> 'WITHDRAWN';
END $$;

REVOKE EXECUTE ON FUNCTION clinical_core.craft_join(uuid, uuid, text), clinical_core.craft_open_groups(), clinical_core.craft_enroll(uuid, uuid, text, text), clinical_core.craft_record_session(uuid, int, uuid[]),
  clinical_core.craft_update_enrollment(uuid, text, date), clinical_core.craft_group_summary(uuid), clinical_core.can_manage_craft(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.craft_join(uuid, uuid, text), clinical_core.craft_open_groups(), clinical_core.craft_enroll(uuid, uuid, text, text), clinical_core.craft_record_session(uuid, int, uuid[]),
  clinical_core.craft_update_enrollment(uuid, text, date), clinical_core.craft_group_summary(uuid), clinical_core.can_manage_craft(uuid) TO koinonos_app;

-- =================================================== #4 Retorno al Trabajo

CREATE TABLE clinical_core.rtw_cases (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id              uuid NOT NULL REFERENCES clinical_core.patients(id),
  employer_org_id         uuid REFERENCES platform.organizations(id),
  lead_practitioner_id    uuid NOT NULL REFERENCES clinical_core.practitioners(id),
  started_on              date NOT NULL,
  ends_on                 date NOT NULL DEFAULT CURRENT_DATE, -- lo fija el trigger: inicio + 55 días
  price_clp               int NOT NULL DEFAULT 585000 CHECK (price_clp > 0),
  employer_share_consent  boolean NOT NULL DEFAULT false,
  status                  text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','INTERVENTION_DONE','COMPLETED','CANCELLED')),
  cancelled_reason        text CHECK (cancelled_reason IS NULL OR length(cancelled_reason) <= 300),
  created_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  CONSTRAINT rtw_consent_needs_employer CHECK (NOT employer_share_consent OR employer_org_id IS NOT NULL)
);
CREATE UNIQUE INDEX rtw_one_open_case ON clinical_core.rtw_cases (patient_id) WHERE status IN ('OPEN','INTERVENTION_DONE');

CREATE TABLE clinical_core.rtw_milestones (
  case_id         uuid NOT NULL REFERENCES clinical_core.rtw_cases(id),
  kind            text NOT NULL CHECK (kind IN ('READINESS','PSYCHOTHERAPY','TRIPARTITE','FOLLOWUP_30','FOLLOWUP_60')),
  seq             smallint NOT NULL CHECK (seq > 0),
  due_on          date NOT NULL,
  done_on         date,
  appointment_id  uuid REFERENCES clinical_core.appointments(id),
  PRIMARY KEY (case_id, kind, seq)
);

/** Fechas del protocolo: semana 1 preparación, semanas 2–7 psicoterapia, tripartitas en semanas 3 y 7. */
CREATE OR REPLACE FUNCTION clinical_core.rtw_case_setup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.ends_on := NEW.started_on + 55;
    NEW.created_by := platform.ctx_user_id();
    NEW.status := 'OPEN';
    RETURN NEW;
  END IF;
  IF NEW.patient_id <> OLD.patient_id OR NEW.started_on <> OLD.started_on OR NEW.ends_on <> OLD.ends_on OR NEW.price_clp <> OLD.price_clp THEN
    RAISE EXCEPTION 'RTW_IMMUTABLE_FIELDS';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rtw_case_setup BEFORE INSERT OR UPDATE ON clinical_core.rtw_cases
  FOR EACH ROW EXECUTE FUNCTION clinical_core.rtw_case_setup();

CREATE OR REPLACE FUNCTION clinical_core.rtw_milestones_seed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
BEGIN
  INSERT INTO clinical_core.rtw_milestones (case_id, kind, seq, due_on) VALUES (NEW.id, 'READINESS', 1, NEW.started_on + 6);
  INSERT INTO clinical_core.rtw_milestones (case_id, kind, seq, due_on)
  SELECT NEW.id, 'PSYCHOTHERAPY', k, NEW.started_on + 7 * k + 6 FROM generate_series(1, 6) k;
  INSERT INTO clinical_core.rtw_milestones (case_id, kind, seq, due_on) VALUES
    (NEW.id, 'TRIPARTITE', 1, NEW.started_on + 20),
    (NEW.id, 'TRIPARTITE', 2, NEW.started_on + 48),
    (NEW.id, 'FOLLOWUP_30', 1, NEW.ends_on + 30),
    (NEW.id, 'FOLLOWUP_60', 1, NEW.ends_on + 60);
  RETURN NULL;
END $$;
CREATE TRIGGER rtw_milestones_seed AFTER INSERT ON clinical_core.rtw_cases
  FOR EACH ROW EXECUTE FUNCTION clinical_core.rtw_milestones_seed();

ALTER TABLE clinical_core.rtw_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_core.rtw_milestones ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON clinical_core.rtw_cases TO koinonos_app;
GRANT UPDATE (employer_share_consent, employer_org_id) ON clinical_core.rtw_cases TO koinonos_app;
GRANT SELECT ON clinical_core.rtw_milestones TO koinonos_app;
CREATE POLICY rtw_read ON clinical_core.rtw_cases FOR SELECT
  USING (clinical_core.can_read_clinical(patient_id) OR clinical_core.is_own_patient(patient_id));
CREATE POLICY rtw_insert ON clinical_core.rtw_cases FOR INSERT
  WITH CHECK (clinical_core.can_read_clinical(patient_id) AND platform.ctx_is('PSYCHOLOGIST','PSYCHIATRIST','MEV_PHYSICIAN','MEDICAL_DIRECTOR'));
-- El consentimiento para informar al empleador lo registra el equipo tratante.
CREATE POLICY rtw_consent ON clinical_core.rtw_cases FOR UPDATE
  USING (clinical_core.can_read_clinical(patient_id)) WITH CHECK (clinical_core.can_read_clinical(patient_id));
CREATE POLICY rtw_ms_read ON clinical_core.rtw_milestones FOR SELECT
  USING (EXISTS (SELECT 1 FROM clinical_core.rtw_cases c WHERE c.id = case_id
                 AND (clinical_core.can_read_clinical(c.patient_id) OR clinical_core.is_own_patient(c.patient_id))));

/**
 * Marca un hito como realizado. Orden: la evaluación de preparación va
 * primero; las tripartitas exigen consentimiento para informar al empleador;
 * los seguimientos se registran después de completar la intervención.
 */
CREATE OR REPLACE FUNCTION clinical_core.rtw_complete_milestone(p_case uuid, p_kind text, p_seq int, p_appointment uuid DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE
  c clinical_core.rtw_cases%ROWTYPE; m clinical_core.rtw_milestones%ROWTYPE; a clinical_core.appointments%ROWTYPE;
  v_today date := (now() AT TIME ZONE 'America/Santiago')::date;
BEGIN
  SELECT * INTO c FROM clinical_core.rtw_cases WHERE id = p_case FOR UPDATE;
  IF NOT FOUND OR NOT clinical_core.can_read_clinical(c.patient_id) OR platform.ctx_is('SYSTEM') THEN
    RAISE EXCEPTION 'RTW_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF c.status IN ('COMPLETED','CANCELLED') THEN RAISE EXCEPTION 'RTW_CASE_CLOSED'; END IF;
  SELECT * INTO m FROM clinical_core.rtw_milestones WHERE case_id = p_case AND kind = p_kind AND seq = p_seq;
  IF NOT FOUND THEN RAISE EXCEPTION 'RTW_MILESTONE_NOT_FOUND'; END IF;
  IF m.done_on IS NOT NULL THEN RAISE EXCEPTION 'RTW_MILESTONE_DONE'; END IF;
  IF p_kind <> 'READINESS' AND EXISTS (SELECT 1 FROM clinical_core.rtw_milestones WHERE case_id = p_case AND kind = 'READINESS' AND done_on IS NULL) THEN
    RAISE EXCEPTION 'RTW_READINESS_FIRST';
  END IF;
  IF p_kind = 'TRIPARTITE' AND NOT c.employer_share_consent THEN RAISE EXCEPTION 'RTW_EMPLOYER_CONSENT_REQUIRED'; END IF;
  IF p_kind IN ('FOLLOWUP_30','FOLLOWUP_60') AND c.status <> 'INTERVENTION_DONE' THEN RAISE EXCEPTION 'RTW_FOLLOWUP_EARLY'; END IF;
  IF p_appointment IS NOT NULL THEN
    SELECT * INTO a FROM clinical_core.appointments WHERE id = p_appointment;
    IF NOT FOUND OR a.patient_id <> c.patient_id OR a.status <> 'COMPLETED' THEN RAISE EXCEPTION 'RTW_APPOINTMENT_INVALID'; END IF;
    IF (p_kind = 'READINESS' AND a.service_kind NOT IN ('PSYCHIATRY','MEV_INDIVIDUAL'))
       OR (p_kind = 'PSYCHOTHERAPY' AND a.service_kind <> 'PSYCHOTHERAPY')
       OR (p_kind = 'TRIPARTITE' AND a.service_kind <> 'TRIPARTITE_RTW') THEN
      RAISE EXCEPTION 'RTW_APPOINTMENT_KIND';
    END IF;
  END IF;

  UPDATE clinical_core.rtw_milestones SET done_on = v_today, appointment_id = p_appointment
   WHERE case_id = p_case AND kind = p_kind AND seq = p_seq;

  IF NOT EXISTS (SELECT 1 FROM clinical_core.rtw_milestones WHERE case_id = p_case AND kind IN ('READINESS','PSYCHOTHERAPY','TRIPARTITE') AND done_on IS NULL) THEN
    c.status := CASE WHEN EXISTS (SELECT 1 FROM clinical_core.rtw_milestones WHERE case_id = p_case AND done_on IS NULL) THEN 'INTERVENTION_DONE' ELSE 'COMPLETED' END;
    UPDATE clinical_core.rtw_cases SET status = c.status WHERE id = p_case;
  END IF;
  PERFORM audit_core.append('CLINICAL', 'RTW_MILESTONE_DONE', 'rtw_cases', p_case::text, NULL, NULL,
    jsonb_build_object('kind', p_kind, 'seq', p_seq, 'late', v_today > m.due_on));
  RETURN c.status;
END $$;

CREATE OR REPLACE FUNCTION clinical_core.rtw_cancel(p_case uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE c clinical_core.rtw_cases%ROWTYPE;
BEGIN
  SELECT * INTO c FROM clinical_core.rtw_cases WHERE id = p_case FOR UPDATE;
  IF NOT FOUND OR NOT clinical_core.can_read_clinical(c.patient_id) THEN RAISE EXCEPTION 'RTW_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF c.status IN ('COMPLETED','CANCELLED') THEN RAISE EXCEPTION 'RTW_CASE_CLOSED'; END IF;
  IF length(coalesce(trim(p_reason), '')) < 3 THEN RAISE EXCEPTION 'RTW_REASON_REQUIRED'; END IF;
  UPDATE clinical_core.rtw_cases SET status = 'CANCELLED', cancelled_reason = left(trim(p_reason), 300) WHERE id = p_case;
  PERFORM audit_core.append('CLINICAL', 'RTW_CANCELLED', 'rtw_cases', p_case::text, NULL, NULL, '{}'::jsonb);
END $$;

/**
 * Vista del empleador (administración del cliente): solo casos con
 * consentimiento, con referencia corta, fechas y avance. Sin nombre, RUT,
 * diagnóstico ni contenido clínico.
 */
CREATE OR REPLACE FUNCTION clinical_core.rtw_employer_view(p_org uuid)
RETURNS TABLE(case_ref text, started_on date, ends_on date, status text, core_done int, core_total int,
              next_tripartite date, followup_30_done boolean, followup_60_done boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
BEGIN
  IF NOT (platform.ctx_is('ADMIN','SUPER_ADMIN') OR (platform.ctx_is('ORG_CLIENT_ADMIN') AND EXISTS (
      SELECT 1 FROM platform.user_roles ur WHERE ur.user_id = platform.ctx_user_id() AND ur.role = 'ORG_CLIENT_ADMIN'
        AND ur.organization_id = p_org AND ur.revoked_at IS NULL))) THEN
    RAISE EXCEPTION 'RTW_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT 'RT-' || upper(left(replace(c.id::text, '-', ''), 6)), c.started_on, c.ends_on, c.status,
         (SELECT count(*)::int FROM clinical_core.rtw_milestones m WHERE m.case_id = c.id AND m.kind IN ('READINESS','PSYCHOTHERAPY','TRIPARTITE') AND m.done_on IS NOT NULL),
         9,
         (SELECT min(m.due_on) FROM clinical_core.rtw_milestones m WHERE m.case_id = c.id AND m.kind = 'TRIPARTITE' AND m.done_on IS NULL),
         EXISTS (SELECT 1 FROM clinical_core.rtw_milestones m WHERE m.case_id = c.id AND m.kind = 'FOLLOWUP_30' AND m.done_on IS NOT NULL),
         EXISTS (SELECT 1 FROM clinical_core.rtw_milestones m WHERE m.case_id = c.id AND m.kind = 'FOLLOWUP_60' AND m.done_on IS NOT NULL)
  FROM clinical_core.rtw_cases c
  WHERE c.employer_org_id = p_org AND c.employer_share_consent
  ORDER BY c.started_on DESC;
END $$;

/** Facturación: casos iniciados en el período por empleador, sin identidad. */
CREATE OR REPLACE FUNCTION clinical_core.rtw_billing_summary(p_from date, p_to date)
RETURNS TABLE(employer_org_id uuid, cases int, amount_clp bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN','FINANCE','SYSTEM') THEN RAISE EXCEPTION 'RTW_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT c.employer_org_id, count(*)::int, sum(c.price_clp)::bigint
  FROM clinical_core.rtw_cases c
  WHERE c.started_on BETWEEN p_from AND p_to AND c.status <> 'CANCELLED'
  GROUP BY c.employer_org_id;
END $$;

REVOKE EXECUTE ON FUNCTION clinical_core.rtw_complete_milestone(uuid, text, int, uuid), clinical_core.rtw_cancel(uuid, text),
  clinical_core.rtw_employer_view(uuid), clinical_core.rtw_billing_summary(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.rtw_complete_milestone(uuid, text, int, uuid), clinical_core.rtw_cancel(uuid, text),
  clinical_core.rtw_employer_view(uuid), clinical_core.rtw_billing_summary(date, date) TO koinonos_app;

-- ===================================================== #6 Crisis y Duelo

CREATE TABLE clinical_core.crisis_retainers (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id         uuid NOT NULL REFERENCES platform.organizations(id),
  valid_from              date NOT NULL,
  valid_until             date NOT NULL,
  fee_uf                  numeric(6,2) NOT NULL DEFAULT 25 CHECK (fee_uf > 0),
  included_interventions  smallint NOT NULL DEFAULT 2 CHECK (included_interventions >= 0),
  created_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  CHECK (valid_until > valid_from)
);

CREATE TABLE clinical_core.crisis_activations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       uuid NOT NULL REFERENCES platform.organizations(id),
  retainer_id           uuid REFERENCES clinical_core.crisis_retainers(id),
  kind                  text NOT NULL CHECK (kind IN ('BRIEF_CONTAINMENT','COMPLEX_DEPLOYMENT')),
  event_type            text NOT NULL CHECK (event_type IN ('FALLECIMIENTO','CONDUCTA_SUICIDA','AGRESION','EVENTO_TRAUMATICO','OTRO')),
  sites                 text[] NOT NULL DEFAULT '{}',
  summary               text NOT NULL CHECK (length(summary) BETWEEN 10 AND 1000),
  requested_at          timestamptz NOT NULL DEFAULT now(),
  requested_by          uuid,
  sla_due_at            timestamptz NOT NULL,
  first_response_at     timestamptz,
  lead_practitioner_id  uuid REFERENCES clinical_core.practitioners(id),
  closed_at             timestamptz,
  followup_due_on       date,
  followup_done_on      date,
  billable_uf           numeric(6,2),
  billing_note          text NOT NULL DEFAULT '',
  sla_incident_logged   boolean NOT NULL DEFAULT false,
  CONSTRAINT crisis_no_rut CHECK (NOT education.looks_like_rut(summary)),
  CONSTRAINT crisis_closed_after CHECK (closed_at IS NULL OR (first_response_at IS NOT NULL AND closed_at >= first_response_at))
);
CREATE INDEX crisis_open_idx ON clinical_core.crisis_activations (sla_due_at) WHERE first_response_at IS NULL;

/** ¿Administra el contexto actual esta organización cliente? */
CREATE OR REPLACE FUNCTION platform.ctx_is_org_admin(p_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT platform.ctx_is('ORG_CLIENT_ADMIN') AND EXISTS (
    SELECT 1 FROM platform.user_roles ur
    WHERE ur.user_id = platform.ctx_user_id() AND ur.role = 'ORG_CLIENT_ADMIN'
      AND ur.organization_id = p_org AND ur.revoked_at IS NULL)
$$;
GRANT EXECUTE ON FUNCTION platform.ctx_is_org_admin(uuid) TO koinonos_app;

ALTER TABLE clinical_core.crisis_retainers ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_core.crisis_activations ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON clinical_core.crisis_retainers TO koinonos_app;
GRANT SELECT ON clinical_core.crisis_activations TO koinonos_app;
CREATE POLICY retainer_read ON clinical_core.crisis_retainers FOR SELECT
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN','FINANCE','MEDICAL_DIRECTOR','SYSTEM') OR platform.ctx_is_org_admin(organization_id));
CREATE POLICY retainer_insert ON clinical_core.crisis_retainers FOR INSERT
  WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN'));
CREATE POLICY crisis_read ON clinical_core.crisis_activations FOR SELECT
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN','FINANCE','MEDICAL_DIRECTOR','SYSTEM') OR platform.ctx_is_clinician()
         OR platform.ctx_is_org_admin(organization_id));

CREATE OR REPLACE FUNCTION clinical_core.retainer_no_overlap() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.created_by := platform.ctx_user_id();
  IF EXISTS (SELECT 1 FROM clinical_core.crisis_retainers r WHERE r.organization_id = NEW.organization_id AND r.id <> NEW.id
             AND daterange(r.valid_from, r.valid_until, '[]') && daterange(NEW.valid_from, NEW.valid_until, '[]')) THEN
    RAISE EXCEPTION 'CRISIS_RETAINER_OVERLAP';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER retainer_no_overlap BEFORE INSERT ON clinical_core.crisis_retainers
  FOR EACH ROW EXECUTE FUNCTION clinical_core.retainer_no_overlap();

/** Precio de una activación según el retainer vigente (UF; NULL = por cotizar). */
CREATE OR REPLACE FUNCTION clinical_core.crisis_pricing(p_org uuid, p_kind text, p_at timestamptz, p_exclude uuid DEFAULT NULL)
RETURNS TABLE(retainer_id uuid, billable_uf numeric, note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
DECLARE r clinical_core.crisis_retainers%ROWTYPE; v_used int;
BEGIN
  SELECT * INTO r FROM clinical_core.crisis_retainers x
   WHERE x.organization_id = p_org AND (p_at AT TIME ZONE 'America/Santiago')::date BETWEEN x.valid_from AND x.valid_until;
  IF p_kind = 'COMPLEX_DEPLOYMENT' THEN
    RETURN QUERY SELECT r.id, 60.00::numeric, 'Despliegue de intervención compleja: 60 UF por evento.';
    RETURN;
  END IF;
  IF r.id IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, NULL::numeric, 'Sin retainer vigente: contención breve por cotizar.';
    RETURN;
  END IF;
  SELECT count(*) INTO v_used FROM clinical_core.crisis_activations a
   WHERE a.retainer_id = r.id AND a.kind = 'BRIEF_CONTAINMENT' AND a.id IS DISTINCT FROM p_exclude;
  IF v_used < r.included_interventions THEN
    RETURN QUERY SELECT r.id, 0.00::numeric, format('Incluida en el retainer (%s de %s).', v_used + 1, r.included_interventions);
  ELSE
    RETURN QUERY SELECT r.id, NULL::numeric, format('Excede las %s contenciones incluidas en el retainer: por cotizar.', r.included_interventions);
  END IF;
END $$;

/** Solicitud de activación: la administración del cliente o de Koinonos. */
CREATE OR REPLACE FUNCTION clinical_core.request_crisis_activation(p_org uuid, p_kind text, p_event text, p_sites text[], p_summary text)
RETURNS TABLE(activation_id uuid, sla_due_at timestamptz, billable_uf numeric, billing_note text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE v_id uuid; v_due timestamptz := platform.add_business_hours(now(), 24); p record;
BEGIN
  IF NOT (platform.ctx_is('ADMIN','SUPER_ADMIN','MEDICAL_DIRECTOR') OR platform.ctx_is_org_admin(p_org)) THEN
    RAISE EXCEPTION 'CRISIS_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO p FROM clinical_core.crisis_pricing(p_org, p_kind, now());
  INSERT INTO clinical_core.crisis_activations (organization_id, retainer_id, kind, event_type, sites, summary, requested_by, sla_due_at, billable_uf, billing_note)
  VALUES (p_org, p.retainer_id, p_kind, p_event, coalesce(p_sites, '{}'), trim(p_summary), platform.ctx_user_id(), v_due, p.billable_uf, p.note)
  RETURNING id INTO v_id;
  PERFORM audit_core.append('CLINICAL', 'CRISIS_REQUESTED', 'crisis_activations', v_id::text, NULL, NULL,
    jsonb_build_object('kind', p_kind, 'event', p_event, 'sla_due_at', v_due));
  RETURN QUERY SELECT v_id, v_due, p.billable_uf, p.note::text;
END $$;

/**
 * Avance de una activación (equipo Koinonos):
 *   RESPOND     primer contacto clínico (cumple o no el SLA)
 *   RECLASSIFY  cambia breve ↔ complejo antes del cierre (recalcula precio)
 *   CLOSE       cierre de la intervención; fija el seguimiento a 30 días
 *   FOLLOWUP    seguimiento realizado
 */
CREATE OR REPLACE FUNCTION clinical_core.crisis_advance(p_id uuid, p_action text, p_kind text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE a clinical_core.crisis_activations%ROWTYPE; p record; v_pr uuid := clinical_core.ctx_practitioner_id();
BEGIN
  IF NOT (platform.ctx_is('ADMIN','SUPER_ADMIN','MEDICAL_DIRECTOR') OR (platform.ctx_is_clinician() AND v_pr IS NOT NULL)) THEN
    RAISE EXCEPTION 'CRISIS_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO a FROM clinical_core.crisis_activations WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRISIS_NOT_FOUND'; END IF;
  CASE p_action
    WHEN 'RESPOND' THEN
      IF a.first_response_at IS NOT NULL THEN RAISE EXCEPTION 'CRISIS_ALREADY_RESPONDED'; END IF;
      UPDATE clinical_core.crisis_activations SET first_response_at = now(), lead_practitioner_id = coalesce(v_pr, lead_practitioner_id) WHERE id = p_id;
    WHEN 'RECLASSIFY' THEN
      IF a.closed_at IS NOT NULL THEN RAISE EXCEPTION 'CRISIS_CLOSED'; END IF;
      IF p_kind IS NULL OR p_kind = a.kind THEN RAISE EXCEPTION 'CRISIS_KIND_UNCHANGED'; END IF;
      IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN','MEDICAL_DIRECTOR') THEN RAISE EXCEPTION 'CRISIS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
      SELECT * INTO p FROM clinical_core.crisis_pricing(a.organization_id, p_kind, a.requested_at, a.id);
      UPDATE clinical_core.crisis_activations SET kind = p_kind, retainer_id = p.retainer_id, billable_uf = p.billable_uf, billing_note = p.note WHERE id = p_id;
    WHEN 'CLOSE' THEN
      IF a.first_response_at IS NULL THEN RAISE EXCEPTION 'CRISIS_NOT_RESPONDED'; END IF;
      IF a.closed_at IS NOT NULL THEN RAISE EXCEPTION 'CRISIS_CLOSED'; END IF;
      UPDATE clinical_core.crisis_activations
         SET closed_at = now(), followup_due_on = (now() AT TIME ZONE 'America/Santiago')::date + 30 WHERE id = p_id;
    WHEN 'FOLLOWUP' THEN
      IF a.closed_at IS NULL THEN RAISE EXCEPTION 'CRISIS_NOT_CLOSED'; END IF;
      IF a.followup_done_on IS NOT NULL THEN RAISE EXCEPTION 'CRISIS_FOLLOWUP_DONE'; END IF;
      UPDATE clinical_core.crisis_activations SET followup_done_on = (now() AT TIME ZONE 'America/Santiago')::date WHERE id = p_id;
    ELSE RAISE EXCEPTION 'CRISIS_ACTION_INVALID';
  END CASE;
  PERFORM audit_core.append('CLINICAL', 'CRISIS_' || p_action, 'crisis_activations', p_id::text, NULL, NULL,
    jsonb_build_object('kind', coalesce(p_kind, a.kind)));
END $$;

/** Tarea programada: registra incidentes por SLA vencido sin primer contacto. */
CREATE OR REPLACE FUNCTION clinical_core.flag_crisis_sla_breaches() RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE n int;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  WITH late AS (
    UPDATE clinical_core.crisis_activations SET sla_incident_logged = true
     WHERE first_response_at IS NULL AND sla_due_at < now() AND NOT sla_incident_logged
    RETURNING id, sla_due_at
  )
  INSERT INTO platform.ops_incidents (kind, ref_id, detail)
  SELECT 'CRISIS_SLA_BREACH', id, 'Activación de crisis sin primer contacto; venció ' || to_char(sla_due_at AT TIME ZONE 'America/Santiago', 'DD-MM-YYYY HH24:MI')
  FROM late;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

REVOKE EXECUTE ON FUNCTION clinical_core.crisis_pricing(uuid, text, timestamptz, uuid), clinical_core.request_crisis_activation(uuid, text, text, text[], text),
  clinical_core.crisis_advance(uuid, text, text), clinical_core.flag_crisis_sla_breaches() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.request_crisis_activation(uuid, text, text, text[], text),
  clinical_core.crisis_advance(uuid, text, text), clinical_core.flag_crisis_sla_breaches() TO koinonos_app;

-- ================================================= #3 Contratos UnACh/CALA

CREATE TABLE billing.institutional_contracts (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       uuid NOT NULL REFERENCES platform.organizations(id),
  kind                  text NOT NULL CHECK (kind IN ('PLAN_BASE','COMBO')),
  annual_clp            int NOT NULL CHECK (annual_clp > 0),
  installments          smallint NOT NULL DEFAULT 12 CHECK (installments BETWEEN 1 AND 12),
  -- Número público de la bolsa anónima (org_anonymous no admite FK cruzadas).
  bag_public_number     int,
  rtw_cases_included    smallint NOT NULL DEFAULT 0 CHECK (rtw_cases_included >= 0),
  crisis_retainer_id    uuid REFERENCES clinical_core.crisis_retainers(id),
  valid_from            date NOT NULL,
  valid_until           date NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  CHECK (valid_until > valid_from),
  CONSTRAINT combo_parts CHECK (kind = 'PLAN_BASE' OR (rtw_cases_included > 0 AND crisis_retainer_id IS NOT NULL))
);
ALTER TABLE billing.institutional_contracts ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON billing.institutional_contracts TO koinonos_app;
CREATE POLICY inst_contract_read ON billing.institutional_contracts FOR SELECT
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN','FINANCE','SYSTEM') OR platform.ctx_is_org_admin(organization_id));
CREATE POLICY inst_contract_insert ON billing.institutional_contracts FOR INSERT
  WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN'));
CREATE OR REPLACE FUNCTION billing.inst_contract_stamp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.created_by := platform.ctx_user_id(); RETURN NEW; END $$;
CREATE TRIGGER inst_contract_stamp BEFORE INSERT ON billing.institutional_contracts
  FOR EACH ROW EXECUTE FUNCTION billing.inst_contract_stamp();
