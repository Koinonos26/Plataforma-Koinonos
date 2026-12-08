-- =============================================================================
-- KOINONOS — Fase 3: Portal Clínico (DS 41), agenda, no-show, SMA, ROM
-- automatizado, telemedicina y billetera del especialista.
--
-- Principio: los cambios de estado con efecto clínico o económico (reservar,
-- cancelar, marcar inasistencia, cerrar una SMA, liquidar) pasan por funciones
-- SECURITY DEFINER que verifican quién llama. La aplicación ya no puede
-- escribir directamente en appointments, care_plans ni sma_participants.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- -----------------------------------------------------------------------------
-- 1. Agenda: columnas de trazabilidad y no solapamiento
-- -----------------------------------------------------------------------------
ALTER TABLE clinical_core.appointments
  ADD COLUMN cancelled_at  timestamptz,
  ADD COLUMN cancel_reason text,
  ADD COLUMN started_at    timestamptz,
  ADD COLUMN completed_at  timestamptz,
  ADD CONSTRAINT appointment_cancel_reason_len CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 300);

-- Un profesional y un paciente no pueden tener dos atenciones individuales
-- activas que se crucen. Las citas de una SMA comparten horario a propósito.
ALTER TABLE clinical_core.appointments
  ADD CONSTRAINT appointment_no_overlap_practitioner EXCLUDE USING gist (
    practitioner_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
    WHERE (status IN ('SCHEDULED','CONFIRMED','IN_PROGRESS') AND sma_session_id IS NULL),
  ADD CONSTRAINT appointment_no_overlap_patient EXCLUDE USING gist (
    patient_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
    WHERE (status IN ('SCHEDULED','CONFIRMED','IN_PROGRESS'));

ALTER TABLE clinical_core.availability_blocks
  ADD CONSTRAINT availability_time CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '14 hours'),
  ADD CONSTRAINT availability_no_overlap EXCLUDE USING gist (
    practitioner_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&);

-- Bloques: cualquiera autenticado ve los públicos; el bloque privado (agenda
-- ring-fenced de Psiquiatría IJ) solo lo ven su dueño, el director y ADMIN.
ALTER TABLE clinical_core.availability_blocks ENABLE ROW LEVEL SECURITY;
CREATE POLICY availability_read ON clinical_core.availability_blocks FOR SELECT
  USING (is_public OR practitioner_id = clinical_core.ctx_practitioner_id()
         OR platform.ctx_is('MEDICAL_DIRECTOR','ADMIN','SUPER_ADMIN','SYSTEM'));
CREATE POLICY availability_write ON clinical_core.availability_blocks FOR ALL
  USING (practitioner_id = clinical_core.ctx_practitioner_id() OR platform.ctx_is('ADMIN','SUPER_ADMIN'))
  WITH CHECK (practitioner_id = clinical_core.ctx_practitioner_id() OR platform.ctx_is('ADMIN','SUPER_ADMIN'));

-- No se borra un bloque que ya tiene citas activas dentro.
CREATE OR REPLACE FUNCTION clinical_core.guard_availability_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM clinical_core.appointments a
             WHERE a.practitioner_id = OLD.practitioner_id
               AND a.status IN ('SCHEDULED','CONFIRMED','IN_PROGRESS')
               AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(OLD.starts_at, OLD.ends_at, '[)')) THEN
    RAISE EXCEPTION 'AVAILABILITY_HAS_APPOINTMENTS: el bloque tiene citas agendadas' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER availability_guard BEFORE DELETE OR UPDATE OF starts_at, ends_at ON clinical_core.availability_blocks
  FOR EACH ROW EXECUTE FUNCTION clinical_core.guard_availability_delete();

-- Planes y citas: solo por funciones (la creación del plan la hará el checkout de la Fase 5).
REVOKE INSERT, UPDATE, DELETE ON clinical_core.appointments, clinical_core.care_plans,
  clinical_core.sma_participants FROM koinonos_app;

-- Contabilidad de créditos del plan: {"PSYCHOTHERAPY": 3, ...}
CREATE OR REPLACE FUNCTION clinical_core.consume_plan_credit(p_plan uuid, p_kind clinical_core."ServiceKind")
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
BEGIN
  IF p_plan IS NULL THEN RETURN; END IF;
  UPDATE clinical_core.care_plans
     SET sessions_used = jsonb_set(coalesce(sessions_used, '{}'::jsonb), ARRAY[p_kind::text],
                                   to_jsonb(coalesce((sessions_used ->> p_kind::text)::int, 0) + 1))
   WHERE id = p_plan;
END $$;

/** Créditos aún disponibles de un tipo: total − usados − citas activas por usar. */
CREATE OR REPLACE FUNCTION clinical_core.plan_credits_left(p_plan uuid, p_kind clinical_core."ServiceKind")
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
  SELECT coalesce((cp.sessions_total ->> p_kind::text)::int, 0)
       - coalesce((cp.sessions_used ->> p_kind::text)::int, 0)
       - (SELECT count(*)::int FROM clinical_core.appointments a
           WHERE a.care_plan_id = cp.id AND a.service_kind = p_kind
             AND a.status IN ('SCHEDULED','CONFIRMED','IN_PROGRESS'))
  FROM clinical_core.care_plans cp WHERE cp.id = p_plan
$$;

