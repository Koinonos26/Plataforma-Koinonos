-- =============================================================================
-- Fase 4 · Portal C: colegios MTSS (Ley TEA y Ley 21.809, como etiqueta normativa)
--
--   1. Segmento del colegio calculado desde la matrícula (< 300 = Pequeño).
--   2. Tamizaje Dual-Factor por curso: lo registra el equipo Koinonos; el
--      colegio lo ve solo mediante screening_report(), con k-anonimato n ≥ 5.
--   3. CICO Internalizante: seguimiento diario por código interno del
--      estudiante (nunca RUT).
--   4. Gestor de los 4 protocolos con plazos 24 h / 48 h / 10 días, pasos en
--      orden, bitácora inmutable y marca de atraso por proceso programado.
--   5. Derivación Fast-Track Tramo 3: el colegio emite un código; el triaje lo
--      canjea. El colegio solo ve el estado.
--   6. Carpeta mensual PME/SEP: documento JSON con SHA-256, sin datos de
--      estudiantes.
-- Toda acción relevante queda en audit_core con módulo EDUCATION.
-- =============================================================================

-- ---------------------------------------------------------------- utilidades

/** Rechaza textos que parezcan un RUT (el colegio usa su propio código interno). */
CREATE OR REPLACE FUNCTION education.looks_like_rut(p text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(p ~ '\m\d{1,2}\.?\d{3}\.?\d{3}\s*-\s*[0-9kK]\M', false)
$$;

/** ¿La persona en sesión es coordinadora vigente de este colegio? */
CREATE OR REPLACE FUNCTION education.is_school_coord(p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, education, platform AS $$
  SELECT platform.ctx_is('SCHOOL_COORD') AND EXISTS (
    SELECT 1 FROM education.schools s
    JOIN platform.user_roles ur ON ur.organization_id = s.organization_id
    WHERE s.id = p_school AND ur.user_id = platform.ctx_user_id()
      AND ur.role = 'SCHOOL_COORD' AND ur.revoked_at IS NULL)
$$;
GRANT EXECUTE ON FUNCTION education.is_school_coord(uuid) TO koinonos_app;

-- ---------------------------------------------------------------- 1. colegio

CREATE OR REPLACE FUNCTION education.set_school_segment() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Umbral de education.segmentThresholdStudents (koinonos.config.ts).
  NEW.segment := CASE WHEN NEW.student_count < 300 THEN 'SMALL' ELSE 'STANDARD' END;
  RETURN NEW;
END $$;
CREATE TRIGGER school_segment BEFORE INSERT OR UPDATE OF student_count ON education.schools
  FOR EACH ROW EXECUTE FUNCTION education.set_school_segment();
ALTER TABLE education.schools
  ADD CONSTRAINT school_student_count CHECK (student_count > 0),
  ADD CONSTRAINT school_rbd CHECK (rbd ~ '^\d{1,6}(-\d)?$');

-- ---------------------------------------------------------------- 2. tamizaje

ALTER TABLE education.screening_aggregates
  ADD COLUMN cycle text NOT NULL DEFAULT 'BASICA_2'
    CHECK (cycle IN ('PARVULARIA','BASICA_1','BASICA_2','MEDIA')),
  ADD COLUMN entered_by uuid REFERENCES platform.users(id),
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT screening_cut CHECK (cut IN (1, 2)),
  ADD CONSTRAINT screening_year CHECK (year BETWEEN 2024 AND 2100),
  ADD CONSTRAINT screening_nonneg CHECK (respondents >= 0 AND complete_mental_health >= 0 AND vulnerable >= 0
    AND symptomatic_but_content >= 0 AND troubled >= 0 AND internalizing_flags >= 0),
  ADD CONSTRAINT screening_quadrants_sum CHECK (
    complete_mental_health + vulnerable + symptomatic_but_content + troubled = respondents),
  ADD CONSTRAINT screening_internalizing_le CHECK (internalizing_flags <= respondents);
ALTER TABLE education.screening_aggregates ALTER COLUMN cycle DROP DEFAULT;

-- El colegio no lee la tabla directamente (un curso de 3 estudiantes los
-- expondría): solo el equipo Koinonos la escribe y la lee.
DROP POLICY school_scoped ON education.screening_aggregates;
CREATE POLICY screening_staff ON education.screening_aggregates FOR ALL
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'))
  WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));
REVOKE DELETE ON education.screening_aggregates FROM koinonos_app;

/**
 * Reporte del tamizaje para el colegio con k-anonimato.
 *  - Curso con n ≥ k: se informa solo.
 *  - Curso con n < k: se suma a "Otros cursos — <ciclo>".
 *  - Grupo que sigue con n < k: se suprime.
 * Devuelve conteos agregados; el porcentaje lo calcula la aplicación.
 */
