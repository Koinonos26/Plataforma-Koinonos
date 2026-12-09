-- Agente de gestión, etapa 1: informe diario de solo lectura.
--
-- El modelo de IA nunca consulta tablas. Recibe solo lo que devuelve
-- platform.agent_snapshot(): conteos, montos, fechas y códigos seudónimos
-- (P-xxxxxx para pacientes, PR-xxxxxx para profesionales). Sin nombres, RUT,
-- contactos ni contenido clínico. La función solo corre en contexto SYSTEM
-- (conexión koinonos_jobs).

CREATE TABLE platform.agent_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind           text NOT NULL DEFAULT 'DAILY_REPORT' CHECK (kind IN ('DAILY_REPORT')),
  -- OK: redactado por el modelo; FALLBACK: informe automático sin IA; FAILED: no se pudo generar.
  status         text NOT NULL CHECK (status IN ('OK','FALLBACK','FAILED')),
  model          text,
  snapshot       jsonb NOT NULL,
  report_md      text,
  input_tokens   integer,
  output_tokens  integer,
  note           text,
  requested_by   uuid,
  started_at     timestamptz(6) NOT NULL,
  finished_at    timestamptz(6) NOT NULL DEFAULT now()
);
CREATE INDEX agent_runs_recent_idx ON platform.agent_runs (finished_at DESC);
ALTER TABLE platform.agent_runs ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON platform.agent_runs TO koinonos_app;
REVOKE UPDATE, DELETE ON platform.agent_runs FROM koinonos_app;
CREATE POLICY agent_runs_read ON platform.agent_runs FOR SELECT USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));
CREATE POLICY agent_runs_insert ON platform.agent_runs FOR INSERT WITH CHECK (platform.ctx_is('SYSTEM'));

CREATE OR REPLACE FUNCTION platform.agent_code(p_prefix text, p_id uuid) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT p_prefix || '-' || upper(left(replace(p_id::text, '-', ''), 6)) $$;