/** ¿Es el contexto el profesional de la cita, o un rol que administra agenda? */
CREATE OR REPLACE FUNCTION clinical_core.ctx_manages_agenda(p_practitioner uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT coalesce(clinical_core.ctx_practitioner_id() = p_practitioner, false)
      OR platform.ctx_is('ADMIN','SUPER_ADMIN','MEDICAL_DIRECTOR','SYSTEM')
$$;

/**
 * Reserva una atención individual.
 * Verifica: quién reserva, plan activo del paciente con créditos del tipo,
 * bloque de disponibilidad del profesional que cubre el horario (los bloques
 * privados solo los usa el propio profesional o la administración), que el
 * profesional atienda NNA si corresponde y, para Psiquiatría IJ, un cupo
 * ring-fenced del mes. Asigna el número de sesión y crea la relación de cuidado.
 */
CREATE OR REPLACE FUNCTION clinical_core.book_appointment(
  p_id uuid, p_patient uuid, p_practitioner uuid, p_plan uuid,
  p_kind clinical_core."ServiceKind", p_modality clinical_core."Modality",
  p_starts timestamptz, p_ends timestamptz, p_ring_booking uuid DEFAULT NULL
) RETURNS smallint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE
  v_plan clinical_core.care_plans%ROWTYPE;
  v_pr clinical_core.practitioners%ROWTYPE;
  v_minor boolean;
  v_session smallint;
  v_staff boolean := clinical_core.ctx_manages_agenda(p_practitioner);
BEGIN
  IF NOT (clinical_core.is_own_patient(p_patient) OR v_staff) THEN
    RAISE EXCEPTION 'BOOK_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_kind = 'MEV_GROUP_SMA' OR p_modality = 'SMA_GROUP' THEN
    RAISE EXCEPTION 'BOOK_USE_SMA: las sesiones grupales se reservan con sma_enroll';
  END IF;
  IF p_starts <= now() OR p_ends <= p_starts OR p_ends - p_starts > interval '3 hours' THEN
    RAISE EXCEPTION 'BOOK_TIME_INVALID' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_pr FROM clinical_core.practitioners WHERE id = p_practitioner AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'BOOK_PRACTITIONER_INVALID'; END IF;
  SELECT age(p_starts::date, birth_date) < interval '18 years' INTO v_minor
    FROM clinical_core.patients WHERE id = p_patient;
  IF v_minor IS NULL THEN RAISE EXCEPTION 'BOOK_PATIENT_INVALID'; END IF;
  IF v_minor AND NOT v_pr.accepts_minors THEN
    RAISE EXCEPTION 'BOOK_PRACTITIONER_NO_MINORS: el profesional no atiende NNA';
  END IF;

  SELECT * INTO v_plan FROM clinical_core.care_plans WHERE id = p_plan AND patient_id = p_patient FOR UPDATE;
  IF NOT FOUND OR v_plan.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'BOOK_PLAN_NOT_ACTIVE: el plan no está activo' USING ERRCODE = 'check_violation';
  END IF;
  IF v_plan.ends_at IS NOT NULL AND p_starts >= v_plan.ends_at THEN
    RAISE EXCEPTION 'BOOK_PLAN_EXPIRED: la fecha excede la vigencia del plan';
  END IF;
  IF clinical_core.plan_credits_left(p_plan, p_kind) <= 0 THEN
    RAISE EXCEPTION 'BOOK_NO_CREDITS: el plan no tiene sesiones disponibles de este tipo';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM clinical_core.availability_blocks b
                 WHERE b.practitioner_id = p_practitioner AND b.modality = p_modality
                   AND p_kind = ANY(b.service_kinds)
                   AND b.starts_at <= p_starts AND b.ends_at >= p_ends
                   AND (b.is_public OR v_staff)) THEN
    RAISE EXCEPTION 'BOOK_NO_AVAILABILITY: el horario no está disponible';
  END IF;

  IF p_kind = 'PSYCHIATRY_IJ' THEN
    IF p_ring_booking IS NULL OR NOT EXISTS (
         SELECT 1 FROM clinical_core.ring_fence_bookings r
         WHERE r.id = p_ring_booking AND r.patient_id = p_patient AND r.cancelled_at IS NULL
           AND r.appointment_id IS NULL AND r.month = date_trunc('month', p_starts)::date) THEN
      RAISE EXCEPTION 'BOOK_RING_FENCE_REQUIRED: falta un cupo de Psiquiatría IJ del mes';
    END IF;
  END IF;

  SELECT (count(*) + 1)::smallint INTO v_session FROM clinical_core.appointments a
   WHERE a.care_plan_id = p_plan
     AND a.status NOT IN ('CANCELLED_BY_PATIENT','CANCELLED_BY_PROVIDER');

  BEGIN
    INSERT INTO clinical_core.appointments (id, patient_id, practitioner_id, care_plan_id, service_kind, modality,
                                            session_number, starts_at, ends_at, status, video_room_id)
    VALUES (p_id, p_patient, p_practitioner, p_plan, p_kind, p_modality, v_session, p_starts, p_ends, 'SCHEDULED',
            CASE WHEN p_modality = 'ONLINE' THEN 'k-' || replace(p_id::text, '-', '') END);
  EXCEPTION WHEN exclusion_violation THEN
    RAISE EXCEPTION 'BOOK_SLOT_TAKEN: el horario ya fue tomado' USING ERRCODE = 'check_violation';
  END;

  IF p_kind = 'PSYCHIATRY_IJ' THEN
    UPDATE clinical_core.ring_fence_bookings SET appointment_id = p_id WHERE id = p_ring_booking;
  END IF;

  INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead)
  VALUES (p_patient, p_practitioner,
          NOT EXISTS (SELECT 1 FROM clinical_core.care_team_members WHERE patient_id = p_patient AND is_lead AND ended_at IS NULL))
  ON CONFLICT (patient_id, practitioner_id) DO UPDATE SET ended_at = NULL;

  RETURN v_session;
END $$;

/**
 * Cancela una cita.
 *  - Paciente con 24 h o más de anticipación: CANCELLED_BY_PATIENT (no consume crédito).
 *  - Paciente con menos de 24 h: CANCELLED_LATE (se trata como inasistencia: consume crédito
 *    y se liquida el honorario al especialista).
 *  - Profesional o administración: CANCELLED_BY_PROVIDER (no consume crédito).
 */