CREATE OR REPLACE FUNCTION education.screening_report(p_school uuid, p_year int, p_cut int, p_k int DEFAULT 5)
RETURNS TABLE(group_label text, cycle text, merged_courses int, respondents int, complete_mental_health int,
              vulnerable int, symptomatic_but_content int, troubled int, internalizing_flags int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, education, platform AS $$
BEGIN
  IF p_k < 5 THEN RAISE EXCEPTION 'SCREENING: k no puede ser menor que 5'; END IF;
  IF NOT (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR education.is_school_coord(p_school)) THEN
    RAISE EXCEPTION 'SCREENING_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  WITH base AS (
    SELECT a.*, CASE WHEN a.respondents >= p_k THEN a.course_label
                     ELSE 'Otros cursos — ' || CASE a.cycle WHEN 'PARVULARIA' THEN 'Educación Parvularia'
                       WHEN 'BASICA_1' THEN '1.° a 4.° básico' WHEN 'BASICA_2' THEN '5.° a 8.° básico'
                       ELSE 'Enseñanza media' END END AS glabel
    FROM education.screening_aggregates a
    WHERE a.school_id = p_school AND a.year = p_year AND a.cut = p_cut
  )
  SELECT b.glabel, min(b.cycle), count(*)::int, sum(b.respondents)::int, sum(b.complete_mental_health)::int,
         sum(b.vulnerable)::int, sum(b.symptomatic_but_content)::int, sum(b.troubled)::int, sum(b.internalizing_flags)::int
  FROM base b
  GROUP BY b.glabel
  HAVING sum(b.respondents) >= p_k
  ORDER BY min(b.cycle), b.glabel;
END $$;
REVOKE EXECUTE ON FUNCTION education.screening_report(uuid, int, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.screening_report(uuid, int, int, int) TO koinonos_app;

CREATE OR REPLACE FUNCTION education.audit_screening() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, audit_core, platform AS $$
BEGIN
  PERFORM audit_core.append('EDUCATION', 'SCREENING_' || TG_OP, 'screening_aggregates', NEW.id::text, NULL,
    encode(sha256(convert_to(row_to_json(NEW)::text, 'UTF8')), 'hex'),
    jsonb_build_object('school_id', NEW.school_id, 'year', NEW.year, 'cut', NEW.cut));
  RETURN NEW;
END $$;
CREATE TRIGGER screening_audit AFTER INSERT OR UPDATE ON education.screening_aggregates
  FOR EACH ROW EXECUTE FUNCTION education.audit_screening();

-- ---------------------------------------------------------------- 3. CICO

CREATE TABLE education.cico_students (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id     uuid NOT NULL REFERENCES education.schools(id) ON DELETE RESTRICT,
  student_ref   text NOT NULL CHECK (length(student_ref) BETWEEN 2 AND 40 AND NOT education.looks_like_rut(student_ref)),
  course_label  text NOT NULL CHECK (length(course_label) BETWEEN 2 AND 40),
  mentor_label  text NOT NULL CHECK (length(mentor_label) BETWEEN 2 AND 80),
  goal_pct      smallint NOT NULL DEFAULT 80 CHECK (goal_pct BETWEEN 50 AND 100),
  started_on    date NOT NULL DEFAULT current_date,
  status        text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','FADED','ESCALATED','CLOSED')),
  closed_on     date,
  created_by    uuid REFERENCES platform.users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cico_closed CHECK ((status = 'ACTIVE') = (closed_on IS NULL))
);
CREATE UNIQUE INDEX cico_one_active ON education.cico_students (school_id, student_ref) WHERE status = 'ACTIVE';

CREATE TABLE education.cico_points (
  cico_student_id uuid NOT NULL REFERENCES education.cico_students(id) ON DELETE RESTRICT,
  day             date NOT NULL,
  points_earned   smallint NOT NULL,
  points_possible smallint NOT NULL,
  checked_in      boolean NOT NULL DEFAULT true,
  checked_out     boolean NOT NULL DEFAULT true,
  recorded_by     uuid REFERENCES platform.users(id),
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cico_student_id, day),
  CONSTRAINT cico_points_range CHECK (points_possible BETWEEN 1 AND 100 AND points_earned BETWEEN 0 AND points_possible),
  CONSTRAINT cico_points_weekday CHECK (extract(isodow FROM day) BETWEEN 1 AND 5)
);

