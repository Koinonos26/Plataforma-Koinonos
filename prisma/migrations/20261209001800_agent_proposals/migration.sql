-- Agente de gestión, etapa 2: propuestas en bandeja.
--
-- El agente deja propuestas (llamar para confirmar una hora, recordar un pago,
-- pedir a un profesional que publique su horario, revisar incidencias…) y una
-- persona con rol ADMIN o SUPER_ADMIN las aprueba o descarta. En esta etapa
-- aprobar solo deja constancia: nada se envía. El envío llega en la etapa 3.
--
-- Resguardos:
--   - Las propuestas las inserta solo el proceso programado (SYSTEM).
--   - Los textos usan códigos seudónimos (P-xxxxxx, PR-xxxxxx); nombres y
--     contactos se completarían al enviar, nunca antes.
--   - Ningún paciente con una alerta de seguridad abierta recibe propuestas de
--     contacto administrativo: ese caso es exclusivo del equipo clínico.
--   - Propuestas y decisiones son de solo inserción (sin UPDATE ni DELETE).

CREATE TABLE platform.agent_proposals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id       uuid REFERENCES platform.agent_runs(id),
  kind         text NOT NULL CHECK (kind IN (
                 'CALL_TO_CONFIRM','PAYMENT_REMINDER','PUBLISH_SCHEDULE','SIGN_PLAN_REMINDER',
                 'REVIEW_INCIDENTS','SAFETY_ASSIGNMENT_CHECK')),
  -- A quién iría dirigida la acción si se aprueba.
  audience     text NOT NULL CHECK (audience IN ('PATIENT','PRACTITIONER','STAFF','CLINICAL_LEAD')),
  entity_type  text,
  entity_id    uuid,
  target_code  text,
  title        text NOT NULL,
  draft_md     text NOT NULL,
  rationale    text NOT NULL,
  dedup_key    text NOT NULL,
  expires_at   timestamptz(6) NOT NULL,
  created_at   timestamptz(6) NOT NULL DEFAULT now(),
  -- Las alertas de seguridad nunca generan contacto con pacientes.
  CHECK (kind <> 'SAFETY_ASSIGNMENT_CHECK' OR (audience = 'CLINICAL_LEAD' AND target_code IS NULL))
);
CREATE INDEX agent_proposals_recent_idx ON platform.agent_proposals (created_at DESC);
CREATE INDEX agent_proposals_dedup_idx ON platform.agent_proposals (dedup_key, created_at DESC);
ALTER TABLE platform.agent_proposals ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON platform.agent_proposals TO koinonos_app;
REVOKE UPDATE, DELETE ON platform.agent_proposals FROM koinonos_app;
CREATE POLICY agent_proposals_read ON platform.agent_proposals FOR SELECT USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));
CREATE POLICY agent_proposals_insert ON platform.agent_proposals FOR INSERT WITH CHECK (platform.ctx_is('SYSTEM'));

CREATE TABLE platform.agent_proposal_decisions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id  uuid NOT NULL UNIQUE REFERENCES platform.agent_proposals(id),
  decision     text NOT NULL CHECK (decision IN ('APPROVED','DISCARDED')),
  note         text CHECK (note IS NULL OR length(note) <= 500),
  decided_by   uuid NOT NULL,
  decided_at   timestamptz(6) NOT NULL DEFAULT now()
);
ALTER TABLE platform.agent_proposal_decisions ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON platform.agent_proposal_decisions TO koinonos_app;
REVOKE UPDATE, DELETE ON platform.agent_proposal_decisions FROM koinonos_app;
CREATE POLICY agent_decisions_read ON platform.agent_proposal_decisions FOR SELECT USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));
-- Decide una persona, a su nombre, y solo sobre propuestas vigentes.
CREATE POLICY agent_decisions_insert ON platform.agent_proposal_decisions FOR INSERT WITH CHECK (
  platform.ctx_is('ADMIN','SUPER_ADMIN')
  AND decided_by = platform.ctx_user_id()
  AND EXISTS (SELECT 1 FROM platform.agent_proposals p WHERE p.id = proposal_id AND p.expires_at > now()));