CREATE OR REPLACE FUNCTION clinical_core.cancel_appointment(p_id uuid, p_reason text, p_late_hours int DEFAULT 24)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE a clinical_core.appointments%ROWTYPE; v_status clinical_core."AppointmentStatus";
BEGIN
  SELECT * INTO a FROM clinical_core.appointments WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'APPT_NOT_FOUND' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF a.status NOT IN ('SCHEDULED','CONFIRMED') THEN RAISE EXCEPTION 'APPT_NOT_CANCELLABLE'; END IF;
  IF clinical_core.ctx_manages_agenda(a.practitioner_id) THEN
    v_status := 'CANCELLED_BY_PROVIDER';
  ELSIF clinical_core.is_own_patient(a.patient_id) THEN
    v_status := CASE WHEN a.starts_at - now() >= make_interval(hours => p_late_hours)
                     THEN 'CANCELLED_BY_PATIENT' ELSE 'CANCELLED_LATE' END;
  ELSE
    RAISE EXCEPTION 'APPT_NOT_FOUND' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE clinical_core.appointments
     SET status = v_status, cancelled_at = now(), cancel_reason = left(p_reason, 300)
   WHERE id = p_id;
  IF v_status = 'CANCELLED_LATE' THEN
    PERFORM clinical_core.consume_plan_credit(a.care_plan_id, a.service_kind);
  ELSE
    -- El cupo ring-fenced vuelve a quedar libre para otra cita del mismo paciente.
    UPDATE clinical_core.ring_fence_bookings SET appointment_id = NULL WHERE appointment_id = p_id;
  END IF;
  IF a.sma_session_id IS NOT NULL AND v_status <> 'CANCELLED_LATE' THEN
    DELETE FROM clinical_core.sma_participants WHERE sma_session_id = a.sma_session_id AND patient_id = a.patient_id;
  END IF;
  RETURN v_status::text;
END $$;

/** Inasistencia: solo el profesional de la cita, tras la espera mínima. Consume crédito. */
CREATE OR REPLACE FUNCTION clinical_core.mark_no_show(p_id uuid, p_wait_minutes int DEFAULT 15)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE a clinical_core.appointments%ROWTYPE;
BEGIN
  SELECT * INTO a FROM clinical_core.appointments WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR clinical_core.ctx_practitioner_id() IS DISTINCT FROM a.practitioner_id THEN
    RAISE EXCEPTION 'APPT_NOT_FOUND' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF a.status NOT IN ('SCHEDULED','CONFIRMED') THEN RAISE EXCEPTION 'APPT_NOT_OPEN'; END IF;
  IF now() < a.starts_at + make_interval(mins => p_wait_minutes) THEN
    RAISE EXCEPTION 'NO_SHOW_TOO_EARLY: espere % minutos desde el inicio', p_wait_minutes;
  END IF;
  UPDATE clinical_core.appointments SET status = 'NO_SHOW', no_show_marked_at = now() WHERE id = p_id;
  PERFORM clinical_core.consume_plan_credit(a.care_plan_id, a.service_kind);
END $$;

/** Inicio de la atención por el profesional (el trigger consent_gate exige consentimiento). */
CREATE OR REPLACE FUNCTION clinical_core.start_appointment(p_id uuid, p_early_minutes int DEFAULT 15)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE a clinical_core.appointments%ROWTYPE;
BEGIN
  SELECT * INTO a FROM clinical_core.appointments WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR clinical_core.ctx_practitioner_id() IS DISTINCT FROM a.practitioner_id THEN
    RAISE EXCEPTION 'APPT_NOT_FOUND' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF a.status = 'IN_PROGRESS' THEN RETURN; END IF;
  IF a.status NOT IN ('SCHEDULED','CONFIRMED') THEN RAISE EXCEPTION 'APPT_NOT_OPEN'; END IF;
  IF now() < a.starts_at - make_interval(mins => p_early_minutes) OR now() > a.ends_at THEN
    RAISE EXCEPTION 'APPT_OUTSIDE_WINDOW: la atención solo puede iniciarse cerca de su horario';
  END IF;
  UPDATE clinical_core.appointments SET status = 'IN_PROGRESS', started_at = now() WHERE id = p_id;
END $$;

