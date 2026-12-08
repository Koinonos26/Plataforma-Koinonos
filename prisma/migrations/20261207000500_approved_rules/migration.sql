-- =============================================================================
-- KOINONOS — Reglas aprobadas por Rodrigo el 07-12-2026 (puntos 1 a 7)
--
--  1. Honorarios sobre la boleta íntegra y devengo según cuotas recaudadas.
--  2. Phantom Equity: anexo, vesting con cliff y estado bad_leaver.
--  3. Vigencia de recetas (D.S. 466/404/405) y firma electrónica avanzada.
--  4. RUN del profesional para el slice nacional de Core-CL.
--  5-6. Avisos al paciente: bandeja idempotente, reintentos acotados,
--       respaldo por correo, notificaciones en el portal e incidencias.
--  7. Encuestas de calidad para el bono de permanencia.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Honorarios: base = boleta íntegra; devengo según lo recaudado del plan
-- -----------------------------------------------------------------------------
-- Koinonos absorbe la comisión de la pasarela: la base de cálculo es el monto
-- íntegro de la boleta de la prestación. La línea queda RETENIDA (HELD) si lo
-- recaudado del plan aún no cubre las prestaciones ya liquidadas; se libera
-- cuando la cuota se recupera (billing.release_held_settlements).
ALTER TABLE billing.specialist_settlement_lines
  ADD COLUMN care_plan_id   uuid,
  ADD COLUMN accrual_status text NOT NULL DEFAULT 'ACCRUED' CHECK (accrual_status IN ('ACCRUED','HELD')),
  ADD COLUMN released_at    timestamptz;
COMMENT ON COLUMN billing.specialist_settlement_lines.net_collected_clp IS
  'Base de cálculo del honorario: monto íntegro de la boleta de la prestación (sin descontar pasarela).';
CREATE INDEX settlement_lines_plan_idx ON billing.specialist_settlement_lines (care_plan_id, accrual_status);