CREATE OR REPLACE FUNCTION education.cico_points_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, education AS $$
DECLARE s education.cico_students%ROWTYPE;
BEGIN
  SELECT * INTO s FROM education.cico_students WHERE id = NEW.cico_student_id;
  IF s.status <> 'ACTIVE' THEN RAISE EXCEPTION 'CICO_NOT_ACTIVE'; END IF;
  IF NEW.day < s.started_on OR NEW.day > (now() AT TIME ZONE 'America/Santiago')::date THEN
    RAISE EXCEPTION 'CICO_DAY_OUT_OF_RANGE';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cico_points_guard BEFORE INSERT OR UPDATE ON education.cico_points
  FOR EACH ROW EXECUTE FUNCTION education.cico_points_guard();

ALTER TABLE education.cico_students ENABLE ROW LEVEL SECURITY;
ALTER TABLE education.cico_points ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON education.cico_students, education.cico_points TO koinonos_app;
CREATE POLICY cico_scoped ON education.cico_students FOR ALL
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR education.is_school_coord(school_id))
  WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR education.is_school_coord(school_id));
CREATE POLICY cico_points_scoped ON education.cico_points FOR ALL
  USING (EXISTS (SELECT 1 FROM education.cico_students s WHERE s.id = cico_student_id
                 AND (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR education.is_school_coord(s.school_id))))
  WITH CHECK (EXISTS (SELECT 1 FROM education.cico_students s WHERE s.id = cico_student_id
                 AND (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR education.is_school_coord(s.school_id))));

-- ---------------------------------------------------------------- 4. protocolos

ALTER TABLE education.protocol_cases
  ADD COLUMN course_label text CHECK (course_label IS NULL OR length(course_label) BETWEEN 2 AND 40),
  ADD COLUMN summary text NOT NULL DEFAULT '' CHECK (length(summary) <= 1000 AND NOT education.looks_like_rut(summary)),
  ADD COLUMN opened_by uuid REFERENCES platform.users(id),
  ADD CONSTRAINT protocol_student_ref CHECK (length(student_ref) BETWEEN 2 AND 40 AND NOT education.looks_like_rut(student_ref)),
  ADD CONSTRAINT protocol_steps_order CHECK (
    (step_48h_done_at IS NULL OR step_24h_done_at IS NOT NULL) AND
    (step_10d_done_at IS NULL OR step_48h_done_at IS NOT NULL)),
  ADD CONSTRAINT protocol_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL));

/** Plazos: 24 h, 48 h y 10 días corridos desde la apertura (education.protocolDeadlinesHours). */
CREATE OR REPLACE FUNCTION education.protocol_case_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.opened_at   := now();
    NEW.status      := 'OPENED';
    NEW.due_24h_at  := NEW.opened_at + interval '24 hours';
    NEW.due_48h_at  := NEW.opened_at + interval '48 hours';
    NEW.due_10d_at  := NEW.opened_at + interval '240 hours';
    NEW.step_24h_done_at := NULL; NEW.step_48h_done_at := NULL; NEW.step_10d_done_at := NULL; NEW.closed_at := NULL;
    NEW.opened_by   := platform.ctx_user_id();
  ELSE
    IF NEW.opened_at <> OLD.opened_at OR NEW.due_24h_at <> OLD.due_24h_at OR NEW.due_48h_at <> OLD.due_48h_at
       OR NEW.due_10d_at <> OLD.due_10d_at OR NEW.protocol <> OLD.protocol OR NEW.school_id <> OLD.school_id
       OR NEW.student_ref <> OLD.student_ref THEN
      RAISE EXCEPTION 'PROTOCOL_IMMUTABLE_FIELDS';
    END IF;
    IF OLD.status = 'CLOSED' THEN RAISE EXCEPTION 'PROTOCOL_CLOSED'; END IF;
    IF (OLD.step_24h_done_at IS NOT NULL AND NEW.step_24h_done_at IS DISTINCT FROM OLD.step_24h_done_at)
       OR (OLD.step_48h_done_at IS NOT NULL AND NEW.step_48h_done_at IS DISTINCT FROM OLD.step_48h_done_at)
       OR (OLD.step_10d_done_at IS NOT NULL AND NEW.step_10d_done_at IS DISTINCT FROM OLD.step_10d_done_at) THEN
      RAISE EXCEPTION 'PROTOCOL_STEP_FINAL';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protocol_case_guard BEFORE INSERT OR UPDATE ON education.protocol_cases
  FOR EACH ROW EXECUTE FUNCTION education.protocol_case_guard();