/** Cierre de la atención: consume el crédito. */
CREATE OR REPLACE FUNCTION clinical_core.complete_appointment(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE a clinical_core.appointments%ROWTYPE;
BEGIN
  SELECT * INTO a FROM clinical_core.appointments WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR clinical_core.ctx_practitioner_id() IS DISTINCT FROM a.practitioner_id THEN
    RAISE EXCEPTION 'APPT_NOT_FOUND' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF a.status <> 'IN_PROGRESS' THEN RAISE EXCEPTION 'APPT_NOT_IN_PROGRESS'; END IF;
  UPDATE clinical_core.appointments SET status = 'COMPLETED', completed_at = now() WHERE id = p_id;
  PERFORM clinical_core.consume_plan_credit(a.care_plan_id, a.service_kind);
END $$;

-- -----------------------------------------------------------------------------
-- 2. Sala grupal MEV (SMA)
-- -----------------------------------------------------------------------------
ALTER TABLE clinical_core.sma_sessions ENABLE ROW LEVEL SECURITY;
-- Las sesiones (fecha, tema, cupos) son visibles para elegir; no muestran participantes.
CREATE POLICY sma_read ON clinical_core.sma_sessions FOR SELECT USING (platform.ctx_user_id() IS NOT NULL OR platform.ctx_is('SYSTEM'));
CREATE POLICY sma_write ON clinical_core.sma_sessions FOR ALL
  USING (practitioner_id = clinical_core.ctx_practitioner_id() OR platform.ctx_is('ADMIN','SUPER_ADMIN'))
  WITH CHECK ((practitioner_id = clinical_core.ctx_practitioner_id() AND platform.ctx_is('MEV_PHYSICIAN','MEDICAL_DIRECTOR'))
              OR platform.ctx_is('ADMIN','SUPER_ADMIN'));

ALTER TABLE clinical_core.sma_participants
  ADD COLUMN appointment_id uuid UNIQUE REFERENCES clinical_core.appointments(id) ON DELETE SET NULL ON UPDATE CASCADE;

/** Cupos ocupados de una SMA (para mostrar disponibilidad sin revelar quién participa). */
CREATE OR REPLACE FUNCTION clinical_core.sma_seats_taken(p_sma uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
  SELECT count(*)::int FROM clinical_core.sma_participants WHERE sma_session_id = p_sma
$$;

/** Inscribe a un paciente en una SMA usando un crédito MEV grupal de su plan. */
CREATE OR REPLACE FUNCTION clinical_core.sma_enroll(p_sma uuid, p_patient uuid, p_plan uuid, p_appointment uuid)
RETURNS smallint LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE s clinical_core.sma_sessions%ROWTYPE; v_plan clinical_core.care_plans%ROWTYPE; v_session smallint;
BEGIN
  SELECT * INTO s FROM clinical_core.sma_sessions WHERE id = p_sma FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SMA_NOT_FOUND'; END IF;
  IF NOT (clinical_core.is_own_patient(p_patient) OR clinical_core.ctx_manages_agenda(s.practitioner_id)) THEN
    RAISE EXCEPTION 'SMA_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF s.closed_at IS NOT NULL OR s.starts_at <= now() THEN RAISE EXCEPTION 'SMA_CLOSED'; END IF;
  IF (SELECT age(s.starts_at::date, birth_date) < interval '18 years' FROM clinical_core.patients WHERE id = p_patient) THEN
    RAISE EXCEPTION 'SMA_ADULTS_ONLY: la consulta grupal MEV es para adultos';
  END IF;
  SELECT * INTO v_plan FROM clinical_core.care_plans WHERE id = p_plan AND patient_id = p_patient FOR UPDATE;
  IF NOT FOUND OR v_plan.status <> 'ACTIVE' THEN RAISE EXCEPTION 'BOOK_PLAN_NOT_ACTIVE'; END IF;
  IF clinical_core.plan_credits_left(p_plan, 'MEV_GROUP_SMA') <= 0 THEN
    RAISE EXCEPTION 'BOOK_NO_CREDITS: el plan no tiene sesiones grupales MEV disponibles';
  END IF;
  SELECT (count(*) + 1)::smallint INTO v_session FROM clinical_core.appointments a
   WHERE a.care_plan_id = p_plan AND a.status NOT IN ('CANCELLED_BY_PATIENT','CANCELLED_BY_PROVIDER');
  BEGIN
    INSERT INTO clinical_core.appointments (id, patient_id, practitioner_id, care_plan_id, sma_session_id, service_kind,
                                            modality, session_number, starts_at, ends_at, status, video_room_id)
    VALUES (p_appointment, p_patient, s.practitioner_id, p_plan, p_sma, 'MEV_GROUP_SMA', 'SMA_GROUP', v_session,
            s.starts_at, s.starts_at + make_interval(mins => s.duration_min), 'SCHEDULED',
            'sma-' || replace(p_sma::text, '-', ''));
  EXCEPTION WHEN exclusion_violation THEN
    RAISE EXCEPTION 'BOOK_SLOT_TAKEN: ya tiene otra atención en ese horario' USING ERRCODE = 'check_violation';
  END;
  -- El trigger sma_capacity rechaza la novena inscripción.
  INSERT INTO clinical_core.sma_participants (sma_session_id, patient_id, appointment_id)
  VALUES (p_sma, p_patient, p_appointment);
  INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead)
  VALUES (p_patient, s.practitioner_id, false)
  ON CONFLICT (patient_id, practitioner_id) DO UPDATE SET ended_at = NULL;
  RETURN v_session;
END $$;

/** Turno de 4 minutos y asistencia de un participante (solo el médico de la SMA). */
CREATE OR REPLACE FUNCTION clinical_core.sma_turn(p_sma uuid, p_patient uuid, p_action text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE s clinical_core.sma_sessions%ROWTYPE;
BEGIN
  SELECT * INTO s FROM clinical_core.sma_sessions WHERE id = p_sma;
  IF NOT FOUND OR clinical_core.ctx_practitioner_id() IS DISTINCT FROM s.practitioner_id THEN
    RAISE EXCEPTION 'SMA_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF s.closed_at IS NOT NULL THEN RAISE EXCEPTION 'SMA_CLOSED'; END IF;
  UPDATE clinical_core.sma_participants
     SET attended      = CASE p_action WHEN 'ABSENT' THEN false WHEN 'PRESENT' THEN true
                                       WHEN 'START' THEN true ELSE attended END,
         turn_started_at = CASE WHEN p_action = 'START' THEN coalesce(turn_started_at, now()) ELSE turn_started_at END,
         turn_ended_at   = CASE WHEN p_action = 'END' THEN now() ELSE turn_ended_at END
   WHERE sma_session_id = p_sma AND patient_id = p_patient;
  IF NOT FOUND THEN RAISE EXCEPTION 'SMA_PARTICIPANT_NOT_FOUND'; END IF;
  IF p_action NOT IN ('START','END','PRESENT','ABSENT') THEN RAISE EXCEPTION 'SMA_ACTION_INVALID'; END IF;
END $$;

/**
 * Cierra la SMA: asistentes → COMPLETED, ausentes → NO_SHOW. Ambos consumen
 * crédito. Exige que cada asistente tenga su evolución individual firmada.
 * Devuelve las citas completadas (para emitir sus boletas exentas).
 */
CREATE OR REPLACE FUNCTION clinical_core.sma_close(p_sma uuid)
RETURNS TABLE(appointment_id uuid, patient_id uuid, care_plan_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
#variable_conflict use_column
DECLARE s clinical_core.sma_sessions%ROWTYPE; r record;
BEGIN
  SELECT * INTO s FROM clinical_core.sma_sessions WHERE id = p_sma FOR UPDATE;
  IF NOT FOUND OR clinical_core.ctx_practitioner_id() IS DISTINCT FROM s.practitioner_id THEN
    RAISE EXCEPTION 'SMA_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF s.closed_at IS NOT NULL THEN RAISE EXCEPTION 'SMA_CLOSED'; END IF;
  IF now() < s.starts_at THEN RAISE EXCEPTION 'SMA_NOT_STARTED'; END IF;
  IF EXISTS (SELECT 1 FROM clinical_core.sma_participants p WHERE p.sma_session_id = p_sma AND p.attended IS NULL) THEN
    RAISE EXCEPTION 'SMA_ATTENDANCE_PENDING: registre la asistencia de todos los participantes';
  END IF;
  IF EXISTS (SELECT 1 FROM clinical_core.sma_participants p
             WHERE p.sma_session_id = p_sma AND p.attended
               AND NOT EXISTS (SELECT 1 FROM clinical_core.clinical_notes n
                               WHERE n.appointment_id = p.appointment_id AND n.status = 'SIGNED')) THEN
    RAISE EXCEPTION 'SMA_NOTES_PENDING: falta firmar la evolución individual de algún asistente';
  END IF;

  FOR r IN SELECT p.patient_id AS pid, p.attended, a.id AS aid, a.care_plan_id AS plan, a.status
             FROM clinical_core.sma_participants p
             JOIN clinical_core.appointments a ON a.id = p.appointment_id
            WHERE p.sma_session_id = p_sma LOOP
    CONTINUE WHEN r.status NOT IN ('SCHEDULED','CONFIRMED','IN_PROGRESS');
    IF r.attended THEN
      UPDATE clinical_core.appointments
         SET status = 'COMPLETED', started_at = coalesce(started_at, s.starts_at), completed_at = now()
       WHERE id = r.aid;
      appointment_id := r.aid; patient_id := r.pid; care_plan_id := r.plan; RETURN NEXT;
    ELSE
      UPDATE clinical_core.appointments SET status = 'NO_SHOW', no_show_marked_at = now() WHERE id = r.aid;
    END IF;
    PERFORM clinical_core.consume_plan_credit(r.plan, 'MEV_GROUP_SMA');
  END LOOP;
  UPDATE clinical_core.sma_sessions SET closed_at = now() WHERE id = p_sma;
END $$;

-- La SMA se inicia sin consentimiento del grupo como unidad, pero cada asistente
-- debe tener el suyo: el trigger consent_gate lo verifica al pasar a COMPLETED.

-- -----------------------------------------------------------------------------
-- 3. Ficha clínica: borradores, alertas y ARCOP con exportación
-- -----------------------------------------------------------------------------

/** Descarta un borrador propio (la app no tiene DELETE sobre clinical_notes). */
CREATE OR REPLACE FUNCTION clinical_core.discard_draft_note(p_note uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
BEGIN
  DELETE FROM clinical_core.clinical_notes
   WHERE id = p_note AND status = 'DRAFT' AND author_id = clinical_core.ctx_practitioner_id();
  RETURN FOUND;
END $$;

/** Alertas tempranas: solo cambia el estado (OPEN → ACKNOWLEDGED → RESOLVED) y quién la tomó. */
CREATE OR REPLACE FUNCTION clinical_core.enforce_alert_transition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'status' - 'ack_by' - 'ack_at') <> (to_jsonb(OLD) - 'status' - 'ack_by' - 'ack_at') THEN
    RAISE EXCEPTION 'ALERT_IMMUTABLE: solo se puede cambiar el estado de la alerta';
  END IF;
  IF NOT ((OLD.status = 'OPEN' AND NEW.status IN ('ACKNOWLEDGED','RESOLVED'))
          OR (OLD.status = 'ACKNOWLEDGED' AND NEW.status = 'RESOLVED')) THEN
    RAISE EXCEPTION 'ALERT_TRANSITION_INVALID: % → %', OLD.status, NEW.status;
  END IF;
  NEW.ack_by := coalesce(OLD.ack_by, platform.ctx_user_id());
  NEW.ack_at := coalesce(OLD.ack_at, now());
  RETURN NEW;
END $$;
CREATE TRIGGER alert_transition BEFORE UPDATE ON clinical_core.early_warning_alerts
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_alert_transition();

ALTER TABLE clinical_core.arcop_requests
  ADD COLUMN export_enc bytea,
  ADD COLUMN export_sha256 char(64),
  ADD COLUMN fulfilled_by uuid;

/** El paciente no cambia el estado de su solicitud ARCOP; lo hace el director médico. */
CREATE OR REPLACE FUNCTION clinical_core.enforce_arcop_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT platform.ctx_is('MEDICAL_DIRECTOR','SYSTEM') THEN
    RAISE EXCEPTION 'ARCOP_UPDATE_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.patient_id <> OLD.patient_id OR NEW.kind <> OLD.kind OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'ARCOP_IMMUTABLE_FIELDS';
  END IF;
  IF NEW.status = 'FULFILLED' THEN
    NEW.fulfilled_at := coalesce(NEW.fulfilled_at, now());
    NEW.fulfilled_by := coalesce(NEW.fulfilled_by, platform.ctx_user_id());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER arcop_update_guard BEFORE UPDATE ON clinical_core.arcop_requests
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_arcop_update();

-- -----------------------------------------------------------------------------
-- 4. Telemetría de videollamada (sin contenido de audio ni video)
-- -----------------------------------------------------------------------------
ALTER TABLE clinical_core.call_quality_telemetry ENABLE ROW LEVEL SECURITY;
-- Inserta quien ve la cita (su paciente o representante, o el profesional); la subconsulta respeta RLS.
CREATE POLICY telemetry_insert ON clinical_core.call_quality_telemetry FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM clinical_core.appointments a WHERE a.id = appointment_id));
CREATE POLICY telemetry_read ON clinical_core.call_quality_telemetry FOR SELECT
  USING (platform.ctx_is('MEDICAL_DIRECTOR','ADMIN','SUPER_ADMIN','SYSTEM')
         OR EXISTS (SELECT 1 FROM clinical_core.appointments a WHERE a.id = appointment_id
                    AND a.practitioner_id = clinical_core.ctx_practitioner_id()));
REVOKE UPDATE, DELETE ON clinical_core.call_quality_telemetry FROM koinonos_app;
ALTER TABLE clinical_core.call_quality_telemetry
  ADD COLUMN participant text CHECK (participant IN ('PATIENT','PRACTITIONER')),
  ADD CONSTRAINT telemetry_ranges CHECK (
    (bitrate_kbps IS NULL OR bitrate_kbps BETWEEN 0 AND 100000)
    AND (packet_loss_pct IS NULL OR packet_loss_pct BETWEEN 0 AND 100)
    AND (rtt_ms IS NULL OR rtt_ms BETWEEN 0 AND 60000));

-- -----------------------------------------------------------------------------
-- 5. Procesos programados (rol koinonos_jobs, contexto SYSTEM)
-- -----------------------------------------------------------------------------

/** Registro idempotente de recordatorios enviados (48 h, 2 h, ROM, inactividad). */
CREATE TABLE clinical_core.notification_log (
  ref_id   uuid        NOT NULL,
  kind     text        NOT NULL CHECK (kind IN ('REMIND_48H','REMIND_2H','ROM_SENT','INACTIVITY_12D')),
  sent_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ref_id, kind)
);
ALTER TABLE clinical_core.notification_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON clinical_core.notification_log FROM koinonos_app;