/** Recaudado de un plan: abono D0 más pagos confirmados (los reembolsos y contracargos no cuentan). */
CREATE OR REPLACE FUNCTION billing.plan_collected_clp(p_plan uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core AS $$
  SELECT cp.d0_credit_clp::bigint
       + coalesce((SELECT sum(p.amount_clp) FROM billing.payments p WHERE p.care_plan_id = cp.id AND p.status = 'PAID'), 0)
    FROM clinical_core.care_plans cp WHERE cp.id = p_plan
$$;

/** ¿Está cubierto el plan para liquidar p_extra más lo ya devengado? Planes no privados se facturan a la institución. */
CREATE OR REPLACE FUNCTION billing.plan_covers(p_plan uuid, p_extra bigint) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core AS $$
  SELECT CASE
    WHEN p_plan IS NULL THEN true
    WHEN (SELECT funding_source FROM clinical_core.care_plans WHERE id = p_plan) <> 'PRIVATE' THEN true
    ELSE coalesce((SELECT sum(l.net_collected_clp) FROM billing.specialist_settlement_lines l
                    WHERE l.care_plan_id = p_plan AND l.accrual_status = 'ACCRUED'), 0) + p_extra
         <= billing.plan_collected_clp(p_plan)
  END
$$;

CREATE OR REPLACE FUNCTION billing.record_settlement(
  p_appointment uuid, p_net_collected int,
  p_share_base numeric, p_share_senior numeric, p_share_leader numeric,
  p_bhe_retention numeric, p_society_retention numeric
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core, platform AS $$
DECLARE
  a clinical_core.appointments%ROWTYPE;
  f billing.specialist_finance_profiles%ROWTYPE;
  v_share numeric; v_ret numeric; v_gross int; v_ret_clp int; v_id uuid; v_status text := 'ACCRUED';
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

  -- Bloquea el plan para que dos liquidaciones simultáneas no superen lo recaudado.
  IF a.care_plan_id IS NOT NULL THEN
    PERFORM 1 FROM clinical_core.care_plans WHERE id = a.care_plan_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM billing.specialist_settlement_lines WHERE care_plan_id = a.care_plan_id AND accrual_status = 'HELD')
       OR NOT billing.plan_covers(a.care_plan_id, p_net_collected) THEN
      v_status := 'HELD';
    END IF;
  END IF;

  INSERT INTO billing.specialist_finance_profiles (practitioner_id) VALUES (a.practitioner_id)
  ON CONFLICT (practitioner_id) DO NOTHING;
  SELECT * INTO f FROM billing.specialist_finance_profiles WHERE practitioner_id = a.practitioner_id;

  v_share := CASE f.merit_level WHEN 'LEADER' THEN p_share_leader WHEN 'SENIOR' THEN p_share_senior ELSE p_share_base END;
  v_ret := CASE f.tax_regime WHEN 'PROFESSIONAL_SOCIETY' THEN p_society_retention ELSE p_bhe_retention END;
  v_gross := round(p_net_collected * v_share / 100.0);
  v_ret_clp := round(v_gross * v_ret / 100.0);

  INSERT INTO billing.specialist_settlement_lines (idempotency_key, practitioner_id, appointment_id, care_plan_id, period,
      net_collected_clp, share_pct, gross_fee_clp, retention_pct, retention_clp, net_payable_clp, is_no_show, accrual_status)
  VALUES (v_key, a.practitioner_id, a.id, a.care_plan_id,
          date_trunc('month', coalesce(a.completed_at, a.no_show_marked_at, a.cancelled_at, now()))::date,
          p_net_collected, v_share, v_gross, v_ret, v_ret_clp, v_gross - v_ret_clp, a.status <> 'COMPLETED', v_status)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

/**
 * Libera las líneas retenidas cuyo plan ya recaudó lo suficiente, en orden de
 * llegada por plan (si la más antigua no cabe, las siguientes esperan).
 * El período pasa a ser el mes de la liberación (devengo efectivo).
 */
CREATE OR REPLACE FUNCTION billing.release_held_settlements()
RETURNS TABLE(settlement_id uuid, practitioner_id uuid, care_plan_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core, platform AS $$
#variable_conflict use_column
DECLARE r record; v_blocked uuid[] := '{}';
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'JOBS_ONLY' USING ERRCODE = 'insufficient_privilege'; END IF;
  FOR r IN SELECT l.id, l.practitioner_id AS pr, l.care_plan_id AS plan, l.net_collected_clp AS base
             FROM billing.specialist_settlement_lines l
            WHERE l.accrual_status = 'HELD'
            ORDER BY l.care_plan_id, l.created_at, l.id LOOP
    CONTINUE WHEN r.plan = ANY(v_blocked);
    IF billing.plan_covers(r.plan, r.base) THEN
      UPDATE billing.specialist_settlement_lines
         SET accrual_status = 'ACCRUED', released_at = now(), period = date_trunc('month', now())::date
       WHERE id = r.id;
      settlement_id := r.id; practitioner_id := r.pr; care_plan_id := r.plan; RETURN NEXT;
    ELSE
      v_blocked := v_blocked || r.plan;
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Phantom Equity (5 % virtual): anexo, vesting y bad leaver
-- -----------------------------------------------------------------------------
CREATE TABLE billing.phantom_equity_grants (
  practitioner_id   uuid PRIMARY KEY REFERENCES clinical_core.practitioners(id) ON DELETE RESTRICT,
  -- Fecha de suscripción del Anexo de Participación Virtual: desde aquí corre el vesting.
  annex_signed_at   date NOT NULL,
  -- Porción del 5 % virtual asignada a esta persona (puntos porcentuales de la empresa).
  pool_share_pct    numeric(6,4) NOT NULL CHECK (pool_share_pct > 0 AND pool_share_pct <= 5),
  status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','GOOD_LEAVER','BAD_LEAVER')),
  leaver_reason     text CHECK (leaver_reason IS NULL OR leaver_reason IN
                      ('FALTA_ETICA_GRAVE','INFRACCION_LEY_20584','DESVIO_PACIENTES','RENUNCIA','TERMINO_SIN_CAUSA')),
  status_changed_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT phantom_bad_leaver_reason CHECK (
    status <> 'BAD_LEAVER' OR coalesce(leaver_reason IN ('FALTA_ETICA_GRAVE','INFRACCION_LEY_20584','DESVIO_PACIENTES'), false))
);

CREATE OR REPLACE FUNCTION billing.enforce_phantom_grant() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing AS $$
DECLARE v_total numeric;
BEGIN
  -- El total asignado no supera el 5 % del pool.
  SELECT coalesce(sum(pool_share_pct), 0) INTO v_total FROM billing.phantom_equity_grants
   WHERE practitioner_id <> NEW.practitioner_id AND status <> 'BAD_LEAVER';
  IF v_total + NEW.pool_share_pct > 5 THEN RAISE EXCEPTION 'PHANTOM_POOL_EXCEEDED'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'BAD_LEAVER' THEN RAISE EXCEPTION 'PHANTOM_BAD_LEAVER_FINAL'; END IF;
    IF NEW.annex_signed_at <> OLD.annex_signed_at THEN RAISE EXCEPTION 'PHANTOM_ANNEX_IMMUTABLE'; END IF;
    IF NEW.status <> OLD.status THEN
      IF NOT (OLD.status = 'ACTIVE' OR (OLD.status = 'GOOD_LEAVER' AND NEW.status = 'BAD_LEAVER')) THEN
        RAISE EXCEPTION 'PHANTOM_TRANSITION_INVALID: % → %', OLD.status, NEW.status;
      END IF;
      NEW.status_changed_at := now();
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER phantom_grant_guard BEFORE INSERT OR UPDATE ON billing.phantom_equity_grants
  FOR EACH ROW EXECUTE FUNCTION billing.enforce_phantom_grant();

ALTER TABLE billing.phantom_equity_grants ENABLE ROW LEVEL SECURITY;
-- Las tablas nuevas no heredan el GRANT masivo de la migración 0100.
GRANT SELECT, INSERT, UPDATE ON billing.phantom_equity_grants TO koinonos_app;
CREATE POLICY phantom_read ON billing.phantom_equity_grants FOR SELECT
  USING (platform.ctx_is('FINANCE','ADMIN','SUPER_ADMIN','SYSTEM') OR practitioner_id = clinical_core.ctx_practitioner_id());
CREATE POLICY phantom_write ON billing.phantom_equity_grants FOR ALL
  USING (platform.ctx_is('FINANCE','SUPER_ADMIN')) WITH CHECK (platform.ctx_is('FINANCE','SUPER_ADMIN'));
REVOKE DELETE ON billing.phantom_equity_grants FROM koinonos_app;

-- -----------------------------------------------------------------------------
-- 3. Recetas: tipos, vigencia y firma electrónica avanzada
-- -----------------------------------------------------------------------------
ALTER TYPE clinical_core."PrescriptionKind" ADD VALUE IF NOT EXISTS 'CHEQUE';

ALTER TABLE clinical_core.prescriptions
  ADD COLUMN valid_days   smallint NOT NULL DEFAULT 30,
  ADD COLUMN is_permanent boolean  NOT NULL DEFAULT false,
  ALTER COLUMN valid_until DROP NOT NULL,
  -- Retenida y cheque: 30 días fijos. Simple: 30 por defecto; 60, 90, 180 o tratamiento permanente.
  ADD CONSTRAINT prescription_validity CHECK (
    (kind::text = 'SIMPLE' AND (is_permanent OR valid_days IN (30, 60, 90, 180)))
    OR (kind::text <> 'SIMPLE' AND valid_days = 30 AND NOT is_permanent)),
  ADD CONSTRAINT prescription_permanent_no_end CHECK (is_permanent = (valid_until IS NULL));

/** La vigencia la calcula la base desde la fecha de emisión en hora de Chile. */
CREATE OR REPLACE FUNCTION clinical_core.set_prescription_validity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_permanent THEN
    NEW.valid_until := NULL;
  ELSE
    NEW.valid_until := (NEW.issued_at AT TIME ZONE 'America/Santiago')::date + NEW.valid_days;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prescription_validity BEFORE INSERT ON clinical_core.prescriptions
  FOR EACH ROW EXECUTE FUNCTION clinical_core.set_prescription_validity();

/**
 * Firma electrónica avanzada (Ley 19.799) de recetas retenidas y cheque. La
 * registra el proceso que recibe la confirmación del proveedor de firma; es
 * de solo inserción y queda ligada al SHA-256 del documento firmado.
 */
CREATE TABLE clinical_core.prescription_signatures (
  prescription_id        uuid PRIMARY KEY REFERENCES clinical_core.prescriptions(id) ON DELETE RESTRICT,
  provider               text NOT NULL CHECK (length(provider) BETWEEN 2 AND 60),
  signature_ref          text NOT NULL CHECK (length(signature_ref) BETWEEN 4 AND 200),
  signed_document_sha256 char(64) NOT NULL CHECK (signed_document_sha256 ~ '^[0-9a-f]{64}$'),
  signed_at              timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE clinical_core.prescription_signatures ENABLE ROW LEVEL SECURITY;
-- Las tablas nuevas no heredan el GRANT masivo de la migración 0100.
GRANT SELECT, INSERT ON clinical_core.prescription_signatures TO koinonos_app;
CREATE POLICY rx_sig_read ON clinical_core.prescription_signatures FOR SELECT
  USING (platform.ctx_is('SYSTEM') OR EXISTS (SELECT 1 FROM clinical_core.prescriptions p WHERE p.id = prescription_id));
CREATE POLICY rx_sig_insert ON clinical_core.prescription_signatures FOR INSERT WITH CHECK (platform.ctx_is('SYSTEM'));
REVOKE UPDATE, DELETE ON clinical_core.prescription_signatures FROM koinonos_app;

/** Estado de una receta: PENDIENTE_FEA (retenida o cheque sin firma), VIGENTE o VENCIDA. */
CREATE OR REPLACE FUNCTION clinical_core.prescription_state(p_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
  SELECT CASE
    WHEN p.kind::text <> 'SIMPLE' AND NOT EXISTS (SELECT 1 FROM clinical_core.prescription_signatures s WHERE s.prescription_id = p.id)
      THEN 'PENDIENTE_FEA'
    WHEN p.valid_until IS NOT NULL AND p.valid_until < (now() AT TIME ZONE 'America/Santiago')::date THEN 'VENCIDA'
    ELSE 'VIGENTE'
  END
  FROM clinical_core.prescriptions p WHERE p.id = p_id
$$;

/**
 * Registra la confirmación de FEA que envía el proveedor (webhook HMAC). Solo
 * SYSTEM; solo recetas retenidas o cheque; idempotente por receta.
 */
CREATE OR REPLACE FUNCTION clinical_core.record_prescription_signature(
  p_prescription uuid, p_provider text, p_ref text, p_sha256 text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE v_kind text; v_rows int;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'JOBS_ONLY' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT kind::text INTO v_kind FROM clinical_core.prescriptions WHERE id = p_prescription;
  IF v_kind IS NULL THEN RAISE EXCEPTION 'RX_NOT_FOUND'; END IF;
  IF v_kind NOT IN ('RETAINED','CHEQUE') THEN RAISE EXCEPTION 'RX_FEA_NOT_REQUIRED'; END IF;
  INSERT INTO clinical_core.prescription_signatures (prescription_id, provider, signature_ref, signed_document_sha256)
  VALUES (p_prescription, p_provider, p_ref, lower(p_sha256))
  ON CONFLICT (prescription_id) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END $$;

-- -----------------------------------------------------------------------------
-- 4. RUN del profesional para el identificador nacional de Core-CL
-- -----------------------------------------------------------------------------
/**
 * RUN cifrado de profesionales (para Practitioner.identifier RUN en la
 * exportación FHIR). Solo clínicos, dirección médica y procesos SYSTEM.
 * Se descifra en la aplicación con AAD users.rut_enc:<user_id>.
 */
CREATE OR REPLACE FUNCTION clinical_core.practitioner_run_enc(p_ids uuid[])
RETURNS TABLE(practitioner_id uuid, user_id uuid, rut_enc bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT p.id, u.id, u.rut_enc
    FROM clinical_core.practitioners p JOIN platform.users u ON u.id = p.user_id
   WHERE p.id = ANY(p_ids) AND u.rut_enc IS NOT NULL
     AND (platform.ctx_is_clinician() OR platform.ctx_is('MEDICAL_DIRECTOR','SYSTEM'))
$$;

-- -----------------------------------------------------------------------------
-- 5-6. Avisos al paciente: bandeja idempotente, reintentos y respaldo por correo
-- -----------------------------------------------------------------------------
ALTER TABLE clinical_core.notification_log DROP CONSTRAINT IF EXISTS notification_log_kind_check;
ALTER TABLE clinical_core.notification_log ADD CONSTRAINT notification_log_kind_check
  CHECK (kind IN ('REMIND_48H','REMIND_2H','ROM_SENT','INACTIVITY_12D','RX_EXPIRY_25D'));

/**
 * Un aviso por destinatario. idempotency_key = sha256(ref_id + ':' + trigger)
 * identifica el aviso; (idempotency_key, recipient_user_id) impide duplicarlo
 * para la misma persona (paciente o cada representante legal).
 */
CREATE TABLE clinical_core.notification_outbox (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key    char(64) NOT NULL CHECK (idempotency_key ~ '^[0-9a-f]{64}$'),
  ref_id             uuid NOT NULL,
  trigger_type       text NOT NULL CHECK (trigger_type IN ('recordatorio_48h','recordatorio_2h','alerta_rom_24h','inactividad_12d','receta_vence_25d')),
  patient_id         uuid NOT NULL REFERENCES clinical_core.patients(id) ON DELETE RESTRICT,
  recipient_user_id  uuid NOT NULL,
  primary_channel    text NOT NULL CHECK (primary_channel IN ('WHATSAPP','EMAIL')),
  params             jsonb NOT NULL DEFAULT '[]',
  status             text NOT NULL DEFAULT 'PENDING'
                     CHECK (status IN ('PENDING','RETRY','SENT','FALLBACK_SENT','FAILED')),
  attempts           smallint NOT NULL DEFAULT 0,
  next_attempt_at    timestamptz NOT NULL DEFAULT now(),
  wamid              text,
  email_sent_at      timestamptz,
  last_error         text CHECK (last_error IS NULL OR length(last_error) <= 300),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (idempotency_key, recipient_user_id),
  -- Con wamid, WhatsApp ya aceptó el mensaje: nunca se vuelve a intentar por ese canal.
  CONSTRAINT outbox_wamid_final CHECK (wamid IS NULL OR status IN ('SENT','FALLBACK_SENT','FAILED'))
);
CREATE INDEX notification_outbox_due_idx ON clinical_core.notification_outbox (next_attempt_at) WHERE status IN ('PENDING','RETRY');
ALTER TABLE clinical_core.notification_outbox ENABLE ROW LEVEL SECURITY;
-- Las tablas nuevas no heredan el GRANT masivo de la migración 0100.
GRANT SELECT ON clinical_core.notification_outbox TO koinonos_app;
CREATE POLICY outbox_system ON clinical_core.notification_outbox FOR ALL
  USING (platform.ctx_is('SYSTEM')) WITH CHECK (platform.ctx_is('SYSTEM'));
CREATE POLICY outbox_admin_read ON clinical_core.notification_outbox FOR SELECT
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN'));
REVOKE INSERT, UPDATE, DELETE ON clinical_core.notification_outbox FROM koinonos_app;
GRANT INSERT, UPDATE ON clinical_core.notification_outbox TO koinonos_jobs;

/** Notificaciones dentro del portal (canal in-app). Sin datos clínicos. */
CREATE TABLE clinical_core.patient_notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id  uuid NOT NULL REFERENCES clinical_core.patients(id) ON DELETE RESTRICT,
  kind        text NOT NULL CHECK (kind IN ('recordatorio_48h','recordatorio_2h','alerta_rom_24h','inactividad_12d','receta_vence_25d')),
  title       text NOT NULL CHECK (length(title) <= 120),
  body        text NOT NULL CHECK (length(body) <= 500),
  link        text CHECK (link IS NULL OR link LIKE '/%'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz
);
CREATE INDEX patient_notifications_patient_idx ON clinical_core.patient_notifications (patient_id, created_at DESC);
ALTER TABLE clinical_core.patient_notifications ENABLE ROW LEVEL SECURITY;
-- Las tablas nuevas no heredan el GRANT masivo de la migración 0100.
GRANT SELECT, INSERT ON clinical_core.patient_notifications TO koinonos_app;
CREATE POLICY pn_read ON clinical_core.patient_notifications FOR SELECT
  USING (clinical_core.is_own_patient(patient_id) OR platform.ctx_is('SYSTEM'));
CREATE POLICY pn_mark_read ON clinical_core.patient_notifications FOR UPDATE
  USING (clinical_core.is_own_patient(patient_id)) WITH CHECK (clinical_core.is_own_patient(patient_id));
CREATE POLICY pn_insert ON clinical_core.patient_notifications FOR INSERT WITH CHECK (platform.ctx_is('SYSTEM'));
REVOKE DELETE ON clinical_core.patient_notifications FROM koinonos_app;
-- El paciente solo marca como leída: no reescribe el contenido.
REVOKE UPDATE ON clinical_core.patient_notifications FROM koinonos_app;
GRANT UPDATE (read_at) ON clinical_core.patient_notifications TO koinonos_app;

/** Incidencias para el panel operativo (envíos fallidos, números sin WhatsApp...). */
CREATE TABLE platform.ops_incidents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('WHATSAPP_PERMANENT_ERROR','WHATSAPP_RETRIES_EXHAUSTED','EMAIL_FAILED','NO_CONTACT')),
  ref_id      uuid,
  detail      text NOT NULL CHECK (length(detail) <= 300),
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid
);
CREATE INDEX ops_incidents_open_idx ON platform.ops_incidents (created_at DESC) WHERE resolved_at IS NULL;
ALTER TABLE platform.ops_incidents ENABLE ROW LEVEL SECURITY;
-- Las tablas nuevas no heredan el GRANT masivo de la migración 0100.
GRANT SELECT, INSERT ON platform.ops_incidents TO koinonos_app;
CREATE POLICY ops_read ON platform.ops_incidents FOR SELECT USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));
CREATE POLICY ops_insert ON platform.ops_incidents FOR INSERT WITH CHECK (platform.ctx_is('SYSTEM'));
CREATE POLICY ops_resolve ON platform.ops_incidents FOR UPDATE
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN')) WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN'));
REVOKE DELETE ON platform.ops_incidents FROM koinonos_app;
REVOKE UPDATE ON platform.ops_incidents FROM koinonos_app;
GRANT UPDATE (resolved_at, resolved_by) ON platform.ops_incidents TO koinonos_app;