/** Bitácora del caso: solo se agregan entradas. */
CREATE TABLE education.protocol_actions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     uuid NOT NULL REFERENCES education.protocol_cases(id) ON DELETE RESTRICT,
  step        smallint CHECK (step IN (1, 2, 3)),
  note        text NOT NULL CHECK (length(note) BETWEEN 3 AND 2000 AND NOT education.looks_like_rut(note)),
  created_by  uuid REFERENCES platform.users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX protocol_actions_case ON education.protocol_actions (case_id, created_at);
CREATE TRIGGER protocol_actions_worm BEFORE UPDATE OR DELETE ON education.protocol_actions
  FOR EACH ROW EXECUTE FUNCTION audit_core.reject_mutation();
ALTER TABLE education.protocol_actions ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON education.protocol_actions TO koinonos_app;
CREATE POLICY protocol_actions_scoped ON education.protocol_actions FOR ALL
  USING (EXISTS (SELECT 1 FROM education.protocol_cases c WHERE c.id = case_id
                 AND (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR education.is_school_coord(c.school_id))))
  WITH CHECK (created_by = platform.ctx_user_id() AND EXISTS (SELECT 1 FROM education.protocol_cases c WHERE c.id = case_id
                 AND (platform.ctx_is('ADMIN','SUPER_ADMIN') OR education.is_school_coord(c.school_id))));

REVOKE DELETE ON education.protocol_cases FROM koinonos_app;
-- Los pasos se registran solo con complete_protocol_step (orden, bitácora y auditoría).
REVOKE UPDATE ON education.protocol_cases FROM koinonos_app;

/**
 * Registra el paso 1 (24 h), 2 (48 h) o 3 (10 días) con su nota en la bitácora.
 * El paso 3 cierra el caso. Un paso fuera de plazo se registra igual y queda
 * marcado como atrasado en el informe de cumplimiento.
 */
CREATE OR REPLACE FUNCTION education.complete_protocol_step(p_case uuid, p_step int, p_note text)
RETURNS education."ProtocolCaseStatus"
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, education, platform, audit_core AS $$
DECLARE c education.protocol_cases%ROWTYPE; v_status education."ProtocolCaseStatus";
BEGIN
  SELECT * INTO c FROM education.protocol_cases WHERE id = p_case FOR UPDATE;
  IF NOT FOUND OR NOT (platform.ctx_is('ADMIN','SUPER_ADMIN') OR education.is_school_coord(c.school_id)) THEN
    RAISE EXCEPTION 'PROTOCOL_NOT_FOUND' USING ERRCODE = '42501';
  END IF;
  IF c.status = 'CLOSED' THEN RAISE EXCEPTION 'PROTOCOL_CLOSED'; END IF;
  IF p_step NOT IN (1, 2, 3) THEN RAISE EXCEPTION 'PROTOCOL_STEP_INVALID'; END IF;
  IF (p_step = 1 AND c.step_24h_done_at IS NOT NULL) OR (p_step = 2 AND c.step_48h_done_at IS NOT NULL)
     OR (p_step = 3 AND c.step_10d_done_at IS NOT NULL) THEN
    RAISE EXCEPTION 'PROTOCOL_STEP_DONE';
  END IF;
  IF (p_step = 2 AND c.step_24h_done_at IS NULL) OR (p_step = 3 AND c.step_48h_done_at IS NULL) THEN
    RAISE EXCEPTION 'PROTOCOL_STEP_ORDER';
  END IF;

  INSERT INTO education.protocol_actions (case_id, step, note, created_by)
  VALUES (p_case, p_step, p_note, platform.ctx_user_id());

  v_status := CASE WHEN p_step = 3 THEN 'CLOSED'::education."ProtocolCaseStatus"
                   WHEN c.status = 'OVERDUE' AND (
                        (p_step = 1 AND now() > c.due_48h_at) OR (p_step = 2 AND now() > c.due_10d_at))
                     THEN 'OVERDUE'::education."ProtocolCaseStatus"
                   ELSE 'IN_PROGRESS'::education."ProtocolCaseStatus" END;
  UPDATE education.protocol_cases SET
    step_24h_done_at = CASE WHEN p_step = 1 THEN now() ELSE step_24h_done_at END,
    step_48h_done_at = CASE WHEN p_step = 2 THEN now() ELSE step_48h_done_at END,
    step_10d_done_at = CASE WHEN p_step = 3 THEN now() ELSE step_10d_done_at END,
    closed_at        = CASE WHEN p_step = 3 THEN now() ELSE NULL END,
    status           = v_status
  WHERE id = p_case;

  PERFORM audit_core.append('EDUCATION', 'PROTOCOL_STEP_' || p_step, 'protocol_cases', p_case::text, NULL, NULL,
    jsonb_build_object('protocol', c.protocol, 'school_id', c.school_id,
      'on_time', now() <= CASE p_step WHEN 1 THEN c.due_24h_at WHEN 2 THEN c.due_48h_at ELSE c.due_10d_at END));
  RETURN v_status;