/**
 * Reclama (marca como enviados) los recordatorios de citas que empiezan
 * dentro de la ventana [now + desde, now + hasta). Devuelve solo los nuevos,
 * así dos procesos concurrentes nunca envían el mismo recordatorio.
 */
CREATE OR REPLACE FUNCTION clinical_core.claim_appointment_reminders(p_kind text, p_from interval, p_to interval)
RETURNS TABLE(appointment_id uuid, patient_id uuid, starts_at timestamptz, modality text, service_kind text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
#variable_conflict use_column
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'JOBS_ONLY' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN QUERY
  WITH due AS (
    SELECT a.id, a.patient_id, a.starts_at, a.modality::text AS modality, a.service_kind::text AS service_kind
      FROM clinical_core.appointments a
     WHERE a.status IN ('SCHEDULED','CONFIRMED')
       AND a.starts_at >= now() + p_from AND a.starts_at < now() + p_to
  ), claimed AS (
    INSERT INTO clinical_core.notification_log (ref_id, kind)
    SELECT id, p_kind FROM due ON CONFLICT DO NOTHING RETURNING ref_id
  )
  SELECT d.id, d.patient_id, d.starts_at, d.modality, d.service_kind FROM due d JOIN claimed c ON c.ref_id = d.id;
END $$;

/**
 * Crea y envía las mediciones ROM de las sesiones indicadas (1, 5 y 9) para
 * citas que empiezan dentro de las próximas p_hours horas. Idempotente.
 */
CREATE OR REPLACE FUNCTION clinical_core.rom_dispatch_due(p_hours int, p_sessions int[], p_instruments text[])
RETURNS TABLE(assessment_id uuid, patient_id uuid, instrument text, session_number int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
#variable_conflict use_column
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'JOBS_ONLY' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN QUERY
  WITH ins AS (
  INSERT INTO clinical_core.rom_assessments AS r (patient_id, care_plan_id, instrument, session_number, status, sent_at)
  SELECT a.patient_id, a.care_plan_id, i::clinical_core."RomInstrument", a.session_number, 'SENT', now()
    FROM clinical_core.appointments a
   CROSS JOIN unnest(p_instruments) i
   WHERE a.status IN ('SCHEDULED','CONFIRMED')
     AND a.care_plan_id IS NOT NULL
     AND a.session_number = ANY(p_sessions)
     AND a.starts_at > now() AND a.starts_at <= now() + make_interval(hours => p_hours)
  ON CONFLICT (patient_id, care_plan_id, instrument, session_number) DO NOTHING
  RETURNING r.id, r.patient_id, r.instrument::text AS instrument, r.session_number::int AS session_number)
  SELECT * FROM ins;
END $$;

/** Pacientes con plan activo sin cita futura ni atención en p_days días (alerta de retención). */
CREATE OR REPLACE FUNCTION clinical_core.claim_inactive_patients(p_days int)
RETURNS TABLE(patient_id uuid, care_plan_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
#variable_conflict use_column
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'JOBS_ONLY' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN QUERY
  WITH due AS (
    SELECT cp.id AS plan, cp.patient_id AS pid
      FROM clinical_core.care_plans cp
     WHERE cp.status = 'ACTIVE'
       AND NOT EXISTS (SELECT 1 FROM clinical_core.appointments a
                       WHERE a.care_plan_id = cp.id
                         AND (a.starts_at > now() AND a.status IN ('SCHEDULED','CONFIRMED')
                              OR a.starts_at > now() - make_interval(days => p_days)))
       AND coalesce(cp.started_at, cp.created_at) < now() - make_interval(days => p_days)
  ), claimed AS (
    -- Una sola alerta por plan: la llave (plan, tipo) del registro lo garantiza.
    INSERT INTO clinical_core.notification_log (ref_id, kind)
    SELECT plan, 'INACTIVITY_12D' FROM due
    ON CONFLICT DO NOTHING RETURNING ref_id
  )
  SELECT d.pid, d.plan FROM due d JOIN claimed c ON c.ref_id = d.plan;
END $$;

/** Contacto para notificar a un paciente: el propio usuario o sus representantes. */
CREATE OR REPLACE FUNCTION clinical_core.patient_contacts(p_patient uuid)
RETURNS TABLE(user_id uuid, phone_e164 text, email text, display_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT u.id, u.phone_e164, u.email::text, u.display_name
    FROM platform.users u
   WHERE platform.ctx_is('SYSTEM') AND u.is_active AND (
         u.id = (SELECT p.user_id FROM clinical_core.patients p WHERE p.id = p_patient)
      OR u.id IN (SELECT lr.user_id FROM clinical_core.legal_representatives lr WHERE lr.patient_id = p_patient))
$$;

-- -----------------------------------------------------------------------------
-- 6. Billetera: liquidación y cola de boletas exentas por sesión
-- -----------------------------------------------------------------------------

/**
 * Registra la línea de liquidación de una prestación ejecutada (COMPLETED,
 * NO_SHOW o CANCELLED_LATE). El porcentaje sale del nivel de mérito del
 * profesional y la retención de su régimen tributario; quien llama no elige.
 * Idempotente por cita.
 */
CREATE OR REPLACE FUNCTION billing.record_settlement(
  p_appointment uuid, p_net_collected int,
  p_share_base numeric, p_share_senior numeric, p_share_leader numeric,
  p_bhe_retention numeric, p_society_retention numeric
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core, platform AS $$
DECLARE
  a clinical_core.appointments%ROWTYPE;
  f billing.specialist_finance_profiles%ROWTYPE;
  v_share numeric; v_ret numeric; v_gross int; v_ret_clp int; v_id uuid;
  v_key text := 'settle:appt:' || p_appointment::text;
BEGIN
  SELECT * INTO a FROM clinical_core.appointments WHERE id = p_appointment;
  IF NOT FOUND OR NOT (platform.ctx_is('SYSTEM') OR clinical_core.ctx_practitioner_id() IS NOT DISTINCT FROM a.practitioner_id) THEN
    RAISE EXCEPTION 'SETTLE_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF a.status NOT IN ('COMPLETED','NO_SHOW','CANCELLED_LATE') THEN RAISE EXCEPTION 'SETTLE_NOT_BILLABLE'; END IF;
  IF p_net_collected < 0 THEN RAISE EXCEPTION 'SETTLE_AMOUNT_INVALID'; END IF;

  SELECT id INTO v_id FROM billing.specialist_settlement_lines WHERE idempotency_key = v_key;
  IF FOUND THEN RETURN v_id; END IF;

  INSERT INTO billing.specialist_finance_profiles (practitioner_id) VALUES (a.practitioner_id)
  ON CONFLICT (practitioner_id) DO NOTHING;
  SELECT * INTO f FROM billing.specialist_finance_profiles WHERE practitioner_id = a.practitioner_id;

  v_share := CASE f.merit_level WHEN 'LEADER' THEN p_share_leader WHEN 'SENIOR' THEN p_share_senior ELSE p_share_base END;
  v_ret := CASE f.tax_regime WHEN 'PROFESSIONAL_SOCIETY' THEN p_society_retention ELSE p_bhe_retention END;
  v_gross := round(p_net_collected * v_share / 100.0);
  v_ret_clp := round(v_gross * v_ret / 100.0);

  INSERT INTO billing.specialist_settlement_lines (idempotency_key, practitioner_id, appointment_id, period,
      net_collected_clp, share_pct, gross_fee_clp, retention_pct, retention_clp, net_payable_clp, is_no_show)
  VALUES (v_key, a.practitioner_id, a.id, date_trunc('month', coalesce(a.completed_at, a.no_show_marked_at, a.cancelled_at, now()))::date,
          p_net_collected, v_share, v_gross, v_ret, v_ret_clp, v_gross - v_ret_clp, a.status <> 'COMPLETED')
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

/**
 * Encola la Boleta Exenta Electrónica (tipo 41) de una sesión realizada.
 * El envío al SII (folio CAF, firma, contingencia) lo hace el emisor de la Fase 5.
 */
CREATE OR REPLACE FUNCTION billing.queue_session_boleta(p_appointment uuid, p_amount int, p_description text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core, platform AS $$
DECLARE a clinical_core.appointments%ROWTYPE; v_id uuid; v_key text := 'b41:appt:' || p_appointment::text;
BEGIN
  SELECT * INTO a FROM clinical_core.appointments WHERE id = p_appointment;
  IF NOT FOUND OR NOT (platform.ctx_is('SYSTEM') OR clinical_core.ctx_practitioner_id() IS NOT DISTINCT FROM a.practitioner_id) THEN
    RAISE EXCEPTION 'BOLETA_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF a.status <> 'COMPLETED' THEN RAISE EXCEPTION 'BOLETA_SESSION_NOT_COMPLETED'; END IF;
  IF p_amount <= 0 THEN RAISE EXCEPTION 'BOLETA_AMOUNT_INVALID'; END IF;
  INSERT INTO billing.dte_documents (idempotency_key, issuer, dte_type, status, net_clp, exempt_clp, total_clp,
                                     description, appointment_id)
  VALUES (v_key, 'SPA', 41, 'QUEUED', 0, p_amount, p_amount, left(p_description, 200), p_appointment)
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN SELECT id INTO v_id FROM billing.dte_documents WHERE idempotency_key = v_key; END IF;
  RETURN v_id;
END $$;

-- -----------------------------------------------------------------------------
-- 6b. Profesionales: datos de habilitación protegidos y directorio
-- -----------------------------------------------------------------------------
-- Hasta aquí la app podía modificar practitioners (por ejemplo, marcarse
-- can_prescribe o fijar su propio RNPI verificado). Desde ahora lo escribe
-- solo la administración; cualquier sesión puede leer la ficha profesional.
ALTER TABLE clinical_core.practitioners ENABLE ROW LEVEL SECURITY;
CREATE POLICY practitioners_read ON clinical_core.practitioners FOR SELECT
  USING (platform.ctx_user_id() IS NOT NULL OR platform.ctx_is('SYSTEM'));
CREATE POLICY practitioners_admin ON clinical_core.practitioners FOR ALL
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'))
  WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));

/**
 * Directorio de profesionales: nombre visible, profesión y RNPI (dato público
 * del Registro Nacional de Prestadores Individuales). No expone correo ni
 * teléfono: platform.users sigue visible solo para su titular.
 */
CREATE OR REPLACE FUNCTION clinical_core.practitioner_directory(p_ids uuid[] DEFAULT NULL)
RETURNS TABLE(id uuid, display_name text, profession text, specialties text[],
              rnpi_number text, rnpi_verified boolean, accepts_minors boolean, can_prescribe boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT p.id, u.display_name, p.profession, p.specialties,
         CASE WHEN p.rnpi_verified_at IS NOT NULL THEN p.rnpi_number END,
         p.rnpi_verified_at IS NOT NULL, p.accepts_minors, p.can_prescribe
    FROM clinical_core.practitioners p
    JOIN platform.users u ON u.id = p.user_id
   -- Sin lista: solo activos (para reservar). Con lista: también quienes ya no
   -- están activos, porque firmaron evoluciones que deben seguir atribuidas.
   WHERE (CASE WHEN p_ids IS NULL THEN p.is_active ELSE p.id = ANY(p_ids) END)
     AND (platform.ctx_user_id() IS NOT NULL OR platform.ctx_is('SYSTEM'))
$$;

/**
 * Horarios ocupados de un profesional (solo inicio y término), para que el
 * paciente vea horas libres sin conocer las citas de otras personas.
 */
CREATE OR REPLACE FUNCTION clinical_core.practitioner_busy(p_practitioner uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE(starts_at timestamptz, ends_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT a.starts_at, a.ends_at FROM clinical_core.appointments a
   WHERE a.practitioner_id = p_practitioner
     AND a.status IN ('SCHEDULED','CONFIRMED','IN_PROGRESS')
     AND a.starts_at < p_to AND a.ends_at > p_from
     AND platform.ctx_user_id() IS NOT NULL
  UNION ALL
  SELECT s.starts_at, s.starts_at + make_interval(mins => s.duration_min) FROM clinical_core.sma_sessions s
   WHERE s.practitioner_id = p_practitioner AND s.closed_at IS NULL
     AND s.starts_at < p_to AND s.starts_at + make_interval(mins => s.duration_min) > p_from
     AND platform.ctx_user_id() IS NOT NULL
$$;

-- -----------------------------------------------------------------------------
-- 7. Permisos de ejecución
-- -----------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION
  clinical_core.consume_plan_credit(uuid, clinical_core."ServiceKind"),
  clinical_core.plan_credits_left(uuid, clinical_core."ServiceKind"),
  clinical_core.ctx_manages_agenda(uuid),
  clinical_core.book_appointment(uuid, uuid, uuid, uuid, clinical_core."ServiceKind", clinical_core."Modality", timestamptz, timestamptz, uuid),
  clinical_core.cancel_appointment(uuid, text, int),
  clinical_core.mark_no_show(uuid, int),
  clinical_core.start_appointment(uuid, int),
  clinical_core.complete_appointment(uuid),
  clinical_core.sma_seats_taken(uuid),
  clinical_core.sma_enroll(uuid, uuid, uuid, uuid),
  clinical_core.sma_turn(uuid, uuid, text),
  clinical_core.sma_close(uuid),
  clinical_core.discard_draft_note(uuid),
  clinical_core.claim_appointment_reminders(text, interval, interval),
  clinical_core.rom_dispatch_due(int, int[], text[]),
  clinical_core.claim_inactive_patients(int),
  clinical_core.patient_contacts(uuid),
  billing.record_settlement(uuid, int, numeric, numeric, numeric, numeric, numeric),
  billing.queue_session_boleta(uuid, int, text),
  clinical_core.practitioner_directory(uuid[]),
  clinical_core.practitioner_busy(uuid, timestamptz, timestamptz)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  clinical_core.plan_credits_left(uuid, clinical_core."ServiceKind"),
  clinical_core.book_appointment(uuid, uuid, uuid, uuid, clinical_core."ServiceKind", clinical_core."Modality", timestamptz, timestamptz, uuid),
  clinical_core.cancel_appointment(uuid, text, int),
  clinical_core.mark_no_show(uuid, int),
  clinical_core.start_appointment(uuid, int),
  clinical_core.complete_appointment(uuid),
  clinical_core.sma_seats_taken(uuid),
  clinical_core.sma_enroll(uuid, uuid, uuid, uuid),
  clinical_core.sma_turn(uuid, uuid, text),
  clinical_core.sma_close(uuid),
  clinical_core.discard_draft_note(uuid),
  billing.record_settlement(uuid, int, numeric, numeric, numeric, numeric, numeric),
  billing.queue_session_boleta(uuid, int, text),
  clinical_core.practitioner_directory(uuid[]),
  clinical_core.practitioner_busy(uuid, timestamptz, timestamptz)
TO koinonos_app;

-- Solo procesos programados.
GRANT EXECUTE ON FUNCTION
  clinical_core.claim_appointment_reminders(text, interval, interval),
  clinical_core.rom_dispatch_due(int, int[], text[]),
  clinical_core.claim_inactive_patients(int),
  clinical_core.patient_contacts(uuid)
TO koinonos_jobs;