/** Recetas retenidas o cheque firmadas que cumplen p_day días y siguen vigentes (aviso del día 25). */
CREATE OR REPLACE FUNCTION clinical_core.claim_rx_expiry_alerts(p_day int)
RETURNS TABLE(prescription_id uuid, patient_id uuid, valid_until date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
#variable_conflict use_column
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'JOBS_ONLY' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN QUERY
  WITH due AS (
    SELECT p.id, p.patient_id, p.valid_until FROM clinical_core.prescriptions p
     WHERE p.kind::text IN ('RETAINED','CHEQUE')
       AND EXISTS (SELECT 1 FROM clinical_core.prescription_signatures s WHERE s.prescription_id = p.id)
       AND (p.issued_at AT TIME ZONE 'America/Santiago')::date + p_day <= (now() AT TIME ZONE 'America/Santiago')::date
       AND p.valid_until >= (now() AT TIME ZONE 'America/Santiago')::date
  ), claimed AS (
    INSERT INTO clinical_core.notification_log (ref_id, kind)
    SELECT id, 'RX_EXPIRY_25D' FROM due ON CONFLICT DO NOTHING RETURNING ref_id
  )
  SELECT d.id, d.patient_id, d.valid_until FROM due d JOIN claimed c ON c.ref_id = d.id;
END $$;

/**
 * ROM 24 h antes: ahora devuelve también la cita, para que la clave de
 * idempotencia del aviso sea hash(appointment_id + trigger_type).
 */
DROP FUNCTION clinical_core.rom_dispatch_due(int, int[], text[]);
CREATE FUNCTION clinical_core.rom_dispatch_due(p_hours int, p_sessions int[], p_instruments text[])
RETURNS TABLE(assessment_id uuid, patient_id uuid, instrument text, session_number int, appointment_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
#variable_conflict use_column
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'JOBS_ONLY' USING ERRCODE = 'insufficient_privilege'; END IF;
  RETURN QUERY
  WITH due AS (
    SELECT a.id AS appt, a.patient_id, a.care_plan_id, a.session_number
      FROM clinical_core.appointments a
     WHERE a.status IN ('SCHEDULED','CONFIRMED')
       AND a.care_plan_id IS NOT NULL
       AND a.session_number = ANY(p_sessions)
       AND a.starts_at > now() AND a.starts_at <= now() + make_interval(hours => p_hours)
  ), ins AS (
    INSERT INTO clinical_core.rom_assessments AS r (patient_id, care_plan_id, instrument, session_number, status, sent_at)
    SELECT d.patient_id, d.care_plan_id, i::clinical_core."RomInstrument", d.session_number, 'SENT', now()
      FROM due d CROSS JOIN unnest(p_instruments) i
    ON CONFLICT (patient_id, care_plan_id, instrument, session_number) DO NOTHING
    RETURNING r.id, r.patient_id, r.care_plan_id, r.instrument::text AS instrument, r.session_number::int AS session_number)
  SELECT ins.id, ins.patient_id, ins.instrument, ins.session_number, d.appt
    FROM ins JOIN due d ON d.patient_id = ins.patient_id AND d.care_plan_id = ins.care_plan_id AND d.session_number = ins.session_number;
END $$;
REVOKE EXECUTE ON FUNCTION clinical_core.rom_dispatch_due(int, int[], text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.rom_dispatch_due(int, int[], text[]) TO koinonos_jobs;

/** Datos para decidir si una alerta de inactividad es de riesgo alto (créditos por vencer). */
CREATE OR REPLACE FUNCTION clinical_core.plan_risk_snapshot(p_plan uuid)
RETURNS TABLE(credits_left int, ends_at timestamptz, days_inactive int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT (SELECT coalesce(sum(clinical_core.plan_credits_left(cp.id, k::clinical_core."ServiceKind")), 0)::int
            FROM jsonb_object_keys(cp.sessions_total) k),
         cp.ends_at,
         (extract(epoch FROM now() - coalesce(
            (SELECT max(a.starts_at) FROM clinical_core.appointments a
              WHERE a.care_plan_id = cp.id AND a.starts_at <= now()), cp.started_at, cp.created_at)) / 86400)::int
    FROM clinical_core.care_plans cp
   WHERE cp.id = p_plan AND platform.ctx_is('SYSTEM')
$$;

-- -----------------------------------------------------------------------------
-- 7. Encuestas de calidad (bono de permanencia)
-- -----------------------------------------------------------------------------
CREATE TABLE clinical_core.specialist_nps_ratings (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id        uuid NOT NULL UNIQUE REFERENCES clinical_core.appointments(id) ON DELETE RESTRICT,
  specialist_id         uuid NOT NULL REFERENCES clinical_core.practitioners(id) ON DELETE RESTRICT,
  score_specialist_0_10 smallint NOT NULL CHECK (score_specialist_0_10 BETWEEN 0 AND 10),
  score_platform_0_10   smallint NOT NULL CHECK (score_platform_0_10 BETWEEN 0 AND 10),
  comment_encrypted     bytea,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX nps_specialist_idx ON clinical_core.specialist_nps_ratings (specialist_id, created_at);
ALTER TABLE clinical_core.specialist_nps_ratings ENABLE ROW LEVEL SECURITY;
-- Las tablas nuevas no heredan el GRANT masivo de la migración 0100.
GRANT SELECT ON clinical_core.specialist_nps_ratings TO koinonos_app;
-- Las respuestas individuales las ve solo la gestión; el profesional ve su resumen.
CREATE POLICY nps_read ON clinical_core.specialist_nps_ratings FOR SELECT
  USING (platform.ctx_is('FINANCE','ADMIN','SUPER_ADMIN','MEDICAL_DIRECTOR','SYSTEM'));
REVOKE INSERT, UPDATE, DELETE ON clinical_core.specialist_nps_ratings FROM koinonos_app;

/** Registro de una encuesta por el paciente (o su representante) sobre una sesión realizada. */
CREATE OR REPLACE FUNCTION clinical_core.submit_nps_rating(p_appointment uuid, p_specialist smallint, p_platform smallint, p_comment_enc bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE a clinical_core.appointments%ROWTYPE; v_id uuid;
BEGIN
  SELECT * INTO a FROM clinical_core.appointments WHERE id = p_appointment;
  IF NOT FOUND OR NOT clinical_core.is_own_patient(a.patient_id) THEN
    RAISE EXCEPTION 'NPS_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF a.status <> 'COMPLETED' THEN RAISE EXCEPTION 'NPS_SESSION_NOT_COMPLETED'; END IF;
  INSERT INTO clinical_core.specialist_nps_ratings (appointment_id, specialist_id, score_specialist_0_10, score_platform_0_10, comment_encrypted)
  VALUES (a.id, a.practitioner_id, p_specialist, p_platform, p_comment_enc)
  ON CONFLICT (appointment_id) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'NPS_ALREADY_SUBMITTED'; END IF;
  RETURN v_id;
END $$;

/** Resumen anual del propio profesional (sin comentarios ni pacientes). */
CREATE OR REPLACE FUNCTION clinical_core.my_rating_summary(p_year int)
RETURNS TABLE(ratings int, specialist_avg numeric, platform_avg numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT count(*)::int, round(avg(score_specialist_0_10), 2), round(avg(score_platform_0_10), 2)
    FROM clinical_core.specialist_nps_ratings r
   WHERE r.specialist_id = clinical_core.ctx_practitioner_id()
     AND extract(year FROM r.created_at AT TIME ZONE 'America/Santiago') = p_year
$$;

-- -----------------------------------------------------------------------------
-- Permisos de ejecución
-- -----------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION
  billing.plan_collected_clp(uuid),
  billing.plan_covers(uuid, bigint),
  billing.release_held_settlements(),
  clinical_core.prescription_state(uuid),
  clinical_core.practitioner_run_enc(uuid[]),
  clinical_core.claim_rx_expiry_alerts(int),
  clinical_core.record_prescription_signature(uuid, text, text, text),
  clinical_core.plan_risk_snapshot(uuid),
  clinical_core.submit_nps_rating(uuid, smallint, smallint, bytea),
  clinical_core.my_rating_summary(int)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  clinical_core.prescription_state(uuid),
  clinical_core.practitioner_run_enc(uuid[]),
  clinical_core.submit_nps_rating(uuid, smallint, smallint, bytea),
  clinical_core.my_rating_summary(int)
TO koinonos_app;

GRANT EXECUTE ON FUNCTION
  billing.release_held_settlements(),
  clinical_core.claim_rx_expiry_alerts(int),
  clinical_core.plan_risk_snapshot(uuid),
  clinical_core.record_prescription_signature(uuid, text, text, text)
TO koinonos_jobs;
