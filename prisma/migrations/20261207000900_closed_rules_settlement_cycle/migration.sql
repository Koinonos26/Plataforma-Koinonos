-- =============================================================================
-- Migración 0900 · Definiciones cerradas por Rodrigo (07-12-2026, 6 puntos)
--
--  1. SLA "24 horas hábiles": 24 horas reloj que no corren sábados, domingos
--     ni feriados nacionales (tabla editable platform.system_holidays). Una
--     alerta del viernes 17:00 vence el lunes hábil 17:00.
--  2. CRAFT Familias (8 sesiones de 90 min) con precio: CRAFT_GENERAL $160.000
--     y CRAFT_S6_PREFERENTE $120.000, ambos en 2 cuotas. Boleta exenta por
--     cuota y reparto al facilitador según la Escalera de Mérito.
--  3. Crisis y Duelo: retainer 25 UF con 2 contenciones acotadas; desde la 3ª,
--     12 UF con retainer o 15 UF on-demand; 60 UF compleja o multisede.
--     POR_COTIZAR solo para despliegues a medida o traslados con viáticos.
--  4. IDOK-42: textos v0.9-draft (DRAFT_WORKING_COPY); cada campaña congela
--     su instrument_version.
--  5. IDOK-42: cortes provisorios en snapshot por campaña (thresholds_json,
--     calibration_status). La base no contiene los cortes: los entrega la
--     configuración al crear la campaña.
--  6. Ciclo mensual: cierre, liquidación, aviso, recepción de boleta y
--     nóminas de pago 1 y 2 (clinical_core.monthly_settlements).
-- =============================================================================

-- =========================================================== 1. Feriados

ALTER TABLE platform.cl_holidays RENAME TO system_holidays;
DELETE FROM platform.system_holidays WHERE scope = 'REGIONAL';
ALTER TABLE platform.system_holidays DROP CONSTRAINT IF EXISTS cl_holidays_check;
ALTER TABLE platform.system_holidays DROP CONSTRAINT IF EXISTS cl_holidays_scope_check;
ALTER TABLE platform.system_holidays DROP COLUMN region;
-- NACIONAL: feriado legal de todo el país (cuenta para el SLA y para los bancos).
-- BANCARIO: día sin atención bancaria que no es feriado legal (31 de diciembre);
-- solo mueve las fechas de pago de las nóminas.
ALTER TABLE platform.system_holidays ADD CONSTRAINT system_holidays_scope_check CHECK (scope IN ('NACIONAL','BANCARIO'));
ALTER INDEX IF EXISTS platform.cl_holidays_pkey RENAME TO system_holidays_pkey;
GRANT UPDATE (name) ON platform.system_holidays TO koinonos_app;
CREATE POLICY holidays_update ON platform.system_holidays FOR UPDATE
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN')) WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN'));
COMMENT ON TABLE platform.system_holidays IS
  'Calendario oficial de feriados nacionales de Chile (editable por ADMIN). Los regionales no se registran.';