END $$;
REVOKE EXECUTE ON FUNCTION education.complete_protocol_step(uuid, int, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.complete_protocol_step(uuid, int, text) TO koinonos_app;

CREATE OR REPLACE FUNCTION education.audit_protocol_open() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, audit_core, platform AS $$
BEGIN
  PERFORM audit_core.append('EDUCATION', 'PROTOCOL_OPENED', 'protocol_cases', NEW.id::text, NULL, NULL,
    jsonb_build_object('protocol', NEW.protocol, 'school_id', NEW.school_id));
  RETURN NEW;
END $$;
CREATE TRIGGER protocol_open_audit AFTER INSERT ON education.protocol_cases
  FOR EACH ROW EXECUTE FUNCTION education.audit_protocol_open();

/** Proceso programado: marca OVERDUE los casos con un plazo vencido sin el paso hecho. */
CREATE OR REPLACE FUNCTION education.mark_overdue_protocols() RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, education, platform AS $$
DECLARE n int;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'JOBS_ONLY' USING ERRCODE = '42501'; END IF;
  UPDATE education.protocol_cases SET status = 'OVERDUE'
   WHERE status IN ('OPENED','IN_PROGRESS')
     AND ((step_24h_done_at IS NULL AND now() > due_24h_at)
       OR (step_48h_done_at IS NULL AND now() > due_48h_at)
       OR (step_10d_done_at IS NULL AND now() > due_10d_at));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION education.mark_overdue_protocols() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.mark_overdue_protocols() TO koinonos_jobs;

-- ---------------------------------------------------------------- 5. Fast-Track

ALTER TABLE education.school_referrals
  ADD COLUMN protocol_case_id uuid REFERENCES education.protocol_cases(id),
  ADD COLUMN issued_by uuid REFERENCES platform.users(id),
  ADD COLUMN expires_at timestamptz NOT NULL DEFAULT now() + interval '30 days',
  ADD CONSTRAINT referral_status CHECK (status IN ('ISSUED','REDEEMED','EXPIRED')),
  ADD CONSTRAINT referral_tier CHECK (tier = 3),
  ADD CONSTRAINT referral_code_format CHECK (referral_code ~ '^KF-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$'),
  ADD CONSTRAINT referral_redeemed CHECK ((status = 'REDEEMED') = (redeemed_at IS NOT NULL));
REVOKE UPDATE, DELETE ON education.school_referrals FROM koinonos_app;
REVOKE INSERT ON education.school_referrals FROM koinonos_app;

/** Emite un código Fast-Track Tramo 3 (alfabeto sin 0/O/1/I para dictarlo por teléfono). */
CREATE OR REPLACE FUNCTION education.issue_school_referral(p_school uuid, p_case uuid DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, education, platform, audit_core AS $$
DECLARE
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_code text; v_id uuid; b bytea; idx constant int[] := ARRAY[0,1,2,3,4,5,10,11];
BEGIN
  IF NOT (platform.ctx_is('ADMIN','SUPER_ADMIN') OR education.is_school_coord(p_school)) THEN
    RAISE EXCEPTION 'REFERRAL_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_case IS NOT NULL AND NOT EXISTS (SELECT 1 FROM education.protocol_cases WHERE id = p_case AND school_id = p_school) THEN
    RAISE EXCEPTION 'REFERRAL_CASE_MISMATCH';
  END IF;
  LOOP
    -- gen_random_uuid() usa el generador criptográfico del servidor; se omiten
    -- los bytes de versión (6) y variante (8).
    b := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    v_code := 'KF-';
    FOR i IN 0..7 LOOP
      v_code := v_code || substr(alphabet, (get_byte(b, idx[i + 1]) % 32) + 1, 1);
      IF i = 3 THEN v_code := v_code || '-'; END IF;
    END LOOP;
    BEGIN
      INSERT INTO education.school_referrals (school_id, referral_code, protocol_case_id, issued_by)
      VALUES (p_school, v_code, p_case, platform.ctx_user_id()) RETURNING id INTO v_id;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      -- colisión improbable: se genera otro código
    END;
  END LOOP;
  PERFORM audit_core.append('EDUCATION', 'FAST_TRACK_ISSUED', 'school_referrals', v_id::text, NULL, NULL,
    jsonb_build_object('school_id', p_school));
  RETURN v_code;
END $$;
REVOKE EXECUTE ON FUNCTION education.issue_school_referral(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.issue_school_referral(uuid, uuid) TO koinonos_app;

/**
 * El triaje canjea el código al guardarse (también el triaje anónimo).
 * Un código desconocido, vencido o ya usado no se canjea y el triaje no
 * recibe la prioridad Fast-Track.
 */
CREATE OR REPLACE FUNCTION education.redeem_referral_on_triage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, education, audit_core, platform AS $$
DECLARE v_id uuid;
BEGIN
  IF NEW.school_referral_code IS NULL THEN RETURN NEW; END IF;
  UPDATE education.school_referrals SET status = 'REDEEMED', redeemed_at = now()
   WHERE referral_code = upper(trim(NEW.school_referral_code)) AND status = 'ISSUED' AND expires_at > now()
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    NEW.school_referral_code := NULL;
  ELSE
    NEW.school_referral_code := upper(trim(NEW.school_referral_code));
    PERFORM audit_core.append('EDUCATION', 'FAST_TRACK_REDEEMED', 'school_referrals', v_id::text);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER triage_redeem_school_referral BEFORE INSERT ON clinical_core.triage_sessions
  FOR EACH ROW EXECUTE FUNCTION education.redeem_referral_on_triage();

/** El triaje consulta si un código es canjeable antes de dar la prioridad Fast-Track. */
CREATE OR REPLACE FUNCTION education.referral_code_redeemable(p_code text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, education AS $$
  SELECT EXISTS (SELECT 1 FROM education.school_referrals
                 WHERE referral_code = upper(trim(p_code)) AND status = 'ISSUED' AND expires_at > now())
$$;
REVOKE EXECUTE ON FUNCTION education.referral_code_redeemable(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.referral_code_redeemable(text) TO koinonos_app;

/** Proceso programado: vence los códigos no canjeados. */
CREATE OR REPLACE FUNCTION education.expire_school_referrals() RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, education, platform AS $$
DECLARE n int;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'JOBS_ONLY' USING ERRCODE = '42501'; END IF;
  UPDATE education.school_referrals SET status = 'EXPIRED' WHERE status = 'ISSUED' AND expires_at <= now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION education.expire_school_referrals() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.expire_school_referrals() TO koinonos_jobs;

-- ---------------------------------------------------------------- capacitaciones

ALTER TABLE education.training_records
  ADD COLUMN facilitator text CHECK (facilitator IS NULL OR length(facilitator) <= 120),
  ADD COLUMN created_by uuid REFERENCES platform.users(id),
  ADD CONSTRAINT training_title CHECK (length(title) BETWEEN 3 AND 200),
  ADD CONSTRAINT training_attendees CHECK (attendees BETWEEN 1 AND 5000);
REVOKE DELETE ON education.training_records FROM koinonos_app;

CREATE OR REPLACE FUNCTION education.audit_training() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, audit_core, platform AS $$
BEGIN
  PERFORM audit_core.append('EDUCATION', 'TRAINING_' || TG_OP, 'training_records', NEW.id::text, NULL,
    encode(sha256(convert_to(row_to_json(NEW)::text, 'UTF8')), 'hex'), jsonb_build_object('school_id', NEW.school_id));
  RETURN NEW;
END $$;
CREATE TRIGGER training_audit AFTER INSERT OR UPDATE ON education.training_records
  FOR EACH ROW EXECUTE FUNCTION education.audit_training();

-- ---------------------------------------------------------------- 6. carpeta SEP

ALTER TABLE education.sep_monthly_folders
  ADD COLUMN content jsonb,
  ADD COLUMN generated_by uuid REFERENCES platform.users(id),
  ADD CONSTRAINT sep_month_first CHECK (extract(day FROM month) = 1),
  ADD CONSTRAINT sep_hash CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$');
REVOKE INSERT, UPDATE, DELETE ON education.sep_monthly_folders FROM koinonos_app;

/**
 * Arma la carpeta mensual de verificación PME/SEP. Solo agregados: nunca
 * códigos de estudiantes. Los conteos menores que 5 se informan como "<5".
 * Se puede regenerar mientras el mes no termine; después queda fija.
 */
CREATE OR REPLACE FUNCTION education.generate_sep_folder(p_school uuid, p_month date)
RETURNS TABLE(folder_id uuid, sha256 text, content jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, education, platform, audit_core AS $$
DECLARE
  v_from date := date_trunc('month', p_month)::date;
  v_to   date := (date_trunc('month', p_month) + interval '1 month')::date;
  v_tz   constant text := 'America/Santiago';
  s record; v jsonb; v_hash text; v_id uuid; v_existing education.sep_monthly_folders%ROWTYPE;
BEGIN
  IF NOT (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR education.is_school_coord(p_school)) THEN
    RAISE EXCEPTION 'SEP_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF v_from > (now() AT TIME ZONE v_tz)::date THEN RAISE EXCEPTION 'SEP_FUTURE_MONTH'; END IF;
  SELECT * INTO v_existing FROM education.sep_monthly_folders f WHERE f.school_id = p_school AND f.month = v_from;
  IF FOUND AND v_existing.content IS NOT NULL AND (now() AT TIME ZONE v_tz)::date >= v_to
     AND v_existing.generated_at >= (v_to::timestamp AT TIME ZONE v_tz) THEN
    -- Mes cerrado y carpeta generada después del cierre: queda fija.
    RETURN QUERY SELECT v_existing.id, v_existing.sha256::text, v_existing.content;
    RETURN;
  END IF;

  SELECT sc.id, sc.rbd, sc.segment, sc.student_count, sc.sep_funded, o.name INTO s
  FROM education.schools sc JOIN platform.organizations o ON o.id = sc.organization_id WHERE sc.id = p_school;

  v := jsonb_build_object(
    'formato', 'koinonos.sep.v1',
    'mes', to_char(v_from, 'YYYY-MM'),
    'colegio', jsonb_build_object('nombre', s.name, 'rbd', s.rbd, 'segmento', s.segment,
                                  'matricula', s.student_count, 'financiamiento_sep', s.sep_funded),
    'tamizajes', coalesce((
      SELECT jsonb_agg(jsonb_build_object('anio', year, 'corte', cut, 'cursos', n_courses, 'respondentes', n_resp) ORDER BY year, cut)
      FROM (SELECT year, cut, count(*) AS n_courses, sum(respondents) AS n_resp
              FROM education.screening_aggregates
             WHERE school_id = p_school AND created_at >= (v_from::timestamp AT TIME ZONE v_tz)
               AND created_at < (v_to::timestamp AT TIME ZONE v_tz)
             GROUP BY year, cut) t), '[]'::jsonb),
    'capacitaciones', coalesce((
      SELECT jsonb_agg(jsonb_build_object('titulo', title, 'fecha', to_char(held_at AT TIME ZONE v_tz, 'YYYY-MM-DD'),
                                          'asistentes', attendees, 'facilitador', facilitator,
                                          'acta', acta_file_key) ORDER BY held_at)
      FROM education.training_records
      WHERE school_id = p_school AND held_at >= (v_from::timestamp AT TIME ZONE v_tz)
        AND held_at < (v_to::timestamp AT TIME ZONE v_tz)), '[]'::jsonb),
    'protocolos', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'protocolo', protocol, 'abiertos_en_el_mes', opened,
        'paso_24h_a_tiempo', p1_on, 'paso_24h_atrasado', p1_late,
        'paso_48h_a_tiempo', p2_on, 'paso_48h_atrasado', p2_late,
        'paso_10d_a_tiempo', p3_on, 'paso_10d_atrasado', p3_late,
        'abiertos_al_cierre', still_open) ORDER BY protocol)
      FROM (SELECT protocol::text AS protocol,
                   count(*) FILTER (WHERE opened_at >= (v_from::timestamp AT TIME ZONE v_tz)) AS opened,
                   count(*) FILTER (WHERE step_24h_done_at <= due_24h_at) AS p1_on,
                   count(*) FILTER (WHERE step_24h_done_at > due_24h_at OR (step_24h_done_at IS NULL AND due_24h_at < (v_to::timestamp AT TIME ZONE v_tz))) AS p1_late,
                   count(*) FILTER (WHERE step_48h_done_at <= due_48h_at) AS p2_on,
                   count(*) FILTER (WHERE step_48h_done_at > due_48h_at OR (step_48h_done_at IS NULL AND due_48h_at < (v_to::timestamp AT TIME ZONE v_tz))) AS p2_late,
                   count(*) FILTER (WHERE step_10d_done_at <= due_10d_at) AS p3_on,
                   count(*) FILTER (WHERE step_10d_done_at > due_10d_at OR (step_10d_done_at IS NULL AND due_10d_at < (v_to::timestamp AT TIME ZONE v_tz))) AS p3_late,
                   count(*) FILTER (WHERE closed_at IS NULL OR closed_at >= (v_to::timestamp AT TIME ZONE v_tz)) AS still_open
              FROM education.protocol_cases
             WHERE school_id = p_school AND opened_at < (v_to::timestamp AT TIME ZONE v_tz)
               AND (closed_at IS NULL OR closed_at >= (v_from::timestamp AT TIME ZONE v_tz))
             GROUP BY protocol) t), '[]'::jsonb),
    'cico', (SELECT jsonb_build_object(
               'estudiantes_activos', CASE WHEN count(DISTINCT st.id) < 5 THEN '<5' ELSE count(DISTINCT st.id)::text END,
               'registros_diarios', count(p.*),
               'promedio_logro_pct', CASE WHEN count(DISTINCT st.id) < 5 OR count(p.*) = 0 THEN NULL
                 ELSE round(100.0 * sum(p.points_earned) / nullif(sum(p.points_possible), 0), 1)::float8 END)
             FROM education.cico_students st
             LEFT JOIN education.cico_points p ON p.cico_student_id = st.id AND p.day >= v_from AND p.day < v_to
             WHERE st.school_id = p_school AND st.started_on < v_to AND (st.closed_on IS NULL OR st.closed_on >= v_from)),
    'fast_track', (SELECT jsonb_build_object(
               'emitidos', count(*) FILTER (WHERE issued_at >= (v_from::timestamp AT TIME ZONE v_tz)),
               'canjeados', count(*) FILTER (WHERE redeemed_at >= (v_from::timestamp AT TIME ZONE v_tz)
                                             AND redeemed_at < (v_to::timestamp AT TIME ZONE v_tz)))
             FROM education.school_referrals
             WHERE school_id = p_school AND issued_at < (v_to::timestamp AT TIME ZONE v_tz)),
    'generado', to_char(now() AT TIME ZONE v_tz, 'YYYY-MM-DD"T"HH24:MI:SS'));

  v_hash := encode(sha256(convert_to(v::text, 'UTF8')), 'hex');
  INSERT INTO education.sep_monthly_folders (school_id, month, sha256, content, generated_at, generated_by)
  VALUES (p_school, v_from, v_hash, v, now(), platform.ctx_user_id())
  ON CONFLICT (school_id, month) DO UPDATE
    SET sha256 = EXCLUDED.sha256, content = EXCLUDED.content, generated_at = EXCLUDED.generated_at,
        generated_by = EXCLUDED.generated_by
  RETURNING id INTO v_id;
  PERFORM audit_core.append('EDUCATION', 'SEP_FOLDER_GENERATED', 'sep_monthly_folders', v_id::text, NULL, v_hash,
    jsonb_build_object('school_id', p_school, 'month', to_char(v_from, 'YYYY-MM')));
  RETURN QUERY SELECT v_id, v_hash, v;
END $$;
REVOKE EXECUTE ON FUNCTION education.generate_sep_folder(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.generate_sep_folder(uuid, date) TO koinonos_app;

/** Proceso programado (día 1 de cada mes): carpetas del mes anterior de todos los colegios. */
CREATE OR REPLACE FUNCTION education.generate_previous_month_folders() RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, education, platform AS $$
DECLARE r record; n int := 0;
  v_prev date := (date_trunc('month', now() AT TIME ZONE 'America/Santiago') - interval '1 month')::date;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'JOBS_ONLY' USING ERRCODE = '42501'; END IF;
  FOR r IN SELECT id FROM education.schools LOOP
    PERFORM education.generate_sep_folder(r.id, v_prev);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION education.generate_previous_month_folders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.generate_previous_month_folders() TO koinonos_jobs;

/** Lista de colegios de la persona (o todos para la administración), con su nombre. */
CREATE OR REPLACE FUNCTION education.my_schools()
RETURNS TABLE(id uuid, name text, rbd text, segment text, student_count int, sep_funded boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, education, platform AS $$
  SELECT s.id, o.name, s.rbd, s.segment::text, s.student_count, s.sep_funded
  FROM education.schools s JOIN platform.organizations o ON o.id = s.organization_id
  WHERE o.is_active AND (platform.ctx_is('ADMIN','SUPER_ADMIN') OR education.is_school_coord(s.id))
  ORDER BY o.name
$$;
REVOKE EXECUTE ON FUNCTION education.my_schools() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.my_schools() TO koinonos_app;

/** Cortes de tamizaje disponibles para el colegio (sin exponer cursos). */
CREATE OR REPLACE FUNCTION education.screening_cuts(p_school uuid)
RETURNS TABLE(year int, cut int, courses int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, education, platform AS $$
BEGIN
  IF NOT (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR education.is_school_coord(p_school)) THEN
    RAISE EXCEPTION 'SCREENING_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT a.year::int, a.cut::int, count(*)::int FROM education.screening_aggregates a
   WHERE a.school_id = p_school GROUP BY a.year, a.cut ORDER BY a.year DESC, a.cut DESC;
END $$;
REVOKE EXECUTE ON FUNCTION education.screening_cuts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.screening_cuts(uuid) TO koinonos_app;