CREATE OR REPLACE FUNCTION platform.agent_snapshot() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, platform, clinical_core, billing AS $$
DECLARE
  v_now   timestamptz := now();
  v_today date := (now() AT TIME ZONE 'America/Santiago')::date;
  v       jsonb;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;

  v := jsonb_build_object('generated_at', v_now, 'date_chile', v_today);

  -- Agenda de los próximos 7 días por estado y horas sin confirmar dentro de 48 h.
  v := v || jsonb_build_object('agenda_next_7d', coalesce((SELECT jsonb_object_agg(status, n) FROM (
           SELECT status::text, count(*) n FROM clinical_core.appointments
            WHERE starts_at >= v_now AND starts_at < v_now + interval '7 days' GROUP BY status) x), '{}'::jsonb));
  v := v || jsonb_build_object('unconfirmed_next_48h', (SELECT count(*) FROM clinical_core.appointments
            WHERE status = 'SCHEDULED' AND starts_at >= v_now AND starts_at < v_now + interval '48 hours'));

  -- Últimos 7 días: inasistencias y cancelaciones tardías.
  v := v || jsonb_build_object('last_7d', jsonb_build_object(
    'completed', (SELECT count(*) FROM clinical_core.appointments WHERE status = 'COMPLETED' AND starts_at >= v_now - interval '7 days' AND starts_at < v_now),
    'no_show', (SELECT count(*) FROM clinical_core.appointments WHERE status = 'NO_SHOW' AND starts_at >= v_now - interval '7 days' AND starts_at < v_now),
    'cancelled_late', (SELECT count(*) FROM clinical_core.appointments WHERE status = 'CANCELLED_LATE' AND starts_at >= v_now - interval '7 days' AND starts_at < v_now)));

  -- Cobros vencidos (pendientes o fallidos con fecha de vencimiento pasada).
  v := v || jsonb_build_object('overdue_payments', jsonb_build_object(
    'count', (SELECT count(*) FROM billing.payments WHERE status IN ('PENDING','FAILED') AND due_on < v_today),
    'total_clp', (SELECT coalesce(sum(amount_clp), 0) FROM billing.payments WHERE status IN ('PENDING','FAILED') AND due_on < v_today),
    'oldest', coalesce((SELECT jsonb_agg(x ORDER BY (x->>'days_overdue')::int DESC) FROM (
        SELECT jsonb_build_object('patient', CASE WHEN p.patient_id IS NULL THEN NULL ELSE platform.agent_code('P', p.patient_id) END,
                                  'amount_clp', p.amount_clp, 'days_overdue', v_today - p.due_on, 'status', p.status::text,
                                  'gateway', p.gateway::text, 'installment', p.installment_no) x
          FROM billing.payments p WHERE p.status IN ('PENDING','FAILED') AND p.due_on < v_today
         ORDER BY p.due_on ASC LIMIT 10) s), '[]'::jsonb)));

  -- Profesionales activos: horas disponibles y agendadas en los próximos 7 días.
  v := v || jsonb_build_object('practitioners_next_7d', coalesce((SELECT jsonb_agg(jsonb_build_object(
            'code', platform.agent_code('PR', id), 'profession', profession,
            'available_h', round(avail / 60.0, 1), 'booked_h', round(booked / 60.0, 1),
            'occupancy_pct', CASE WHEN avail > 0 THEN round(100.0 * booked / avail) END) ORDER BY profession, id) FROM (
        SELECT p.id, p.profession,
               coalesce((SELECT sum(extract(epoch FROM (least(b.ends_at, v_now + interval '7 days') - greatest(b.starts_at, v_now))) / 60)
                           FROM clinical_core.availability_blocks b
                          WHERE b.practitioner_id = p.id AND b.ends_at > v_now AND b.starts_at < v_now + interval '7 days'), 0) AS avail,
               coalesce((SELECT sum(extract(epoch FROM (a.ends_at - a.starts_at)) / 60) FROM clinical_core.appointments a
                          WHERE a.practitioner_id = p.id AND a.starts_at >= v_now AND a.starts_at < v_now + interval '7 days'
                            AND a.status NOT IN ('CANCELLED_BY_PATIENT','CANCELLED_BY_PROVIDER','CANCELLED_LATE')), 0) AS booked
          FROM clinical_core.practitioners p WHERE p.is_active) o), '[]'::jsonb));

  -- Incidencias de operación abiertas y avisos fallidos de la semana.
  v := v || jsonb_build_object('open_incidents', coalesce((SELECT jsonb_object_agg(kind, jsonb_build_object('n', n, 'oldest_h', oldest_h)) FROM (
           SELECT kind, count(*) n, round(extract(epoch FROM (v_now - min(created_at))) / 3600) oldest_h
             FROM platform.ops_incidents WHERE resolved_at IS NULL GROUP BY kind) x), '{}'::jsonb));
  v := v || jsonb_build_object('notices_failed_7d', (SELECT count(*) FROM clinical_core.notification_outbox
            WHERE status = 'FAILED' AND created_at > v_now - interval '7 days'));

  -- Seguridad: solo cuántas alertas siguen abiertas y su antigüedad. Las atiende el equipo clínico.
  v := v || jsonb_build_object('safety_open', jsonb_build_object(
    'count', (SELECT count(*) FROM clinical_core.safety_incidents WHERE status = 'OPEN'),
    'oldest_h', (SELECT round(extract(epoch FROM (v_now - min(created_at))) / 3600) FROM clinical_core.safety_incidents WHERE status = 'OPEN')));

  -- Proceso clínico, solo conteos por profesional: episodios abiertos hace más de 21 días sin plan firmado.
  v := v || jsonb_build_object('episodes_without_signed_plan_21d', coalesce((SELECT jsonb_agg(jsonb_build_object(
            'practitioner', platform.agent_code('PR', opened_by), 'count', n) ORDER BY n DESC) FROM (
        SELECT e.opened_by, count(*) n FROM clinical_core.care_episodes e
         WHERE e.status = 'OPEN' AND e.opened_at < v_now - interval '21 days'
           AND NOT EXISTS (SELECT 1 FROM clinical_core.treatment_plans t WHERE t.episode_id = e.id AND t.status = 'SIGNED')
         GROUP BY e.opened_by) x), '[]'::jsonb));

  -- Liquidaciones a profesionales pendientes de pago.
  v := v || jsonb_build_object('payouts_pending_clp', coalesce((SELECT sum(liquido_a_pagar_clp) FROM clinical_core.monthly_settlements
            WHERE status IN ('OPEN','CLOSED','NOTICE_SENT','INVOICE_RECEIVED','ROLLED_OVER')), 0));
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION platform.agent_snapshot() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.agent_snapshot() TO koinonos_jobs;