INSERT INTO platform.system_holidays (day, name, scope) VALUES
  ('2026-12-31', 'Feriado bancario de fin de año', 'BANCARIO'),
  ('2027-12-31', 'Feriado bancario de fin de año', 'BANCARIO')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION platform.is_business_day(p_day date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT extract(isodow FROM p_day) < 6
     AND NOT EXISTS (SELECT 1 FROM platform.system_holidays h WHERE h.day = p_day AND h.scope = 'NACIONAL')
$$;

/** Día hábil bancario: lunes a viernes, sin feriado nacional ni bancario. */
CREATE OR REPLACE FUNCTION platform.is_bank_business_day(p_day date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT extract(isodow FROM p_day) < 6
     AND NOT EXISTS (SELECT 1 FROM platform.system_holidays h WHERE h.day = p_day)
$$;

/** El mismo día si es hábil bancario; si no, el siguiente que lo sea. */
CREATE OR REPLACE FUNCTION platform.next_bank_business_day(p_day date) RETURNS date
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
DECLARE d date := p_day;
BEGIN
  FOR i IN 1..30 LOOP
    IF platform.is_bank_business_day(d) THEN RETURN d; END IF;
    d := d + 1;
  END LOOP;
  RAISE EXCEPTION 'BANK_DAY_OVERFLOW';
END $$;
GRANT EXECUTE ON FUNCTION platform.is_bank_business_day(date), platform.next_bank_business_day(date) TO koinonos_app;

COMMENT ON FUNCTION platform.add_business_hours(timestamptz, int) IS
  '24 horas hábiles = horas reloj que no corren sábados, domingos ni feriados nacionales (hora de Chile).';

-- ====================================================== 2. CRAFT con precio

ALTER TABLE clinical_core.craft_groups ALTER COLUMN sessions_planned SET DEFAULT 8;
ALTER TABLE clinical_core.craft_groups
  ADD COLUMN session_minutes smallint NOT NULL DEFAULT 90 CHECK (session_minutes BETWEEN 30 AND 180);

ALTER TABLE clinical_core.craft_enrollments
  ADD COLUMN price_code      text CHECK (price_code IN ('CRAFT_GENERAL','CRAFT_S6_PREFERENTE')),
  ADD COLUMN care_plan_id    uuid REFERENCES clinical_core.care_plans(id),
  -- Paciente del Plan S6 Libertad con quien la familia tiene vínculo (solo lo
  -- registra el equipo clínico; la persona inscrita no lo ve).
  ADD COLUMN s6_patient_id   uuid REFERENCES clinical_core.patients(id);

/** Tarifas CRAFT (fuente: koinonos.config.ts, ola1.craft.prices). */
CREATE TABLE clinical_core.craft_prices (
  code             text PRIMARY KEY CHECK (code IN ('CRAFT_GENERAL','CRAFT_S6_PREFERENTE')),
  total_clp        int NOT NULL CHECK (total_clp > 0),
  installments     smallint NOT NULL CHECK (installments BETWEEN 1 AND 12),
  installment_clp  int NOT NULL,
  CHECK (installment_clp * installments = total_clp)
);
INSERT INTO clinical_core.craft_prices VALUES
  ('CRAFT_GENERAL', 160000, 2, 80000),
  ('CRAFT_S6_PREFERENTE', 120000, 2, 60000);
ALTER TABLE clinical_core.craft_prices ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON clinical_core.craft_prices TO koinonos_app;
CREATE POLICY craft_prices_read ON clinical_core.craft_prices FOR SELECT USING (true);

/** ¿Tiene el paciente un Plan S6 Libertad activo? */
CREATE OR REPLACE FUNCTION clinical_core.has_active_s6(p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
  SELECT p_patient IS NOT NULL AND EXISTS (
    SELECT 1 FROM clinical_core.care_plans cp
     WHERE cp.patient_id = p_patient AND cp.plan_code = 'S6' AND cp.status = 'ACTIVE')
$$;

/**
 * Crea (o ajusta mientras no haya pagos) el plan de cobro de una inscripción:
 * un care_plan PRIVATE de 2 cuotas con el código de tarifa. Se cobra con la
 * misma pasarela que los demás planes.
 */
CREATE OR REPLACE FUNCTION clinical_core.craft_price_enrollment(p_enrollment uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, billing AS $$
DECLARE e clinical_core.craft_enrollments%ROWTYPE; pr clinical_core.craft_prices%ROWTYPE; v_code text; v_plan uuid;
BEGIN
  SELECT * INTO e FROM clinical_core.craft_enrollments WHERE id = p_enrollment FOR UPDATE;
  v_code := CASE WHEN clinical_core.has_active_s6(e.s6_patient_id) THEN 'CRAFT_S6_PREFERENTE' ELSE 'CRAFT_GENERAL' END;
  SELECT * INTO pr FROM clinical_core.craft_prices WHERE code = v_code;
  IF e.care_plan_id IS NULL THEN
    INSERT INTO clinical_core.care_plans (patient_id, plan_code, status, funding_source, list_price_clp, discount_clp,
                                          d0_credit_clp, net_price_clp, installments, sessions_total)
    VALUES (e.patient_id, v_code, 'PENDING_PAYMENT', 'PRIVATE', pr.total_clp, 0, 0, pr.total_clp, pr.installments, '{}')
    RETURNING id INTO v_plan;
    UPDATE clinical_core.craft_enrollments SET care_plan_id = v_plan, price_code = v_code WHERE id = p_enrollment;
  ELSIF e.price_code IS DISTINCT FROM v_code THEN
    IF EXISTS (SELECT 1 FROM billing.payments p WHERE p.care_plan_id = e.care_plan_id AND p.status IN ('PAID','AUTHORIZED')) THEN
      RAISE EXCEPTION 'CRAFT_PRICE_LOCKED';
    END IF;
    UPDATE clinical_core.care_plans SET plan_code = v_code, list_price_clp = pr.total_clp, net_price_clp = pr.total_clp,
           installments = pr.installments WHERE id = e.care_plan_id;
    UPDATE clinical_core.craft_enrollments SET price_code = v_code WHERE id = p_enrollment;
  END IF;
  RETURN v_code;
END $$;
REVOKE EXECUTE ON FUNCTION clinical_core.craft_price_enrollment(uuid), clinical_core.has_active_s6(uuid) FROM PUBLIC;

DROP FUNCTION clinical_core.craft_enroll(uuid, uuid, text, text);
/**
 * Inscribe a un familiar. Exige consentimiento vigente, cupo y grupo no
 * cerrado; agrega al facilitador al equipo de cuidado y crea el plan de cobro.
 * p_s6_patient: paciente del Plan S6 Libertad con quien la familia tiene
 * vínculo (tarifa preferente si su plan está activo).
 */
CREATE FUNCTION clinical_core.craft_enroll(p_group uuid, p_patient uuid, p_relation text, p_source text DEFAULT 'DIRECTO', p_s6_patient uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE g clinical_core.craft_groups%ROWTYPE; v_id uuid; v_code text;
BEGIN
  IF NOT clinical_core.can_manage_craft(p_group) THEN RAISE EXCEPTION 'CRAFT_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  SELECT * INTO g FROM clinical_core.craft_groups WHERE id = p_group FOR UPDATE;
  IF g.status = 'CLOSED' THEN RAISE EXCEPTION 'CRAFT_GROUP_CLOSED'; END IF;
  IF NOT clinical_core.has_valid_consent(p_patient) THEN RAISE EXCEPTION 'CONSENT_REQUIRED'; END IF;
  IF p_s6_patient IS NOT NULL AND (p_s6_patient = p_patient OR NOT clinical_core.has_active_s6(p_s6_patient)) THEN
    RAISE EXCEPTION 'CRAFT_S6_LINK_INVALID';
  END IF;
  IF (SELECT count(*) FROM clinical_core.craft_enrollments WHERE group_id = p_group AND status = 'ACTIVE') >= g.capacity THEN
    RAISE EXCEPTION 'CRAFT_GROUP_FULL';
  END IF;
  INSERT INTO clinical_core.craft_enrollments (group_id, patient_id, relation, referral_source, s6_patient_id)
  VALUES (p_group, p_patient, p_relation, CASE WHEN p_s6_patient IS NOT NULL THEN 'PLAN_S6' ELSE p_source END, p_s6_patient)
  RETURNING id INTO v_id;
  INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead)
  VALUES (p_patient, g.facilitator_id, false)
  ON CONFLICT (patient_id, practitioner_id) DO UPDATE SET ended_at = NULL;
  v_code := clinical_core.craft_price_enrollment(v_id);
  PERFORM audit_core.append('CLINICAL', 'CRAFT_ENROLLED', 'craft_enrollments', v_id::text, NULL, NULL,
    jsonb_build_object('group', p_group, 'source', p_source, 'price', v_code));
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION clinical_core.craft_join(p_group uuid, p_patient uuid, p_relation text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE g clinical_core.craft_groups%ROWTYPE; v_id uuid; v_source text; v_code text;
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
  v_code := clinical_core.craft_price_enrollment(v_id);
  PERFORM audit_core.append('CLINICAL', 'CRAFT_JOINED', 'craft_enrollments', v_id::text, NULL, NULL,
    jsonb_build_object('group', p_group, 'price', v_code));
  RETURN v_id;
END $$;

/**
 * El equipo registra (o quita) el vínculo con un paciente S6 activo. La tarifa
 * se recalcula mientras no haya cuotas pagadas.
 */
CREATE OR REPLACE FUNCTION clinical_core.craft_link_s6(p_enrollment uuid, p_s6_patient uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE e clinical_core.craft_enrollments%ROWTYPE; v_code text;
BEGIN
  SELECT * INTO e FROM clinical_core.craft_enrollments WHERE id = p_enrollment;
  IF NOT FOUND OR NOT clinical_core.can_manage_craft(e.group_id) THEN RAISE EXCEPTION 'CRAFT_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF p_s6_patient IS NOT NULL AND (p_s6_patient = e.patient_id OR NOT clinical_core.has_active_s6(p_s6_patient)) THEN
    RAISE EXCEPTION 'CRAFT_S6_LINK_INVALID';
  END IF;
  UPDATE clinical_core.craft_enrollments SET s6_patient_id = p_s6_patient,
         referral_source = CASE WHEN p_s6_patient IS NOT NULL THEN 'PLAN_S6' WHEN referral_source = 'PLAN_S6' THEN 'DIRECTO' ELSE referral_source END
   WHERE id = p_enrollment;
  v_code := clinical_core.craft_price_enrollment(p_enrollment);
  PERFORM audit_core.append('CLINICAL', 'CRAFT_S6_LINK', 'craft_enrollments', p_enrollment::text, NULL, NULL,
    jsonb_build_object('linked', p_s6_patient IS NOT NULL, 'price', v_code));
  RETURN v_code;
END $$;

DROP FUNCTION clinical_core.craft_open_groups();
CREATE FUNCTION clinical_core.craft_open_groups()
RETURNS TABLE(id uuid, title text, starts_on date, sessions_planned int, session_minutes int, modality text, seats_left int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
  SELECT g.id, g.title, g.starts_on, g.sessions_planned::int, g.session_minutes::int, g.modality,
         (g.capacity - (SELECT count(*) FROM clinical_core.craft_enrollments e WHERE e.group_id = g.id AND e.status = 'ACTIVE'))::int
  FROM clinical_core.craft_groups g
  WHERE g.status <> 'CLOSED'
  ORDER BY g.starts_on
$$;

/**
 * Liquidación de una cuota CRAFT pagada: línea para el facilitador con la
 * Escalera de Mérito sobre el monto cobrado y boleta exenta (tipo 41) de la
 * cuota para la familia. Idempotente por pago. Solo SYSTEM (proceso craft-settle
 * o confirmación de la pasarela).
 */
CREATE OR REPLACE FUNCTION billing.record_craft_settlement(
  p_payment uuid, p_share_base numeric, p_share_senior numeric, p_share_leader numeric,
  p_bhe_retention numeric, p_society_retention numeric
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core, platform AS $$
DECLARE
  pay billing.payments%ROWTYPE; e clinical_core.craft_enrollments%ROWTYPE; g clinical_core.craft_groups%ROWTYPE;
  f billing.specialist_finance_profiles%ROWTYPE; v_share numeric; v_ret numeric; v_gross int; v_ret_clp int; v_id uuid;
  v_key text := 'settle:craft:' || p_payment::text;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  SELECT id INTO v_id FROM billing.specialist_settlement_lines WHERE idempotency_key = v_key;
  IF FOUND THEN RETURN v_id; END IF;
  SELECT * INTO pay FROM billing.payments WHERE id = p_payment;
  IF NOT FOUND OR pay.status <> 'PAID' THEN RAISE EXCEPTION 'CRAFT_PAYMENT_NOT_PAID'; END IF;
  SELECT * INTO e FROM clinical_core.craft_enrollments WHERE care_plan_id = pay.care_plan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CRAFT_PAYMENT_NOT_CRAFT'; END IF;
  SELECT * INTO g FROM clinical_core.craft_groups WHERE id = e.group_id;

  INSERT INTO billing.specialist_finance_profiles (practitioner_id) VALUES (g.facilitator_id) ON CONFLICT (practitioner_id) DO NOTHING;
  SELECT * INTO f FROM billing.specialist_finance_profiles WHERE practitioner_id = g.facilitator_id;
  v_share := CASE f.merit_level WHEN 'LEADER' THEN p_share_leader WHEN 'SENIOR' THEN p_share_senior ELSE p_share_base END;
  v_ret := CASE f.tax_regime WHEN 'PROFESSIONAL_SOCIETY' THEN p_society_retention ELSE p_bhe_retention END;
  v_gross := round(pay.amount_clp * v_share / 100.0);
  v_ret_clp := round(v_gross * v_ret / 100.0);

  INSERT INTO billing.specialist_settlement_lines (idempotency_key, practitioner_id, appointment_id, care_plan_id, period,
      net_collected_clp, share_pct, gross_fee_clp, retention_pct, retention_clp, net_payable_clp, is_no_show, accrual_status)
  VALUES (v_key, g.facilitator_id, NULL, pay.care_plan_id, date_trunc('month', coalesce(pay.paid_at, now()) AT TIME ZONE 'America/Santiago')::date,
          pay.amount_clp, v_share, v_gross, v_ret, v_ret_clp, v_gross - v_ret_clp, false, 'ACCRUED')
  RETURNING id INTO v_id;

  INSERT INTO billing.dte_documents (idempotency_key, issuer, dte_type, status, net_clp, exempt_clp, total_clp, description, payment_id)
  VALUES ('b41:craft:' || p_payment::text, 'SPA', 41, 'QUEUED', 0, pay.amount_clp, pay.amount_clp,
          format('CRAFT Familias (8 sesiones grupales), cuota %s de %s', coalesce(pay.installment_no, 1),
                 (SELECT installments FROM clinical_core.care_plans WHERE id = pay.care_plan_id)),
          p_payment)
  ON CONFLICT (idempotency_key) DO NOTHING;
  RETURN v_id;
END $$;

/** Estado de pago por inscripción, para el facilitador (sin montos de otros planes). */
CREATE OR REPLACE FUNCTION clinical_core.craft_payment_status(p_group uuid)
RETURNS TABLE(enrollment_id uuid, paid_installments int, paid_clp int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, billing, platform AS $$
BEGIN
  IF NOT (clinical_core.can_manage_craft(p_group) OR platform.ctx_is('ADMIN','SUPER_ADMIN','FINANCE')) THEN
    RAISE EXCEPTION 'CRAFT_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT e.id, count(p.id)::int, coalesce(sum(p.amount_clp), 0)::int
    FROM clinical_core.craft_enrollments e
    LEFT JOIN billing.payments p ON p.care_plan_id = e.care_plan_id AND p.status = 'PAID'
   WHERE e.group_id = p_group
   GROUP BY e.id;
END $$;
REVOKE EXECUTE ON FUNCTION clinical_core.craft_payment_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.craft_payment_status(uuid) TO koinonos_app;

/** Pagos CRAFT confirmados que aún no tienen línea de liquidación. */
CREATE OR REPLACE FUNCTION billing.craft_payments_to_settle() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core, platform AS $$
  SELECT p.id FROM billing.payments p
    JOIN clinical_core.craft_enrollments e ON e.care_plan_id = p.care_plan_id
   WHERE platform.ctx_is('SYSTEM') AND p.status = 'PAID'
     AND NOT EXISTS (SELECT 1 FROM billing.specialist_settlement_lines l WHERE l.idempotency_key = 'settle:craft:' || p.id::text)
   ORDER BY p.paid_at
$$;

REVOKE EXECUTE ON FUNCTION clinical_core.craft_enroll(uuid, uuid, text, text, uuid), clinical_core.craft_link_s6(uuid, uuid),
  clinical_core.craft_open_groups(), billing.record_craft_settlement(uuid, numeric, numeric, numeric, numeric, numeric),
  billing.craft_payments_to_settle() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.craft_enroll(uuid, uuid, text, text, uuid), clinical_core.craft_link_s6(uuid, uuid),
  clinical_core.craft_open_groups(), billing.record_craft_settlement(uuid, numeric, numeric, numeric, numeric, numeric),
  billing.craft_payments_to_settle() TO koinonos_app;

-- ================================================ 3. Crisis: tarifas cerradas

/** Tarifas vigentes en UF (fuente: koinonos.config.ts, ola1.crisisGrief). */
CREATE TABLE clinical_core.crisis_tariffs (
  effective_from               date PRIMARY KEY,
  extra_brief_with_retainer_uf numeric(6,2) NOT NULL CHECK (extra_brief_with_retainer_uf > 0),
  brief_on_demand_uf           numeric(6,2) NOT NULL CHECK (brief_on_demand_uf > 0),
  complex_uf                   numeric(6,2) NOT NULL CHECK (complex_uf > 0)
);
INSERT INTO clinical_core.crisis_tariffs VALUES ('2026-01-01', 12, 15, 60);
ALTER TABLE clinical_core.crisis_tariffs ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON clinical_core.crisis_tariffs TO koinonos_app;
CREATE POLICY crisis_tariffs_read ON clinical_core.crisis_tariffs FOR SELECT USING (true);

ALTER TABLE clinical_core.crisis_activations DROP CONSTRAINT crisis_activations_kind_check;
ALTER TABLE clinical_core.crisis_activations ADD CONSTRAINT crisis_activations_kind_check
  CHECK (kind IN ('BRIEF_CONTAINMENT','COMPLEX_DEPLOYMENT','CUSTOM_DEPLOYMENT'));
ALTER TABLE clinical_core.crisis_activations
  ADD COLUMN pricing_status text NOT NULL DEFAULT 'TARIFA_FIJA'
    CHECK (pricing_status IN ('INCLUIDA_RETAINER','TARIFA_FIJA','POR_COTIZAR')),
  ADD COLUMN custom_reason text CHECK (custom_reason IS NULL OR custom_reason IN ('MULTI_SEMANA','TRASLADO_VIATICOS')),
  ADD CONSTRAINT crisis_custom_reason CHECK ((kind = 'CUSTOM_DEPLOYMENT') = (custom_reason IS NOT NULL)),
  ADD CONSTRAINT crisis_quote_only_custom CHECK ((pricing_status = 'POR_COTIZAR') = (kind = 'CUSTOM_DEPLOYMENT')),
  ADD CONSTRAINT crisis_price_present CHECK ((billable_uf IS NULL) = (pricing_status = 'POR_COTIZAR'));
UPDATE clinical_core.crisis_activations SET pricing_status = 'INCLUIDA_RETAINER' WHERE billable_uf = 0;

DROP FUNCTION clinical_core.crisis_pricing(uuid, text, timestamptz, uuid);
/**
 * Precio de una activación (UF):
 *   compleja o multisede (2+ sedes)          60 UF
 *   acotada con retainer vigente              incluida hasta 2 por período; desde la 3ª, 12 UF
 *   acotada sin retainer (on-demand)          15 UF
 *   despliegue a medida (varias semanas o traslado con viáticos)  POR_COTIZAR
 */
CREATE FUNCTION clinical_core.crisis_pricing(p_org uuid, p_kind text, p_sites int, p_at timestamptz, p_exclude uuid DEFAULT NULL)
RETURNS TABLE(retainer_id uuid, kind text, billable_uf numeric, pricing_status text, note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
DECLARE r clinical_core.crisis_retainers%ROWTYPE; t clinical_core.crisis_tariffs%ROWTYPE; v_used int;
  v_day date := (p_at AT TIME ZONE 'America/Santiago')::date;
  v_kind text := CASE WHEN p_kind = 'BRIEF_CONTAINMENT' AND coalesce(p_sites, 0) >= 2 THEN 'COMPLEX_DEPLOYMENT' ELSE p_kind END;
BEGIN
  SELECT * INTO r FROM clinical_core.crisis_retainers x
   WHERE x.organization_id = p_org AND v_day BETWEEN x.valid_from AND x.valid_until;
  SELECT * INTO t FROM clinical_core.crisis_tariffs x WHERE x.effective_from <= v_day ORDER BY x.effective_from DESC LIMIT 1;
  IF v_kind = 'CUSTOM_DEPLOYMENT' THEN
    RETURN QUERY SELECT r.id, v_kind, NULL::numeric, 'POR_COTIZAR'::text,
      'Despliegue a medida (varias semanas o traslado presencial con viáticos): por cotizar.'::text;
  ELSIF v_kind = 'COMPLEX_DEPLOYMENT' THEN
    RETURN QUERY SELECT r.id, v_kind, t.complex_uf, 'TARIFA_FIJA'::text,
      CASE WHEN p_kind = 'BRIEF_CONTAINMENT' THEN format('Contención en %s sedes: se factura como intervención multisede (%s UF).', p_sites, trim_scale(t.complex_uf))
           ELSE format('Intervención compleja o multisede: %s UF por evento.', trim_scale(t.complex_uf)) END;
  ELSIF r.id IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, v_kind, t.brief_on_demand_uf, 'TARIFA_FIJA'::text,
      format('Sin retainer vigente: contención acotada on-demand, %s UF.', trim_scale(t.brief_on_demand_uf));
  ELSE
    SELECT count(*) INTO v_used FROM clinical_core.crisis_activations a
     WHERE a.retainer_id = r.id AND a.kind = 'BRIEF_CONTAINMENT' AND a.id IS DISTINCT FROM p_exclude;
    IF v_used < r.included_interventions THEN
      RETURN QUERY SELECT r.id, v_kind, 0.00::numeric, 'INCLUIDA_RETAINER'::text,
        format('Incluida en el retainer (%s de %s).', v_used + 1, r.included_interventions);
    ELSE
      RETURN QUERY SELECT r.id, v_kind, t.extra_brief_with_retainer_uf, 'TARIFA_FIJA'::text,
        format('Contención N° %s del período del retainer: tarifa pre-acordada de %s UF.', v_used + 1, trim_scale(t.extra_brief_with_retainer_uf));
    END IF;
  END IF;
END $$;

DROP FUNCTION clinical_core.request_crisis_activation(uuid, text, text, text[], text);
CREATE FUNCTION clinical_core.request_crisis_activation(p_org uuid, p_kind text, p_event text, p_sites text[], p_summary text, p_custom_reason text DEFAULT NULL)
RETURNS TABLE(activation_id uuid, sla_due_at timestamptz, kind text, billable_uf numeric, pricing_status text, billing_note text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE v_id uuid; v_due timestamptz := platform.add_business_hours(now(), 24); p record;
  v_sites text[] := ARRAY(SELECT DISTINCT trim(s) FROM unnest(coalesce(p_sites, '{}')) s WHERE trim(s) <> '');
BEGIN
  IF NOT (platform.ctx_is('ADMIN','SUPER_ADMIN','MEDICAL_DIRECTOR') OR platform.ctx_is_org_admin(p_org)) THEN
    RAISE EXCEPTION 'CRISIS_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF (p_kind = 'CUSTOM_DEPLOYMENT') <> (p_custom_reason IS NOT NULL) THEN RAISE EXCEPTION 'CRISIS_CUSTOM_REASON'; END IF;
  SELECT * INTO p FROM clinical_core.crisis_pricing(p_org, p_kind, coalesce(array_length(v_sites, 1), 0), now());
  INSERT INTO clinical_core.crisis_activations (organization_id, retainer_id, kind, event_type, sites, summary, requested_by,
      sla_due_at, billable_uf, pricing_status, custom_reason, billing_note)
  VALUES (p_org, p.retainer_id, p.kind, p_event, v_sites, trim(p_summary), platform.ctx_user_id(),
      v_due, p.billable_uf, p.pricing_status, p_custom_reason, p.note)
  RETURNING id INTO v_id;
  PERFORM audit_core.append('CLINICAL', 'CRISIS_REQUESTED', 'crisis_activations', v_id::text, NULL, NULL,
    jsonb_build_object('kind', p.kind, 'event', p_event, 'sla_due_at', v_due, 'pricing', p.pricing_status));
  RETURN QUERY SELECT v_id, v_due, p.kind::text, p.billable_uf, p.pricing_status::text, p.note::text;
END $$;

DROP FUNCTION clinical_core.crisis_advance(uuid, text, text);
CREATE FUNCTION clinical_core.crisis_advance(p_id uuid, p_action text, p_kind text DEFAULT NULL, p_custom_reason text DEFAULT NULL)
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
      IF p_kind IS NULL OR (p_kind = a.kind AND p_custom_reason IS NOT DISTINCT FROM a.custom_reason) THEN RAISE EXCEPTION 'CRISIS_KIND_UNCHANGED'; END IF;
      IF (p_kind = 'CUSTOM_DEPLOYMENT') <> (p_custom_reason IS NOT NULL) THEN RAISE EXCEPTION 'CRISIS_CUSTOM_REASON'; END IF;
      IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN','MEDICAL_DIRECTOR') THEN RAISE EXCEPTION 'CRISIS_FORBIDDEN' USING ERRCODE = '42501'; END IF;
      SELECT * INTO p FROM clinical_core.crisis_pricing(a.organization_id, p_kind, coalesce(array_length(a.sites, 1), 0), a.requested_at, a.id);
      UPDATE clinical_core.crisis_activations
         SET kind = p.kind, retainer_id = p.retainer_id, billable_uf = p.billable_uf, pricing_status = p.pricing_status,
             custom_reason = p_custom_reason, billing_note = p.note
       WHERE id = p_id;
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

REVOKE EXECUTE ON FUNCTION clinical_core.crisis_pricing(uuid, text, int, timestamptz, uuid),
  clinical_core.request_crisis_activation(uuid, text, text, text[], text, text), clinical_core.crisis_advance(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.request_crisis_activation(uuid, text, text, text[], text, text),
  clinical_core.crisis_advance(uuid, text, text, text) TO koinonos_app;

-- ======================================== 4-5. IDOK-42: versión y cortes

ALTER TABLE org_anonymous.idok_items RENAME COLUMN text_status TO status;
ALTER TABLE org_anonymous.idok_items DROP CONSTRAINT IF EXISTS idok_items_text_status_check;
ALTER TABLE org_anonymous.idok_items ALTER COLUMN status DROP DEFAULT;
ALTER TABLE org_anonymous.idok_items DISABLE TRIGGER idok_item_guard;
UPDATE org_anonymous.idok_items SET status = 'DRAFT_WORKING_COPY';
ALTER TABLE org_anonymous.idok_items ENABLE TRIGGER idok_item_guard;
ALTER TABLE org_anonymous.idok_items
  ALTER COLUMN status SET DEFAULT 'DRAFT_WORKING_COPY',
  ADD CONSTRAINT idok_items_status_check CHECK (status IN ('DRAFT_WORKING_COPY','OFFICIAL')),
  ADD COLUMN instrument_version text NOT NULL DEFAULT 'v0.9-draft' CHECK (instrument_version ~ '^v[0-9]+\.[0-9]+(-[a-z0-9]+)?$');

/**
 * Textos por versión del instrumento. Una versión nueva (por ejemplo, los
 * textos oficiales) se carga con sus 42 filas; los códigos, bloques, escalas e
 * inversiones no cambian entre versiones, así las respuestas siguen siendo
 * comparables por ítem, y cada campaña muestra y reporta su versión congelada.
 */
CREATE TABLE org_anonymous.idok_item_texts (
  instrument_version text NOT NULL CHECK (instrument_version ~ '^v[0-9]+\.[0-9]+(-[a-z0-9]+)?$'),
  code               text NOT NULL REFERENCES org_anonymous.idok_items(code),
  text               text NOT NULL CHECK (length(text) BETWEEN 5 AND 300),
  status             text NOT NULL CHECK (status IN ('DRAFT_WORKING_COPY','OFFICIAL')),
  loaded_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instrument_version, code)
);
INSERT INTO org_anonymous.idok_item_texts (instrument_version, code, text, status)
SELECT 'v0.9-draft', code, text, 'DRAFT_WORKING_COPY' FROM org_anonymous.idok_items;
ALTER TABLE org_anonymous.idok_item_texts ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON org_anonymous.idok_item_texts TO koinonos_app;
CREATE POLICY idok_texts_read ON org_anonymous.idok_item_texts FOR SELECT USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM'));
CREATE POLICY idok_texts_insert ON org_anonymous.idok_item_texts FOR INSERT WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN'));
REVOKE ALL ON org_anonymous.idok_item_texts FROM koinonos_survey;

ALTER TABLE org_anonymous.idok_campaigns
  ADD COLUMN instrument_version text,
  ADD COLUMN thresholds_json    jsonb,
  ADD COLUMN calibration_status text CHECK (calibration_status IN ('PROVISIONAL','CALIBRATED'));
UPDATE org_anonymous.idok_campaigns SET instrument_version = 'v0.9-draft',
  thresholds_json = '{"scale":{"min":1,"max":5},"orientation":"RISK_HIGHER_IS_WORSE","decimals":1,"cuts":[{"band":"VERDE","min":1.0,"max":2.2},{"band":"AMARILLO","min":2.3,"max":3.3},{"band":"ROJO","min":3.4,"max":5.0}]}',
  calibration_status = 'PROVISIONAL';
ALTER TABLE org_anonymous.idok_campaigns
  ALTER COLUMN instrument_version SET NOT NULL,
  ALTER COLUMN thresholds_json SET NOT NULL,
  ALTER COLUMN calibration_status SET NOT NULL;

/** Estructura mínima de los cortes (los valores vienen de la configuración). */
CREATE OR REPLACE FUNCTION org_anonymous.valid_thresholds(t jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(t -> 'cuts') = 'array'
     AND jsonb_array_length(t -> 'cuts') >= 2
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(t -> 'cuts') c
                     WHERE jsonb_typeof(c -> 'band') <> 'string' OR jsonb_typeof(c -> 'min') <> 'number'
                        OR jsonb_typeof(c -> 'max') <> 'number' OR (c ->> 'min')::numeric > (c ->> 'max')::numeric)
$$;
ALTER TABLE org_anonymous.idok_campaigns ADD CONSTRAINT idok_thresholds_shape CHECK (org_anonymous.valid_thresholds(thresholds_json));

/** La versión del instrumento y los cortes de una campaña no cambian después de crearla. */
CREATE OR REPLACE FUNCTION org_anonymous.campaign_snapshot_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.instrument_version <> OLD.instrument_version OR NEW.thresholds_json <> OLD.thresholds_json THEN
    RAISE EXCEPTION 'IDOK_SNAPSHOT_IMMUTABLE';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER idok_campaign_snapshot BEFORE UPDATE ON org_anonymous.idok_campaigns
  FOR EACH ROW EXECUTE FUNCTION org_anonymous.campaign_snapshot_guard();

/** Una versión de textos usada por alguna campaña ya no se modifica. */
CREATE OR REPLACE FUNCTION org_anonymous.item_text_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'IDOK_TEXT_VERSION_IMMUTABLE';
END $$;
CREATE TRIGGER idok_item_text_guard BEFORE UPDATE OR DELETE ON org_anonymous.idok_item_texts
  FOR EACH ROW EXECUTE FUNCTION org_anonymous.item_text_guard();

DROP FUNCTION org_anonymous.create_idok_campaign(uuid, text, date, date, boolean, text[]);
CREATE FUNCTION org_anonymous.create_idok_campaign(
  p_client uuid, p_title text, p_opens date, p_closes date, p_pastoral boolean, p_units text[],
  p_instrument_version text, p_thresholds jsonb, p_calibration text
) RETURNS TABLE(campaign_id uuid, qr_token text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, org_anonymous, platform, audit_core AS $$
DECLARE v_id uuid; v_token text; u text;
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN') THEN RAISE EXCEPTION 'IDOK_ADMIN_ONLY' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM platform.organizations o WHERE o.id = p_client AND o.is_active) THEN
    RAISE EXCEPTION 'IDOK_CLIENT_NOT_FOUND';
  END IF;
  IF coalesce(array_length(p_units, 1), 0) = 0 THEN RAISE EXCEPTION 'IDOK_UNITS_REQUIRED'; END IF;
  IF (SELECT count(*) FROM org_anonymous.idok_item_texts t WHERE t.instrument_version = p_instrument_version)
     <> (SELECT count(*) FROM org_anonymous.idok_items) THEN
    RAISE EXCEPTION 'IDOK_VERSION_INCOMPLETE';
  END IF;
  IF p_thresholds IS NULL OR NOT org_anonymous.valid_thresholds(p_thresholds) THEN RAISE EXCEPTION 'IDOK_THRESHOLDS_INVALID'; END IF;
  v_token := org_anonymous.random_code('Q', 4);
  INSERT INTO org_anonymous.idok_campaigns (client_ref, title, qr_token, opens_on, closes_on, includes_pastoral,
                                            instrument_version, thresholds_json, calibration_status)
  VALUES (p_client, p_title, v_token, p_opens, p_closes, p_pastoral, p_instrument_version, p_thresholds, p_calibration)
  RETURNING id INTO v_id;
  FOREACH u IN ARRAY p_units LOOP
    INSERT INTO org_anonymous.idok_units (campaign_id, label) VALUES (v_id, trim(u));
  END LOOP;
  PERFORM audit_core.append('IDOK_DO', 'IDOK_CAMPAIGN_CREATED', 'idok_campaigns', v_id::text, NULL, NULL,
    jsonb_build_object('units', array_length(p_units, 1), 'pastoral', p_pastoral, 'version', p_instrument_version, 'calibration', p_calibration));
  RETURN QUERY SELECT v_id, v_token;
END $$;
REVOKE EXECUTE ON FUNCTION org_anonymous.create_idok_campaign(uuid, text, date, date, boolean, text[], text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.create_idok_campaign(uuid, text, date, date, boolean, text[], text, jsonb, text) TO koinonos_app;

/** Formulario público del QR, con los textos de la versión congelada de la campaña. */
CREATE OR REPLACE FUNCTION org_anonymous.survey_form(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, org_anonymous AS $$
  SELECT jsonb_build_object(
    'title', c.title,
    'opensOn', c.opens_on, 'closesOn', c.closes_on,
    'isOpen', (now() AT TIME ZONE 'America/Santiago')::date BETWEEN c.opens_on AND c.closes_on,
    'includesPastoral', c.includes_pastoral,
    'instrumentVersion', c.instrument_version,
    'units', (SELECT jsonb_agg(jsonb_build_object('id', u.id, 'label', u.label) ORDER BY u.label)
                FROM org_anonymous.idok_units u WHERE u.campaign_id = c.id),
    'items', (SELECT jsonb_agg(jsonb_build_object('code', i.code, 'block', i.block, 'text', t.text,
                       'min', i.scale_min, 'max', i.scale_max, 'collaboratorsOnly', i.collaborators_only)
                     ORDER BY CASE i.block WHEN 'BAT12' THEN 1 WHEN 'AWS12' THEN 2 WHEN 'HOL8' THEN 3
                                           WHEN 'RUMOR_KARIN' THEN 4 ELSE 5 END, i.position)
                FROM org_anonymous.idok_items i
                JOIN org_anonymous.idok_item_texts t ON t.code = i.code AND t.instrument_version = c.instrument_version
               WHERE i.block <> 'PASTORAL' OR c.includes_pastoral))
  FROM org_anonymous.idok_campaigns c WHERE c.qr_token = upper(trim(p_token))
$$;

-- =================================== 6. Ciclo mensual de liquidación y pago

/** Datos de la empresa receptora de las boletas de los profesionales. */
CREATE TABLE billing.company_profile (
  key         text PRIMARY KEY CHECK (key = 'SPA'),
  legal_name  text NOT NULL,
  rut         text NOT NULL CHECK (rut ~ '^[0-9]{1,2}\.[0-9]{3}\.[0-9]{3}-[0-9K]$')
);
INSERT INTO billing.company_profile VALUES ('SPA', 'Koinonos SpA', '78.432.617-9');
ALTER TABLE billing.company_profile ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON billing.company_profile TO koinonos_app;
CREATE POLICY company_read ON billing.company_profile FOR SELECT USING (true);

/** RUT sin puntos, con guion y DV en mayúscula: 78432617-9. */
CREATE OR REPLACE FUNCTION billing.norm_rut(p text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p IS NULL THEN NULL ELSE
    regexp_replace(upper(regexp_replace(p, '[^0-9kK]', '', 'g')), '^0*([0-9]+)([0-9K])$', '\1-\2') END
$$;

/** Cuenta bancaria de pago del profesional. El número va cifrado por la aplicación (AES-256-GCM). */
CREATE TABLE billing.specialist_payout_accounts (
  practitioner_id     uuid PRIMARY KEY REFERENCES clinical_core.practitioners(id),
  holder_name         text NOT NULL CHECK (length(holder_name) BETWEEN 3 AND 120),
  holder_rut          text NOT NULL CHECK (holder_rut ~ '^[0-9]{1,8}-[0-9K]$'),
  bank_name           text NOT NULL CHECK (length(bank_name) BETWEEN 3 AND 60),
  account_type        text NOT NULL CHECK (account_type IN ('CORRIENTE','VISTA','RUT','AHORRO')),
  account_number_enc  bytea NOT NULL,
  account_last4       char(4) NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE billing.specialist_payout_accounts ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON billing.specialist_payout_accounts TO koinonos_app;
CREATE POLICY payout_read ON billing.specialist_payout_accounts FOR SELECT
  USING (practitioner_id = clinical_core.ctx_practitioner_id() OR platform.ctx_is('FINANCE','SUPER_ADMIN','SYSTEM'));
CREATE POLICY payout_insert ON billing.specialist_payout_accounts FOR INSERT
  WITH CHECK (practitioner_id = clinical_core.ctx_practitioner_id());
CREATE POLICY payout_update ON billing.specialist_payout_accounts FOR UPDATE
  USING (practitioner_id = clinical_core.ctx_practitioner_id()) WITH CHECK (practitioner_id = clinical_core.ctx_practitioner_id());

CREATE SEQUENCE clinical_core.monthly_settlement_no_seq START 1001;

CREATE TABLE clinical_core.monthly_settlements (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_no             bigint NOT NULL UNIQUE DEFAULT nextval('clinical_core.monthly_settlement_no_seq'),
  practitioner_id           uuid NOT NULL REFERENCES clinical_core.practitioners(id),
  period                    date NOT NULL CHECK (period = date_trunc('month', period)::date),
  status                    text NOT NULL DEFAULT 'OPEN'
                            CHECK (status IN ('OPEN','CLOSED','NOTICE_SENT','INVOICE_RECEIVED','PAID_BATCH_1','PAID_BATCH_2','ROLLED_OVER')),
  sessions_completed        int NOT NULL DEFAULT 0,
  sessions_no_show          int NOT NULL DEFAULT 0,
  group_installments        int NOT NULL DEFAULT 0,
  total_atenciones_clp      bigint NOT NULL DEFAULT 0 CHECK (total_atenciones_clp >= 0),
  merit_level               billing."MeritLevel" NOT NULL,
  tier_pct                  numeric(5,2) NOT NULL CHECK (tier_pct > 0 AND tier_pct < 100),
  descuento_plataforma_clp  bigint NOT NULL,
  monto_bruto_boleta_clp    bigint NOT NULL,
  tax_regime                billing."TaxRegime" NOT NULL,
  retention_pct             numeric(5,2) NOT NULL CHECK (retention_pct >= 0 AND retention_pct < 100),
  retencion_sii_clp         bigint NOT NULL,
  liquido_a_pagar_clp       bigint NOT NULL,
  glosa                     text,
  closed_at                 timestamptz,
  notice_sent_at            timestamptz,
  notice_email_at           timestamptz,
  invoice_id                uuid,
  payout_batch_id           uuid,
  rolled_over_at            timestamptz,
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (practitioner_id, period),
  CONSTRAINT ms_formula CHECK (descuento_plataforma_clp + monto_bruto_boleta_clp = total_atenciones_clp
                               AND retencion_sii_clp + liquido_a_pagar_clp = monto_bruto_boleta_clp),
  CONSTRAINT ms_closed CHECK (status = 'OPEN' OR (closed_at IS NOT NULL AND glosa IS NOT NULL)),
  CONSTRAINT ms_notice CHECK (status IN ('OPEN','CLOSED') OR notice_sent_at IS NOT NULL),
  CONSTRAINT ms_paid CHECK ((status IN ('PAID_BATCH_1','PAID_BATCH_2')) = (payout_batch_id IS NOT NULL)),
  CONSTRAINT ms_invoice CHECK (status <> 'INVOICE_RECEIVED' AND status NOT LIKE 'PAID%' OR invoice_id IS NOT NULL)
);
CREATE INDEX monthly_settlements_status_idx ON clinical_core.monthly_settlements (status, period);

ALTER TABLE billing.specialist_settlement_lines
  ADD COLUMN monthly_settlement_id uuid REFERENCES clinical_core.monthly_settlements(id);
CREATE INDEX settlement_lines_unassigned_idx ON billing.specialist_settlement_lines (practitioner_id, period)
  WHERE monthly_settlement_id IS NULL AND accrual_status = 'ACCRUED';

/** Una línea ya incluida en una liquidación cerrada no cambia. */
CREATE OR REPLACE FUNCTION billing.settled_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.monthly_settlement_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM clinical_core.monthly_settlements m WHERE m.id = OLD.monthly_settlement_id AND m.status <> 'OPEN') THEN
    RAISE EXCEPTION 'SETTLEMENT_LINE_FROZEN';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER settled_line_guard BEFORE UPDATE OR DELETE ON billing.specialist_settlement_lines
  FOR EACH ROW EXECUTE FUNCTION billing.settled_line_guard();

CREATE TABLE clinical_core.settlement_invoices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_id    uuid NOT NULL REFERENCES clinical_core.monthly_settlements(id),
  doc_kind         text NOT NULL CHECK (doc_kind IN ('BHE','FACTURA_EXENTA')),
  folio            bigint NOT NULL CHECK (folio > 0),
  issuer_rut       text NOT NULL CHECK (issuer_rut ~ '^[0-9]{1,8}-[0-9K]$'),
  receiver_rut     text NOT NULL CHECK (receiver_rut ~ '^[0-9]{1,8}-[0-9K]$'),
  gross_clp        bigint NOT NULL CHECK (gross_clp > 0),
  file_mime        text NOT NULL CHECK (file_mime IN ('application/pdf','application/xml')),
  file_bytes       bytea NOT NULL CHECK (octet_length(file_bytes) BETWEEN 100 AND 5242880),
  file_sha256      char(64) NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  extraction       text NOT NULL CHECK (extraction IN ('XML','PDF_TEXT','DECLARED')),
  status           text NOT NULL CHECK (status IN ('VALIDATED','PENDING_REVIEW','REJECTED')),
  review_note      text CHECK (review_note IS NULL OR length(review_note) <= 300),
  received_at      timestamptz NOT NULL DEFAULT now(),
  reviewed_at      timestamptz,
  reviewed_by      uuid
);
CREATE UNIQUE INDEX settlement_invoice_folio_uq ON clinical_core.settlement_invoices (issuer_rut, doc_kind, folio) WHERE status <> 'REJECTED';
ALTER TABLE clinical_core.monthly_settlements
  ADD CONSTRAINT ms_invoice_fk FOREIGN KEY (invoice_id) REFERENCES clinical_core.settlement_invoices(id);

CREATE TABLE clinical_core.payout_batches (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period             date NOT NULL CHECK (period = date_trunc('month', period)::date),
  batch_no           smallint NOT NULL CHECK (batch_no IN (1, 2)),
  pay_on             date NOT NULL,
  settlements        int NOT NULL,
  total_liquido_clp  bigint NOT NULL,
  generated_at       timestamptz NOT NULL DEFAULT now(),
  exported_at        timestamptz,
  exported_by        uuid,
  UNIQUE (period, batch_no)
);
ALTER TABLE clinical_core.monthly_settlements
  ADD CONSTRAINT ms_batch_fk FOREIGN KEY (payout_batch_id) REFERENCES clinical_core.payout_batches(id);

CREATE TABLE clinical_core.practitioner_notifications (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  practitioner_id  uuid NOT NULL REFERENCES clinical_core.practitioners(id),
  kind             text NOT NULL CHECK (kind IN ('liquidacion_mensual','boleta_rechazada','boleta_validada','nomina_pagada')),
  title            text NOT NULL CHECK (length(title) <= 120),
  body             text NOT NULL CHECK (length(body) <= 1000),
  link             text CHECK (link IS NULL OR link LIKE '/%'),
  ref_id           uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  read_at          timestamptz,
  UNIQUE (kind, ref_id, practitioner_id)
);

ALTER TABLE clinical_core.monthly_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_core.settlement_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_core.payout_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinical_core.practitioner_notifications ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON clinical_core.monthly_settlements, clinical_core.payout_batches TO koinonos_app;
GRANT SELECT (id, settlement_id, doc_kind, folio, issuer_rut, receiver_rut, gross_clp, file_mime, file_sha256, extraction,
              status, review_note, received_at, reviewed_at) ON clinical_core.settlement_invoices TO koinonos_app;
GRANT SELECT ON clinical_core.practitioner_notifications TO koinonos_app;
GRANT UPDATE (read_at) ON clinical_core.practitioner_notifications TO koinonos_app;
CREATE POLICY ms_read ON clinical_core.monthly_settlements FOR SELECT
  USING (practitioner_id = clinical_core.ctx_practitioner_id() OR platform.ctx_is('FINANCE','SUPER_ADMIN','AUDITOR','SYSTEM'));
CREATE POLICY si_read ON clinical_core.settlement_invoices FOR SELECT
  USING (EXISTS (SELECT 1 FROM clinical_core.monthly_settlements m WHERE m.id = settlement_id
                 AND (m.practitioner_id = clinical_core.ctx_practitioner_id() OR platform.ctx_is('FINANCE','SUPER_ADMIN','AUDITOR','SYSTEM'))));
CREATE POLICY pb_read ON clinical_core.payout_batches FOR SELECT USING (platform.ctx_is('FINANCE','SUPER_ADMIN','AUDITOR','SYSTEM'));
CREATE POLICY pn2_read ON clinical_core.practitioner_notifications FOR SELECT
  USING (practitioner_id = clinical_core.ctx_practitioner_id() OR platform.ctx_is('SYSTEM'));
CREATE POLICY pn2_mark ON clinical_core.practitioner_notifications FOR UPDATE
  USING (practitioner_id = clinical_core.ctx_practitioner_id()) WITH CHECK (practitioner_id = clinical_core.ctx_practitioner_id());

/** Transiciones permitidas de la máquina de estados mensual. */
CREATE OR REPLACE FUNCTION clinical_core.monthly_settlement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'SETTLEMENT_IMMUTABLE'; END IF;
  IF OLD.status <> 'OPEN' AND (
       NEW.total_atenciones_clp <> OLD.total_atenciones_clp OR NEW.tier_pct <> OLD.tier_pct
    OR NEW.monto_bruto_boleta_clp <> OLD.monto_bruto_boleta_clp OR NEW.retention_pct <> OLD.retention_pct
    OR NEW.liquido_a_pagar_clp <> OLD.liquido_a_pagar_clp OR NEW.glosa IS DISTINCT FROM OLD.glosa
    OR NEW.period <> OLD.period OR NEW.practitioner_id <> OLD.practitioner_id OR NEW.settlement_no <> OLD.settlement_no) THEN
    RAISE EXCEPTION 'SETTLEMENT_FROZEN';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'OPEN' AND NEW.status = 'CLOSED')
    OR (OLD.status = 'CLOSED' AND NEW.status = 'NOTICE_SENT')
    OR (OLD.status = 'NOTICE_SENT' AND NEW.status IN ('INVOICE_RECEIVED','ROLLED_OVER'))
    OR (OLD.status = 'INVOICE_RECEIVED' AND NEW.status IN ('NOTICE_SENT','PAID_BATCH_1','PAID_BATCH_2','ROLLED_OVER'))
    OR (OLD.status = 'ROLLED_OVER' AND NEW.status = 'PAID_BATCH_1')) THEN
    RAISE EXCEPTION 'SETTLEMENT_TRANSITION % -> %', OLD.status, NEW.status;
  END IF;
  IF OLD.status IN ('PAID_BATCH_1','PAID_BATCH_2') THEN RAISE EXCEPTION 'SETTLEMENT_PAID'; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER monthly_settlement_guard BEFORE UPDATE OR DELETE ON clinical_core.monthly_settlements
  FOR EACH ROW EXECUTE FUNCTION clinical_core.monthly_settlement_guard();

/**
 * Calendario del ciclo de un mes de servicios (hora de Chile). p_period es el
 * primer día del mes de las atenciones; las fechas caen en el mes siguiente.
 */
CREATE OR REPLACE FUNCTION clinical_core.settlement_calendar(p_period date)
RETURNS TABLE(close_at timestamptz, notice_at timestamptz, window1_end timestamptz, window2_end timestamptz, batch1_on date, batch2_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  WITH n AS (SELECT (date_trunc('month', p_period) + interval '1 month')::date AS d)
  SELECT (n.d::timestamp - interval '1 minute') AT TIME ZONE 'America/Santiago',
         ((n.d + 1)::timestamp + interval '9 hours') AT TIME ZONE 'America/Santiago',
         ((n.d + 3)::timestamp + interval '18 hours') AT TIME ZONE 'America/Santiago',
         ((n.d + 9)::timestamp) AT TIME ZONE 'America/Santiago',
         platform.next_bank_business_day(n.d + 4),
         platform.next_bank_business_day(n.d + 9)
  FROM n
$$;
GRANT EXECUTE ON FUNCTION clinical_core.settlement_calendar(date) TO koinonos_app;

/** "diciembre 2026" */
CREATE OR REPLACE FUNCTION clinical_core.month_label(p date) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT (ARRAY['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'])
         [extract(month FROM p)::int] || ' ' || extract(year FROM p)::int
$$;

/** Especialidad para la glosa, a partir de la profesión registrada. */
CREATE OR REPLACE FUNCTION clinical_core.specialty_label(p_profession text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN lower(p_profession) LIKE '%psiquiatr%' THEN 'Psiquiatría'
    WHEN lower(p_profession) ~ '(médic|medic|mev|estilo de vida)' THEN 'Medicina del Estilo de Vida'
    ELSE 'Psicología' END
$$;

/**
 * Montos de la liquidación (orden tributario SII):
 *   total_atenciones   = suma de boletas efectivamente recaudadas (sin descontar pasarela)
 *   descuento          = total × (1 − tier)        35 % Base, 32 % Senior, 30 % Líder
 *   bruto boleta       = total − descuento         monto que el profesional emite
 *   retención SII      = bruto × tasa del año (BHE) o 0 (Sociedad de Profesionales)
 *   líquido a pagar    = bruto − retención
 */
CREATE OR REPLACE FUNCTION clinical_core.settlement_amounts(p_total bigint, p_tier numeric, p_retention numeric)
RETURNS TABLE(descuento bigint, bruto bigint, retencion bigint, liquido bigint)
LANGUAGE sql IMMUTABLE AS $$
  WITH b AS (SELECT p_total - round(p_total * (100 - p_tier) / 100.0)::bigint AS bruto)
  SELECT p_total - b.bruto, b.bruto, round(b.bruto * p_retention / 100.0)::bigint,
         b.bruto - round(b.bruto * p_retention / 100.0)::bigint
  FROM b
$$;

/**
 * Calcula (OPEN) o congela (CLOSED) la liquidación de cada profesional con
 * líneas recaudadas y aún no liquidadas hasta p_period. Las líneas retenidas
 * (HELD) no entran: se suman al mes en que se liberan.
 */
CREATE OR REPLACE FUNCTION clinical_core.settlement_compute(
  p_period date, p_close boolean,
  p_share_base numeric, p_share_senior numeric, p_share_leader numeric,
  p_bhe_retention numeric, p_society_retention numeric
) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, billing, platform, audit_core AS $$
DECLARE r record; f billing.specialist_finance_profiles%ROWTYPE; v_tier numeric; v_ret numeric; a record;
  v_id uuid; v_no bigint; n int := 0; cal record;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  IF p_period <> date_trunc('month', p_period)::date THEN RAISE EXCEPTION 'SETTLEMENT_PERIOD_INVALID'; END IF;
  SELECT * INTO cal FROM clinical_core.settlement_calendar(p_period);
  IF p_close AND now() < cal.close_at THEN RAISE EXCEPTION 'SETTLEMENT_TOO_EARLY'; END IF;

  FOR r IN SELECT l.practitioner_id,
                  count(*) FILTER (WHERE l.appointment_id IS NOT NULL AND NOT l.is_no_show)::int AS completed,
                  count(*) FILTER (WHERE l.is_no_show)::int AS no_show,
                  count(*) FILTER (WHERE l.appointment_id IS NULL)::int AS group_inst,
                  sum(l.net_collected_clp)::bigint AS total
             FROM billing.specialist_settlement_lines l
            WHERE l.accrual_status = 'ACCRUED' AND l.monthly_settlement_id IS NULL AND l.period <= p_period
            GROUP BY l.practitioner_id
           HAVING sum(l.net_collected_clp) > 0 LOOP
    -- Si el mes ya está cerrado para esta persona, las líneas pasan al mes siguiente.
    CONTINUE WHEN EXISTS (SELECT 1 FROM clinical_core.monthly_settlements m
                          WHERE m.practitioner_id = r.practitioner_id AND m.period = p_period AND m.status <> 'OPEN');
    INSERT INTO billing.specialist_finance_profiles (practitioner_id) VALUES (r.practitioner_id) ON CONFLICT (practitioner_id) DO NOTHING;
    SELECT * INTO f FROM billing.specialist_finance_profiles WHERE practitioner_id = r.practitioner_id;
    v_tier := CASE f.merit_level WHEN 'LEADER' THEN p_share_leader WHEN 'SENIOR' THEN p_share_senior ELSE p_share_base END;
    v_ret := CASE f.tax_regime WHEN 'PROFESSIONAL_SOCIETY' THEN p_society_retention ELSE p_bhe_retention END;
    SELECT * INTO a FROM clinical_core.settlement_amounts(r.total, v_tier, v_ret);

    INSERT INTO clinical_core.monthly_settlements AS m (practitioner_id, period, sessions_completed, sessions_no_show, group_installments,
        total_atenciones_clp, merit_level, tier_pct, descuento_plataforma_clp, monto_bruto_boleta_clp, tax_regime, retention_pct,
        retencion_sii_clp, liquido_a_pagar_clp)
    VALUES (r.practitioner_id, p_period, r.completed, r.no_show, r.group_inst, r.total, f.merit_level, v_tier, a.descuento, a.bruto,
            f.tax_regime, v_ret, a.retencion, a.liquido)
    ON CONFLICT (practitioner_id, period) DO UPDATE SET
      sessions_completed = EXCLUDED.sessions_completed, sessions_no_show = EXCLUDED.sessions_no_show,
      group_installments = EXCLUDED.group_installments, total_atenciones_clp = EXCLUDED.total_atenciones_clp,
      merit_level = EXCLUDED.merit_level, tier_pct = EXCLUDED.tier_pct, descuento_plataforma_clp = EXCLUDED.descuento_plataforma_clp,
      monto_bruto_boleta_clp = EXCLUDED.monto_bruto_boleta_clp, tax_regime = EXCLUDED.tax_regime, retention_pct = EXCLUDED.retention_pct,
      retencion_sii_clp = EXCLUDED.retencion_sii_clp, liquido_a_pagar_clp = EXCLUDED.liquido_a_pagar_clp
    RETURNING id, settlement_no INTO v_id, v_no;

    IF p_close THEN
      UPDATE billing.specialist_settlement_lines SET monthly_settlement_id = v_id
       WHERE practitioner_id = r.practitioner_id AND accrual_status = 'ACCRUED' AND monthly_settlement_id IS NULL AND period <= p_period;
      UPDATE clinical_core.monthly_settlements
         SET status = 'CLOSED', closed_at = now(),
             glosa = format('Servicios profesionales de %s prestados a Koinonos SpA durante %s — Liquidación N° %s',
                            clinical_core.specialty_label((SELECT profession FROM clinical_core.practitioners WHERE id = r.practitioner_id)),
                            clinical_core.month_label(p_period), v_no)
       WHERE id = v_id;
      PERFORM audit_core.append('BILLING_SII', 'SETTLEMENT_CLOSED', 'monthly_settlements', v_id::text, NULL, NULL,
        jsonb_build_object('period', p_period, 'bruto', a.bruto, 'liquido', a.liquido));
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

/** Liquidaciones cerradas cuyo aviso del día 2 a las 09:00 ya corresponde. */
CREATE OR REPLACE FUNCTION clinical_core.settlements_due_notice()
RETURNS TABLE(id uuid, settlement_no bigint, period date, practitioner_id uuid, email text, display_name text, status text, notice_sent_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT m.id, m.settlement_no, m.period, m.practitioner_id, u.email::text, u.display_name, m.status, m.notice_sent_at
    FROM clinical_core.monthly_settlements m
    JOIN clinical_core.practitioners p ON p.id = m.practitioner_id
    JOIN platform.users u ON u.id = p.user_id
   WHERE platform.ctx_is('SYSTEM')
     AND ((m.status = 'CLOSED' AND now() >= (SELECT c.notice_at FROM clinical_core.settlement_calendar(m.period) c))
          OR (m.notice_sent_at IS NOT NULL AND m.notice_email_at IS NULL))
$$;

/** Marca el aviso (portal) y, si se indica, el envío del correo. */
CREATE OR REPLACE FUNCTION clinical_core.settlement_mark_notice(p_id uuid, p_email_sent boolean, p_title text, p_body text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE m clinical_core.monthly_settlements%ROWTYPE;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  SELECT * INTO m FROM clinical_core.monthly_settlements WHERE id = p_id FOR UPDATE;
  IF m.status = 'CLOSED' THEN
    IF now() < (SELECT c.notice_at FROM clinical_core.settlement_calendar(m.period) c) THEN RAISE EXCEPTION 'SETTLEMENT_TOO_EARLY'; END IF;
    UPDATE clinical_core.monthly_settlements SET status = 'NOTICE_SENT', notice_sent_at = now() WHERE id = p_id;
    INSERT INTO clinical_core.practitioner_notifications (practitioner_id, kind, title, body, link, ref_id)
    VALUES (m.practitioner_id, 'liquidacion_mensual', left(p_title, 120), left(p_body, 1000), '/clinico/billetera/liquidaciones/' || p_id, p_id)
    ON CONFLICT DO NOTHING;
  END IF;
  IF p_email_sent THEN
    UPDATE clinical_core.monthly_settlements SET notice_email_at = now() WHERE id = p_id AND notice_email_at IS NULL;
  END IF;
END $$;

/**
 * Recepción de la BHE o factura exenta. La aplicación extrae los datos del
 * XML (o del texto del PDF) y entrega lo extraído o declarado; la base exige:
 * liquidación propia con aviso enviado (o reprogramada), documento acorde al
 * régimen, receptor Koinonos SpA (78.432.617-9) y monto bruto exacto. El
 * emisor se compara con el RUT del profesional (hash) o de su sociedad.
 * Sin extracción automática completa, queda PENDING_REVIEW para Finanzas.
 */
CREATE OR REPLACE FUNCTION clinical_core.settlement_submit_invoice(
  p_settlement uuid, p_doc_kind text, p_folio bigint, p_issuer_rut text, p_issuer_rut_hash text,
  p_receiver_rut text, p_gross bigint, p_mime text, p_bytes bytea, p_sha256 text, p_extraction text, p_fields_verified boolean
) RETURNS TABLE(invoice_id uuid, status text, batch text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, billing, platform, audit_core AS $$
#variable_conflict use_column
DECLARE m clinical_core.monthly_settlements%ROWTYPE; f billing.specialist_finance_profiles%ROWTYPE; cal record;
  v_issuer_ok boolean; v_status text; v_id uuid; v_batch text; v_user_hash text;
BEGIN
  SELECT * INTO m FROM clinical_core.monthly_settlements WHERE id = p_settlement FOR UPDATE;
  IF NOT FOUND OR m.practitioner_id IS DISTINCT FROM clinical_core.ctx_practitioner_id() THEN
    RAISE EXCEPTION 'SETTLEMENT_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF m.status NOT IN ('NOTICE_SENT','ROLLED_OVER') OR (m.status = 'ROLLED_OVER' AND m.invoice_id IS NOT NULL) THEN
    RAISE EXCEPTION 'INVOICE_NOT_EXPECTED';
  END IF;
  IF p_doc_kind <> (CASE m.tax_regime WHEN 'PROFESSIONAL_SOCIETY' THEN 'FACTURA_EXENTA' ELSE 'BHE' END) THEN
    RAISE EXCEPTION 'INVOICE_KIND_MISMATCH';
  END IF;
  IF billing.norm_rut(p_receiver_rut) IS DISTINCT FROM (SELECT billing.norm_rut(rut) FROM billing.company_profile WHERE key = 'SPA') THEN
    RAISE EXCEPTION 'INVOICE_RECEIVER_MISMATCH';
  END IF;
  IF p_gross IS DISTINCT FROM m.monto_bruto_boleta_clp THEN RAISE EXCEPTION 'INVOICE_AMOUNT_MISMATCH'; END IF;

  SELECT * INTO f FROM billing.specialist_finance_profiles WHERE practitioner_id = m.practitioner_id;
  IF m.tax_regime = 'PROFESSIONAL_SOCIETY' THEN
    v_issuer_ok := f.society_rut IS NOT NULL AND billing.norm_rut(f.society_rut) = billing.norm_rut(p_issuer_rut);
    IF f.society_rut IS NOT NULL AND NOT v_issuer_ok THEN RAISE EXCEPTION 'INVOICE_ISSUER_MISMATCH'; END IF;
  ELSE
    SELECT u.rut_hash INTO v_user_hash FROM platform.users u JOIN clinical_core.practitioners p ON p.user_id = u.id WHERE p.id = m.practitioner_id;
    v_issuer_ok := v_user_hash IS NOT NULL AND v_user_hash = p_issuer_rut_hash;
    IF v_user_hash IS NOT NULL AND NOT v_issuer_ok THEN RAISE EXCEPTION 'INVOICE_ISSUER_MISMATCH'; END IF;
  END IF;

  v_status := CASE WHEN p_fields_verified AND v_issuer_ok THEN 'VALIDATED' ELSE 'PENDING_REVIEW' END;
  INSERT INTO clinical_core.settlement_invoices (settlement_id, doc_kind, folio, issuer_rut, receiver_rut, gross_clp, file_mime,
      file_bytes, file_sha256, extraction, status)
  VALUES (p_settlement, p_doc_kind, p_folio, billing.norm_rut(p_issuer_rut), billing.norm_rut(p_receiver_rut), p_gross, p_mime,
      p_bytes, p_sha256, p_extraction, v_status)
  RETURNING id INTO v_id;
  UPDATE clinical_core.monthly_settlements
     SET invoice_id = v_id, status = CASE WHEN status = 'NOTICE_SENT' THEN 'INVOICE_RECEIVED' ELSE status END
   WHERE id = p_settlement;

  SELECT * INTO cal FROM clinical_core.settlement_calendar(m.period);
  v_batch := CASE WHEN m.status = 'ROLLED_OVER' OR now() >= cal.window2_end THEN 'NEXT_MONTH_BATCH_1'
                  WHEN now() <= cal.window1_end THEN 'BATCH_1' ELSE 'BATCH_2' END;
  PERFORM audit_core.append('BILLING_SII', 'SETTLEMENT_INVOICE_RECEIVED', 'settlement_invoices', v_id::text, NULL, NULL,
    jsonb_build_object('settlement', p_settlement, 'status', v_status, 'extraction', p_extraction, 'batch', v_batch));
  RETURN QUERY SELECT v_id, v_status, v_batch;
END $$;

/** Finanzas valida o rechaza un documento en revisión (o uno validado aún no pagado). */
CREATE OR REPLACE FUNCTION clinical_core.settlement_review_invoice(p_invoice uuid, p_approve boolean, p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE i clinical_core.settlement_invoices%ROWTYPE; m clinical_core.monthly_settlements%ROWTYPE;
BEGIN
  IF NOT platform.ctx_is('FINANCE','SUPER_ADMIN') THEN RAISE EXCEPTION 'FINANCE_ONLY' USING ERRCODE = '42501'; END IF;
  SELECT * INTO i FROM clinical_core.settlement_invoices WHERE id = p_invoice FOR UPDATE;
  IF NOT FOUND OR i.status = 'REJECTED' THEN RAISE EXCEPTION 'INVOICE_NOT_FOUND'; END IF;
  SELECT * INTO m FROM clinical_core.monthly_settlements WHERE id = i.settlement_id FOR UPDATE;
  IF m.status IN ('PAID_BATCH_1','PAID_BATCH_2') THEN RAISE EXCEPTION 'SETTLEMENT_PAID'; END IF;
  IF NOT p_approve AND (p_note IS NULL OR length(trim(p_note)) < 5) THEN RAISE EXCEPTION 'INVOICE_REJECT_REASON'; END IF;
  UPDATE clinical_core.settlement_invoices
     SET status = CASE WHEN p_approve THEN 'VALIDATED' ELSE 'REJECTED' END, review_note = nullif(trim(p_note), ''),
         reviewed_at = now(), reviewed_by = platform.ctx_user_id()
   WHERE id = p_invoice;
  IF NOT p_approve THEN
    UPDATE clinical_core.monthly_settlements
       SET invoice_id = NULL, status = CASE WHEN status = 'INVOICE_RECEIVED' THEN 'NOTICE_SENT' ELSE status END
     WHERE id = m.id;
  END IF;
  INSERT INTO clinical_core.practitioner_notifications (practitioner_id, kind, title, body, link, ref_id)
  VALUES (m.practitioner_id, CASE WHEN p_approve THEN 'boleta_validada' ELSE 'boleta_rechazada' END,
          CASE WHEN p_approve THEN 'Boleta validada' ELSE 'Boleta rechazada: súbela de nuevo' END,
          CASE WHEN p_approve THEN format('Finanzas validó tu documento de la liquidación N° %s.', m.settlement_no)
               ELSE format('Finanzas rechazó tu documento de la liquidación N° %s. Motivo: %s', m.settlement_no, trim(p_note)) END,
          '/clinico/billetera/liquidaciones/' || m.id, p_invoice)
  ON CONFLICT DO NOTHING;
  PERFORM audit_core.append('BILLING_SII', CASE WHEN p_approve THEN 'SETTLEMENT_INVOICE_VALIDATED' ELSE 'SETTLEMENT_INVOICE_REJECTED' END,
    'settlement_invoices', p_invoice::text);
END $$;

/**
 * Lote de pago (solo SYSTEM, desde su fecha de pago):
 *   Lote 1 (día 5 o hábil bancario siguiente): documentos validados recibidos
 *     hasta las 18:00 del día 4, más reprogramaciones de meses anteriores con
 *     documento validado.
 *   Lote 2 (día 10 o hábil bancario siguiente): validados recibidos hasta el
 *     día 9. Lo que siga sin documento validado pasa a ROLLED_OVER y se paga en
 *     la Lote 1 del mes siguiente.
 * Idempotente por (período, nómina).
 */
CREATE OR REPLACE FUNCTION clinical_core.settlement_run_batch(p_period date, p_batch int)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE cal record; v_id uuid; v_pay date; v_today date := (now() AT TIME ZONE 'America/Santiago')::date; v_ids uuid[];
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  IF p_batch NOT IN (1, 2) THEN RAISE EXCEPTION 'BATCH_INVALID'; END IF;
  SELECT id INTO v_id FROM clinical_core.payout_batches WHERE period = p_period AND batch_no = p_batch;
  IF FOUND THEN RETURN v_id; END IF;
  SELECT * INTO cal FROM clinical_core.settlement_calendar(p_period);
  v_pay := CASE p_batch WHEN 1 THEN cal.batch1_on ELSE cal.batch2_on END;
  IF v_today < v_pay THEN RAISE EXCEPTION 'BATCH_TOO_EARLY'; END IF;
  IF p_batch = 2 AND NOT EXISTS (SELECT 1 FROM clinical_core.payout_batches WHERE period = p_period AND batch_no = 1) THEN
    PERFORM clinical_core.settlement_run_batch(p_period, 1);
  END IF;

  IF p_batch = 1 THEN
    SELECT array_agg(m.id) INTO v_ids
      FROM clinical_core.monthly_settlements m JOIN clinical_core.settlement_invoices i ON i.id = m.invoice_id
     WHERE i.status = 'VALIDATED'
       AND ((m.period = p_period AND m.status = 'INVOICE_RECEIVED' AND i.received_at <= cal.window1_end)
         OR (m.period < p_period AND m.status = 'ROLLED_OVER'));
  ELSE
    SELECT array_agg(m.id) INTO v_ids
      FROM clinical_core.monthly_settlements m JOIN clinical_core.settlement_invoices i ON i.id = m.invoice_id
     WHERE i.status = 'VALIDATED' AND m.period = p_period AND m.status = 'INVOICE_RECEIVED' AND i.received_at < cal.window2_end;
  END IF;

  INSERT INTO clinical_core.payout_batches (period, batch_no, pay_on, settlements, total_liquido_clp)
  VALUES (p_period, p_batch, v_pay, coalesce(array_length(v_ids, 1), 0),
          coalesce((SELECT sum(liquido_a_pagar_clp) FROM clinical_core.monthly_settlements WHERE id = ANY(coalesce(v_ids, '{}'))), 0))
  RETURNING id INTO v_id;
  UPDATE clinical_core.monthly_settlements
     SET status = CASE p_batch WHEN 1 THEN 'PAID_BATCH_1' ELSE 'PAID_BATCH_2' END, payout_batch_id = v_id
   WHERE id = ANY(coalesce(v_ids, '{}'));
  INSERT INTO clinical_core.practitioner_notifications (practitioner_id, kind, title, body, link, ref_id)
  SELECT m.practitioner_id, 'nomina_pagada', 'Pago programado',
         format('Tu liquidación N° %s ($%s líquido) va en el Lote %s con pago el %s.', m.settlement_no,
                to_char(m.liquido_a_pagar_clp, 'FM999G999G999'), p_batch, to_char(v_pay, 'DD-MM-YYYY')),
         '/clinico/billetera/liquidaciones/' || m.id, m.id
    FROM clinical_core.monthly_settlements m WHERE m.id = ANY(coalesce(v_ids, '{}'))
  ON CONFLICT DO NOTHING;

  IF p_batch = 2 THEN
    UPDATE clinical_core.monthly_settlements SET status = 'ROLLED_OVER', rolled_over_at = now()
     WHERE period = p_period AND status IN ('NOTICE_SENT','INVOICE_RECEIVED');
  END IF;
  PERFORM audit_core.append('BILLING_SII', 'PAYOUT_BATCH_GENERATED', 'payout_batches', v_id::text, NULL, NULL,
    jsonb_build_object('period', p_period, 'batch', p_batch, 'settlements', coalesce(array_length(v_ids, 1), 0)));
  RETURN v_id;
END $$;

/** Nómina para el banco (solo Finanzas): datos de pago de cada liquidación incluida. */
CREATE OR REPLACE FUNCTION clinical_core.payout_batch_rows(p_batch uuid)
RETURNS TABLE(settlement_no bigint, holder_name text, holder_rut text, bank_name text, account_type text,
              account_number_enc bytea, email text, liquido_clp bigint, glosa text, has_account boolean, practitioner_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, billing, platform, audit_core AS $$
BEGIN
  IF NOT platform.ctx_is('FINANCE','SUPER_ADMIN') THEN RAISE EXCEPTION 'FINANCE_ONLY' USING ERRCODE = '42501'; END IF;
  UPDATE clinical_core.payout_batches SET exported_at = now(), exported_by = platform.ctx_user_id() WHERE id = p_batch;
  PERFORM audit_core.append('BILLING_SII', 'PAYOUT_BATCH_EXPORTED', 'payout_batches', p_batch::text);
  RETURN QUERY
  SELECT m.settlement_no, a.holder_name, a.holder_rut, a.bank_name, a.account_type, a.account_number_enc, u.email::text,
         m.liquido_a_pagar_clp, m.glosa, a.practitioner_id IS NOT NULL, m.practitioner_id
    FROM clinical_core.monthly_settlements m
    JOIN clinical_core.practitioners p ON p.id = m.practitioner_id
    JOIN platform.users u ON u.id = p.user_id
    LEFT JOIN billing.specialist_payout_accounts a ON a.practitioner_id = m.practitioner_id
   WHERE m.payout_batch_id = p_batch
   ORDER BY m.settlement_no;
END $$;

/** Documento recibido (para que Finanzas lo revise o el profesional lo descargue). */
CREATE OR REPLACE FUNCTION clinical_core.settlement_invoice_file(p_invoice uuid)
RETURNS TABLE(file_mime text, file_bytes bytea, folio bigint, doc_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT i.file_mime, i.file_bytes, i.folio, i.doc_kind
    FROM clinical_core.settlement_invoices i JOIN clinical_core.monthly_settlements m ON m.id = i.settlement_id
   WHERE i.id = p_invoice
     AND (m.practitioner_id = clinical_core.ctx_practitioner_id() OR platform.ctx_is('FINANCE','SUPER_ADMIN','AUDITOR'))
$$;

REVOKE EXECUTE ON FUNCTION clinical_core.settlement_compute(date, boolean, numeric, numeric, numeric, numeric, numeric),
  clinical_core.settlements_due_notice(), clinical_core.settlement_mark_notice(uuid, boolean, text, text),
  clinical_core.settlement_submit_invoice(uuid, text, bigint, text, text, text, bigint, text, bytea, text, text, boolean),
  clinical_core.settlement_review_invoice(uuid, boolean, text), clinical_core.settlement_run_batch(date, int),
  clinical_core.payout_batch_rows(uuid), clinical_core.settlement_invoice_file(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.settlement_compute(date, boolean, numeric, numeric, numeric, numeric, numeric),
  clinical_core.settlements_due_notice(), clinical_core.settlement_mark_notice(uuid, boolean, text, text),
  clinical_core.settlement_submit_invoice(uuid, text, bigint, text, text, text, bigint, text, bytea, text, text, boolean),
  clinical_core.settlement_review_invoice(uuid, boolean, text), clinical_core.settlement_run_batch(date, int),
  clinical_core.payout_batch_rows(uuid), clinical_core.settlement_invoice_file(uuid) TO koinonos_app;