-- Candidatos a propuesta. Solo SYSTEM. Devuelve referencias internas
-- (entity_id) para que el servidor pueda actuar en la etapa 3, y códigos
-- seudónimos para lo que lee una persona. Nunca nombres, RUT ni contactos.
CREATE OR REPLACE FUNCTION platform.agent_proposal_candidates() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, platform, clinical_core, billing AS $$
DECLARE
  v_now   timestamptz := now();
  v_today date := (now() AT TIME ZONE 'America/Santiago')::date;
  v       jsonb := '[]'::jsonb;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;

  -- Horas sin confirmar entre 2 y 48 h: llamar al paciente (tarea del equipo).
  v := v || coalesce((SELECT jsonb_agg(jsonb_build_object(
          'kind', 'CALL_TO_CONFIRM', 'entity_type', 'appointment', 'entity_id', a.id,
          'target_code', platform.agent_code('P', a.patient_id),
          'facts', jsonb_build_object(
             'starts_at', a.starts_at,
             'starts_local', to_char(a.starts_at AT TIME ZONE 'America/Santiago', 'DD-MM-YYYY HH24:MI'),
             'practitioner', platform.agent_code('PR', a.practitioner_id),
             'modality', a.modality::text)) ORDER BY a.starts_at)
     FROM clinical_core.appointments a
    WHERE a.status = 'SCHEDULED' AND a.starts_at >= v_now + interval '2 hours' AND a.starts_at < v_now + interval '48 hours'
      AND NOT EXISTS (SELECT 1 FROM clinical_core.safety_incidents si WHERE si.patient_id = a.patient_id AND si.status = 'OPEN')), '[]'::jsonb);

  -- Cobros vencidos hace 3 días o más: el más antiguo de cada paciente.
  v := v || coalesce((SELECT jsonb_agg(jsonb_build_object(
          'kind', 'PAYMENT_REMINDER', 'entity_type', 'payment', 'entity_id', x.id,
          'target_code', platform.agent_code('P', x.patient_id),
          'facts', jsonb_build_object('amount_clp', x.amount_clp, 'days_overdue', v_today - x.due_on,
             'due_local', to_char(x.due_on, 'DD-MM-YYYY'), 'installment', x.installment_no,
             'patient_overdue_count', x.n, 'patient_overdue_clp', x.total)) ORDER BY x.due_on)
     FROM (SELECT DISTINCT ON (p.patient_id) p.id, p.patient_id, p.amount_clp, p.due_on, p.installment_no,
                  count(*) OVER (PARTITION BY p.patient_id) n, sum(p.amount_clp) OVER (PARTITION BY p.patient_id) total
             FROM billing.payments p
            WHERE p.status IN ('PENDING','FAILED') AND p.due_on <= v_today - 3 AND p.patient_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM clinical_core.safety_incidents si WHERE si.patient_id = p.patient_id AND si.status = 'OPEN')
            ORDER BY p.patient_id, p.due_on) x), '[]'::jsonb);

  -- Profesionales activos sin horario publicado para los próximos 7 días.
  v := v || coalesce((SELECT jsonb_agg(jsonb_build_object(
          'kind', 'PUBLISH_SCHEDULE', 'entity_type', 'practitioner', 'entity_id', p.id,
          'target_code', platform.agent_code('PR', p.id), 'facts', jsonb_build_object('profession', p.profession)) ORDER BY p.profession, p.id)
     FROM clinical_core.practitioners p
    WHERE p.is_active AND NOT EXISTS (SELECT 1 FROM clinical_core.availability_blocks b
            WHERE b.practitioner_id = p.id AND b.ends_at > v_now AND b.starts_at < v_now + interval '7 days')), '[]'::jsonb);

  -- Episodios abiertos hace más de 21 días sin plan firmado: solo el conteo.
  v := v || coalesce((SELECT jsonb_agg(jsonb_build_object(
          'kind', 'SIGN_PLAN_REMINDER', 'entity_type', 'practitioner', 'entity_id', x.opened_by,
          'target_code', platform.agent_code('PR', x.opened_by), 'facts', jsonb_build_object('count', x.n)) ORDER BY x.n DESC)
     FROM (SELECT e.opened_by, count(*) n FROM clinical_core.care_episodes e
            WHERE e.status = 'OPEN' AND e.opened_at < v_now - interval '21 days'
              AND NOT EXISTS (SELECT 1 FROM clinical_core.treatment_plans t WHERE t.episode_id = e.id AND t.status = 'SIGNED')
            GROUP BY e.opened_by) x), '[]'::jsonb);

  -- Incidencias de operación abiertas hace más de 24 h, por tipo.
  v := v || coalesce((SELECT jsonb_agg(jsonb_build_object(
          'kind', 'REVIEW_INCIDENTS', 'entity_type', 'ops_incident_kind', 'entity_id', NULL, 'target_code', NULL,
          'facts', jsonb_build_object('incident_kind', x.kind, 'count', x.n, 'oldest_h', x.oldest_h)) ORDER BY x.n DESC)
     FROM (SELECT kind, count(*) n, round(extract(epoch FROM (v_now - min(created_at))) / 3600) oldest_h
             FROM platform.ops_incidents WHERE resolved_at IS NULL AND created_at < v_now - interval '24 hours' GROUP BY kind) x), '[]'::jsonb);

  -- Alertas de seguridad abiertas: solo verificar asignación con el equipo clínico. Sin código de paciente.
  v := v || coalesce((SELECT jsonb_build_array(jsonb_build_object(
          'kind', 'SAFETY_ASSIGNMENT_CHECK', 'entity_type', NULL, 'entity_id', NULL, 'target_code', NULL,
          'facts', jsonb_build_object('count', count(*), 'oldest_h', round(extract(epoch FROM (v_now - min(created_at))) / 3600))))
     FROM clinical_core.safety_incidents WHERE status = 'OPEN' HAVING count(*) > 0), '[]'::jsonb);

  RETURN v;
END $$;
REVOKE ALL ON FUNCTION platform.agent_proposal_candidates() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.agent_proposal_candidates() TO koinonos_jobs;
