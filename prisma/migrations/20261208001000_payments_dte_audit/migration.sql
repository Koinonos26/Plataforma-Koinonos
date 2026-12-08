-- =============================================================================
-- Fase 5: pagos (Webpay Plus, Oneclick/PAT, Khipu), DTE SII multiemisor con
-- folios CAF y cola de contingencia, F29 con IVA proporcional, KPIs del panel
-- ejecutivo y conjuntos de datos de los 4 paquetes de auditoría.
--
-- Principios:
--   * La aplicación habla con las pasarelas y el proveedor DTE; la base decide
--     los estados (idempotencia, montos, transiciones) y deja todo auditado.
--   * Confirmar un pago o marcar un DTE solo lo hace SYSTEM (procesos y
--     retornos verificados contra la pasarela).
--   * Los KPIs y los paquetes de auditoría salen de funciones SECURITY DEFINER
--     que devuelven agregados o metadatos, nunca contenido clínico.
-- =============================================================================

-- Tipos de incidencia operativa de pagos y DTE.
ALTER TABLE platform.ops_incidents DROP CONSTRAINT IF EXISTS ops_incidents_kind_check;
ALTER TABLE platform.ops_incidents ADD CONSTRAINT ops_incidents_kind_check
  CHECK (kind IN ('WHATSAPP_PERMANENT_ERROR','WHATSAPP_RETRIES_EXHAUSTED','EMAIL_FAILED','NO_CONTACT','CRISIS_SLA_BREACH',
                  'PAYMENT_AMOUNT_MISMATCH','PAT_RETRIES_EXHAUSTED','PAYMENT_ORPHAN','REFUND_FAILED',
                  'CAF_EXHAUSTED','CAF_LOW_STOCK','DTE_CONTINGENCY','DTE_REJECTED'));

-- Nómina BCI: la fila de pago lleva el folio de la boleta o factura validada.
DROP FUNCTION clinical_core.payout_batch_rows(uuid);
CREATE FUNCTION clinical_core.payout_batch_rows(p_batch uuid)
RETURNS TABLE(settlement_no bigint, holder_name text, holder_rut text, bank_name text, account_type text,
              account_number_enc bytea, email text, liquido_clp bigint, glosa text, has_account boolean, practitioner_id uuid,
              invoice_folio bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, billing, platform, audit_core AS $$
BEGIN
  IF NOT platform.ctx_is('FINANCE','SUPER_ADMIN') THEN RAISE EXCEPTION 'FINANCE_ONLY' USING ERRCODE = '42501'; END IF;
  UPDATE clinical_core.payout_batches SET exported_at = now(), exported_by = platform.ctx_user_id() WHERE id = p_batch;
  PERFORM audit_core.append('BILLING_SII', 'PAYOUT_BATCH_EXPORTED', 'payout_batches', p_batch::text);
  RETURN QUERY
  SELECT m.settlement_no, a.holder_name, a.holder_rut, a.bank_name, a.account_type, a.account_number_enc, u.email::text,
         m.liquido_a_pagar_clp, m.glosa, a.practitioner_id IS NOT NULL, m.practitioner_id, i.folio
    FROM clinical_core.monthly_settlements m
    JOIN clinical_core.practitioners p ON p.id = m.practitioner_id
    JOIN platform.users u ON u.id = p.user_id
    LEFT JOIN billing.specialist_payout_accounts a ON a.practitioner_id = m.practitioner_id
    LEFT JOIN clinical_core.settlement_invoices i ON i.id = m.invoice_id AND i.status = 'VALIDATED'
   WHERE m.payout_batch_id = p_batch
   ORDER BY m.settlement_no;
END $$;
REVOKE ALL ON FUNCTION clinical_core.payout_batch_rows(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.payout_batch_rows(uuid) TO koinonos_app;

-- ============================================================ 1. Pagos

ALTER TABLE clinical_core.care_plans ADD COLUMN validity_days smallint CHECK (validity_days BETWEEN 1 AND 730);

ALTER TABLE billing.payments
  ADD COLUMN patient_id    uuid REFERENCES clinical_core.patients(id),
  ADD COLUMN due_on        date,
  ADD COLUMN buy_order     text CHECK (buy_order IS NULL OR buy_order ~ '^[A-Za-z0-9_-]{1,26}$'),
  ADD COLUMN failure_code  text,
  ADD COLUMN refunded_clp  int NOT NULL DEFAULT 0 CHECK (refunded_clp >= 0),
  -- Marca de cargo Oneclick en curso: impide que el proceso y el portal cobren dos veces.
  ADD COLUMN charge_claimed_at timestamptz,
  ADD CONSTRAINT payment_refund_le CHECK (refunded_clp <= amount_clp);
CREATE UNIQUE INDEX payments_buy_order_uq ON billing.payments (buy_order) WHERE buy_order IS NOT NULL;
CREATE INDEX payments_due_idx ON billing.payments (due_on) WHERE status IN ('PENDING','FAILED');

/** Transiciones válidas de un pago; el monto no cambia una vez iniciado. */
CREATE OR REPLACE FUNCTION billing.payment_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.amount_clp <> OLD.amount_clp AND OLD.status <> 'PENDING' THEN RAISE EXCEPTION 'PAYMENT_AMOUNT_FROZEN'; END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'PENDING'    AND NEW.status IN ('AUTHORIZED','PAID','FAILED','REVERSED'))
    OR (OLD.status = 'FAILED'     AND NEW.status IN ('PENDING','PAID','FAILED'))
    OR (OLD.status = 'AUTHORIZED' AND NEW.status IN ('PAID','FAILED','REVERSED'))
    OR (OLD.status = 'PAID'       AND NEW.status IN ('REFUNDED','REVERSED'))) THEN
    RAISE EXCEPTION 'PAYMENT_TRANSITION % -> %', OLD.status, NEW.status;
  END IF;
  IF OLD.status = 'PAID' AND NEW.paid_at IS DISTINCT FROM OLD.paid_at THEN RAISE EXCEPTION 'PAYMENT_PAID_AT_FROZEN'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_guard BEFORE UPDATE ON billing.payments FOR EACH ROW EXECUTE FUNCTION billing.payment_guard();

/** Tarjetas inscritas en Oneclick Mall. El tbk_user va cifrado por la aplicación. */
CREATE TABLE billing.card_inscriptions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES platform.users(id),
  username           text NOT NULL CHECK (username ~ '^[a-z0-9-]{6,40}$'),
  inscription_token  text UNIQUE,
  status             text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACTIVE','REMOVED','FAILED')),
  tbk_user_enc       bytea,
  card_type          text,
  card_last4         char(4) CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
  response_code      int,
  created_at         timestamptz NOT NULL DEFAULT now(),
  activated_at       timestamptz,
  removed_at         timestamptz,
  CHECK (status <> 'ACTIVE' OR (tbk_user_enc IS NOT NULL AND activated_at IS NOT NULL))
);
CREATE UNIQUE INDEX card_one_active ON billing.card_inscriptions (user_id) WHERE status = 'ACTIVE';
ALTER TABLE billing.card_inscriptions ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON billing.card_inscriptions TO koinonos_app;
CREATE POLICY card_read ON billing.card_inscriptions FOR SELECT
  USING (user_id = platform.ctx_user_id() OR platform.ctx_is('FINANCE','SUPER_ADMIN','SYSTEM'));

-- Los pacientes ven también las boletas de sus propias sesiones (reembolso).
CREATE POLICY dte_own_appointment ON billing.dte_documents FOR SELECT
  USING (appointment_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM clinical_core.appointments a WHERE a.id = appointment_id AND clinical_core.is_own_patient(a.patient_id)));

/**
 * Contratación de un plan desde el portal. El precio lo calcula la aplicación
 * con la configuración (quotePlan); la base verifica la aritmética, el dueño y
 * que haya a lo más 3 cuotas mensuales. Webpay Plus solo para pago único;
 * los planes en cuotas usan Oneclick (PAT) o Khipu cuota a cuota.
 * Idempotente: repetir con el mismo p_idem devuelve la misma contratación.
 */
CREATE OR REPLACE FUNCTION billing.checkout_plan(
  p_patient uuid, p_plan text, p_list int, p_discount int, p_d0 int, p_net int, p_installments int[],
  p_sessions jsonb, p_validity_days int, p_gateway billing."PaymentGateway", p_triage uuid, p_idem text
) RETURNS TABLE(care_plan_id uuid, payment_id uuid, amount_clp int, reused boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core, platform, audit_core AS $$
#variable_conflict use_column
DECLARE v_plan uuid; v_pay uuid; v_n int := coalesce(array_length(p_installments, 1), 0); i int; v_first int; v_first_pay uuid;
BEGIN
  IF NOT clinical_core.is_own_patient(p_patient) THEN RAISE EXCEPTION 'CHECKOUT_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF p_idem IS NULL OR length(p_idem) < 8 THEN RAISE EXCEPTION 'CHECKOUT_IDEMPOTENCY_KEY'; END IF;
  SELECT p.care_plan_id, p.id, p.amount_clp INTO v_plan, v_pay, v_first FROM billing.payments p WHERE p.idempotency_key = 'checkout:' || p_idem;
  IF FOUND THEN RETURN QUERY SELECT v_plan, v_pay, v_first, true; RETURN; END IF;

  IF v_n NOT BETWEEN 1 AND 3 OR EXISTS (SELECT 1 FROM unnest(p_installments) x WHERE x <= 0) THEN RAISE EXCEPTION 'CHECKOUT_INSTALLMENTS'; END IF;
  IF p_net <= 0 OR p_net <> p_list - p_discount - p_d0 OR (SELECT sum(x) FROM unnest(p_installments) x) <> p_net THEN
    RAISE EXCEPTION 'CHECKOUT_AMOUNTS';
  END IF;
  IF p_gateway IN ('WEBPAY_PLUS','BCI_PAGOS') AND v_n > 1 THEN RAISE EXCEPTION 'CHECKOUT_GATEWAY_INSTALLMENTS'; END IF;
  IF p_gateway = 'BANK_TRANSFER' THEN RAISE EXCEPTION 'CHECKOUT_GATEWAY_B2B_ONLY'; END IF;
  IF EXISTS (SELECT 1 FROM clinical_core.care_plans c WHERE c.patient_id = p_patient AND c.plan_code = p_plan AND c.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'CHECKOUT_PLAN_ACTIVE';
  END IF;
  -- Abono D0: solo con una D0 pagada y sin otro plan vigente que ya lo usó.
  IF p_d0 > 0 AND (p_plan = 'D0'
      OR NOT EXISTS (SELECT 1 FROM clinical_core.care_plans c WHERE c.patient_id = p_patient AND c.plan_code = 'D0' AND c.status IN ('ACTIVE','COMPLETED'))
      OR EXISTS (SELECT 1 FROM clinical_core.care_plans c WHERE c.patient_id = p_patient AND c.d0_credit_clp > 0 AND c.status IN ('ACTIVE','COMPLETED','SUSPENDED'))) THEN
    RAISE EXCEPTION 'CHECKOUT_D0_CREDIT';
  END IF;
  -- Un checkout anterior sin pagar (de cualquier plan) queda cancelado: así
  -- el abono D0 vuelve a estar disponible para el plan que sí se contrata.
  UPDATE clinical_core.care_plans c SET status = 'CANCELLED'
   WHERE c.patient_id = p_patient AND c.status = 'PENDING_PAYMENT'
     AND NOT EXISTS (SELECT 1 FROM billing.payments x WHERE x.care_plan_id = c.id AND x.status IN ('PAID','AUTHORIZED'))
     AND NOT EXISTS (SELECT 1 FROM clinical_core.craft_enrollments e WHERE e.care_plan_id = c.id);

  INSERT INTO clinical_core.care_plans (patient_id, plan_code, status, funding_source, list_price_clp, discount_clp, d0_credit_clp,
      net_price_clp, installments, sessions_total, triage_session_id, validity_days)
  VALUES (p_patient, p_plan, 'PENDING_PAYMENT', 'PRIVATE', p_list, p_discount, p_d0, p_net, v_n, p_sessions, p_triage, p_validity_days)
  RETURNING id INTO v_plan;
  FOR i IN 1..v_n LOOP
    INSERT INTO billing.payments (idempotency_key, gateway, status, amount_clp, payer_user_id, care_plan_id, patient_id, installment_no, due_on)
    VALUES (CASE WHEN i = 1 THEN 'checkout:' || p_idem ELSE 'plan:' || v_plan || ':' || i END, p_gateway, 'PENDING',
            p_installments[i], platform.ctx_user_id(), v_plan, p_patient, i, current_date + 30 * (i - 1))
    RETURNING id INTO v_pay;
    IF i = 1 THEN v_first_pay := v_pay; END IF;
  END LOOP;
  PERFORM audit_core.append('BILLING_SII', 'CHECKOUT_CREATED', 'care_plans', v_plan::text, NULL, NULL,
    jsonb_build_object('plan', p_plan, 'net', p_net, 'installments', v_n, 'gateway', p_gateway));
  RETURN QUERY SELECT v_plan, v_first_pay, p_installments[1], false;
END $$;

/** Cuotas de un paciente (portal). */
CREATE OR REPLACE FUNCTION billing.my_payments(p_patient uuid)
RETURNS TABLE(id uuid, care_plan_id uuid, plan_code text, installment_no int, amount_clp int, due_on date, status text,
              gateway text, paid_at timestamptz, refunded_clp int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core AS $$
  SELECT p.id, p.care_plan_id, c.plan_code, p.installment_no::int, p.amount_clp, p.due_on, p.status::text, p.gateway::text, p.paid_at, p.refunded_clp
    FROM billing.payments p JOIN clinical_core.care_plans c ON c.id = p.care_plan_id
   WHERE p.patient_id = p_patient AND clinical_core.is_own_patient(p_patient) AND c.status <> 'CANCELLED'
   ORDER BY p.due_on, p.installment_no
$$;

/**
 * El pagador inicia el cobro de una cuota en la pasarela elegida. Guarda la
 * orden de compra y el token o id que devolvió la pasarela.
 */
CREATE OR REPLACE FUNCTION billing.payment_begin(p_payment uuid, p_gateway billing."PaymentGateway", p_buy_order text, p_gateway_tx text)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
DECLARE p billing.payments%ROWTYPE;
BEGIN
  SELECT * INTO p FROM billing.payments WHERE id = p_payment FOR UPDATE;
  IF NOT FOUND OR NOT (p.payer_user_id = platform.ctx_user_id() OR platform.ctx_is('SYSTEM')) THEN
    RAISE EXCEPTION 'PAYMENT_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p.status NOT IN ('PENDING','FAILED') THEN RAISE EXCEPTION 'PAYMENT_NOT_PAYABLE'; END IF;
  -- Webpay Plus, Bci Pagos y Khipu sirven para pagar cualquier cuota a mano;
  -- Oneclick solo lo inicia SYSTEM (cargo con tarjeta inscrita).
  IF p_gateway = 'ONECLICK' AND NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'PAYMENT_ONECLICK_SYSTEM_ONLY'; END IF;
  IF p_gateway = 'BANK_TRANSFER' THEN RAISE EXCEPTION 'PAYMENT_GATEWAY_B2B_ONLY'; END IF;
  UPDATE billing.payments SET gateway = p_gateway, buy_order = p_buy_order, gateway_tx_id = p_gateway_tx,
         status = 'PENDING', failure_code = NULL
   WHERE id = p_payment;
  RETURN p.amount_clp;
END $$;

/**
 * Reserva el cargo Oneclick de una cuota (solo SYSTEM). Devuelve false si otro
 * cargo de la misma cuota empezó hace menos de 10 minutos.
 */
CREATE OR REPLACE FUNCTION billing.payment_claim(p_payment uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  UPDATE billing.payments SET charge_claimed_at = now()
   WHERE id = p_payment AND status IN ('PENDING','FAILED')
     AND (charge_claimed_at IS NULL OR charge_claimed_at < now() - interval '10 minutes');
  RETURN FOUND;
END $$;

/** Busca un pago por orden de compra o por id de la pasarela (retornos y webhooks). */
CREATE OR REPLACE FUNCTION billing.payment_lookup(p_gateway billing."PaymentGateway", p_buy_order text, p_gateway_tx text)
RETURNS TABLE(id uuid, amount_clp int, status text, payer_user_id uuid, care_plan_id uuid, buy_order text, gateway_tx_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
  SELECT p.id, p.amount_clp, p.status::text, p.payer_user_id, p.care_plan_id, p.buy_order, p.gateway_tx_id
    FROM billing.payments p
   WHERE platform.ctx_is('SYSTEM') AND p.gateway = p_gateway
     AND ((p_buy_order IS NOT NULL AND p.buy_order = p_buy_order) OR (p_gateway_tx IS NOT NULL AND p.gateway_tx_id = p_gateway_tx))
   LIMIT 1
$$;

/**
 * Resultado verificado de la pasarela (solo SYSTEM). Idempotente.
 * Pagado: exige el monto exacto, activa el plan con la primera cuota.
 * Rechazado en Oneclick: programa reintentos en los días indicados (d+1, d+3,
 * d+7) contados desde el vencimiento; agotados, abre una incidencia.
 */
CREATE OR REPLACE FUNCTION billing.payment_settle(
  p_payment uuid, p_ok boolean, p_amount int, p_gateway_tx text, p_code text, p_payload jsonb, p_retry_days int[] DEFAULT '{1,3,7}'
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core, platform, audit_core AS $$
DECLARE p billing.payments%ROWTYPE; c clinical_core.care_plans%ROWTYPE; v_pending int; i int;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  SELECT * INTO p FROM billing.payments WHERE id = p_payment FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAYMENT_NOT_FOUND'; END IF;
  IF p.status IN ('PAID','REFUNDED','REVERSED') THEN RETURN 'ALREADY_' || p.status; END IF;

  IF p_ok THEN
    IF p_amount IS DISTINCT FROM p.amount_clp THEN
      INSERT INTO platform.ops_incidents (kind, ref_id, detail)
      VALUES ('PAYMENT_AMOUNT_MISMATCH', p_payment, format('Pasarela informó %s; la cuota es %s.', p_amount, p.amount_clp));
      -- Sin RAISE: la incidencia debe quedar registrada. El pago no cambia.
      RETURN 'AMOUNT_MISMATCH';
    END IF;
    UPDATE billing.payments SET status = 'PAID', paid_at = now(), gateway_tx_id = coalesce(p_gateway_tx, gateway_tx_id),
           gateway_payload = p_payload, failure_code = NULL, charge_claimed_at = NULL
     WHERE id = p_payment;
    UPDATE billing.payment_attempts SET executed_at = coalesce(executed_at, now()), response_code = coalesce(response_code, 'OK')
     WHERE payment_id = p_payment AND executed_at IS NULL AND scheduled_for <= now();
    SELECT * INTO c FROM clinical_core.care_plans WHERE id = p.care_plan_id FOR UPDATE;
    IF FOUND AND c.status = 'PENDING_PAYMENT' THEN
      UPDATE clinical_core.care_plans SET status = 'ACTIVE', started_at = now(),
             ends_at = CASE WHEN validity_days IS NULL THEN ends_at ELSE now() + make_interval(days => validity_days) END
       WHERE id = c.id;
    END IF;
    PERFORM audit_core.append('BILLING_SII', 'PAYMENT_PAID', 'payments', p_payment::text, NULL, NULL,
      jsonb_build_object('gateway', p.gateway, 'amount', p.amount_clp, 'installment', p.installment_no));
    RETURN 'PAID';
  END IF;

  UPDATE billing.payments SET status = 'FAILED', failure_code = left(p_code, 40), gateway_payload = p_payload, charge_claimed_at = NULL
   WHERE id = p_payment;
  -- Un cargo consume un solo reintento: el más antiguo ya vencido.
  UPDATE billing.payment_attempts SET executed_at = now(), response_code = left(p_code, 40)
   WHERE payment_id = p_payment AND attempt_no = (SELECT min(a.attempt_no) FROM billing.payment_attempts a
                                                   WHERE a.payment_id = p_payment AND a.executed_at IS NULL AND a.scheduled_for <= now());
  IF p.gateway = 'ONECLICK' THEN
    IF NOT EXISTS (SELECT 1 FROM billing.payment_attempts WHERE payment_id = p_payment) THEN
      FOR i IN 1..coalesce(array_length(p_retry_days, 1), 0) LOOP
        INSERT INTO billing.payment_attempts (payment_id, attempt_no, scheduled_for)
        VALUES (p_payment, i, ((coalesce(p.due_on, current_date) + p_retry_days[i])::timestamp + interval '10 hours') AT TIME ZONE 'America/Santiago');
      END LOOP;
    END IF;
    SELECT count(*) INTO v_pending FROM billing.payment_attempts WHERE payment_id = p_payment AND executed_at IS NULL;
    IF v_pending = 0 AND NOT EXISTS (SELECT 1 FROM platform.ops_incidents i
                                      WHERE i.kind = 'PAT_RETRIES_EXHAUSTED' AND i.ref_id = p_payment AND i.resolved_at IS NULL) THEN
      INSERT INTO platform.ops_incidents (kind, ref_id, detail)
      VALUES ('PAT_RETRIES_EXHAUSTED', p_payment, format('Cuota %s del plan rechazada tras los reintentos (código %s).', p.installment_no, coalesce(p_code, '?')));
    END IF;
  END IF;
  PERFORM audit_core.append('BILLING_SII', 'PAYMENT_FAILED', 'payments', p_payment::text, NULL, NULL,
    jsonb_build_object('gateway', p.gateway, 'code', p_code));
  RETURN 'FAILED';
END $$;

/**
 * Cuotas PAT para cobrar ahora: vencidas y nunca intentadas, o con un
 * reintento programado. Solo con tarjeta Oneclick activa del pagador.
 */
CREATE OR REPLACE FUNCTION billing.payments_to_charge(p_limit int DEFAULT 200)
RETURNS TABLE(payment_id uuid, attempt_no int, amount_clp int, payer_user_id uuid, installment_no int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core, platform AS $$
  SELECT p.id, coalesce(a.attempt_no, 0)::int, p.amount_clp, p.payer_user_id, p.installment_no::int
    FROM billing.payments p
    JOIN clinical_core.care_plans c ON c.id = p.care_plan_id AND c.status IN ('ACTIVE','PENDING_PAYMENT')
    LEFT JOIN LATERAL (SELECT x.attempt_no FROM billing.payment_attempts x
                        WHERE x.payment_id = p.id AND x.executed_at IS NULL AND x.scheduled_for <= now()
                        ORDER BY x.attempt_no LIMIT 1) a ON true
   WHERE platform.ctx_is('SYSTEM') AND p.gateway = 'ONECLICK'
     AND EXISTS (SELECT 1 FROM billing.card_inscriptions ci WHERE ci.user_id = p.payer_user_id AND ci.status = 'ACTIVE')
     AND ((p.status = 'PENDING' AND p.due_on <= (now() AT TIME ZONE 'America/Santiago')::date
           AND NOT EXISTS (SELECT 1 FROM billing.payment_attempts y WHERE y.payment_id = p.id))
       OR (p.status = 'FAILED' AND a.attempt_no IS NOT NULL))
   ORDER BY p.due_on
   LIMIT p_limit
$$;

/** Devolución total o parcial (Finanzas): marca el pago y deja en cola las Notas de Crédito. */
CREATE OR REPLACE FUNCTION billing.payment_refund(p_payment uuid, p_amount int, p_reason text)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform, audit_core AS $$
DECLARE p billing.payments%ROWTYPE; d billing.dte_documents%ROWTYPE; v_n int := 0; v_part int; v_seq int;
BEGIN
  IF NOT platform.ctx_is('FINANCE','SUPER_ADMIN','SYSTEM') THEN RAISE EXCEPTION 'FINANCE_ONLY' USING ERRCODE = '42501'; END IF;
  SELECT * INTO p FROM billing.payments WHERE id = p_payment FOR UPDATE;
  IF NOT FOUND OR p.status <> 'PAID' THEN RAISE EXCEPTION 'REFUND_NOT_PAID'; END IF;
  IF p_amount <= 0 OR p.refunded_clp + p_amount > p.amount_clp THEN RAISE EXCEPTION 'REFUND_AMOUNT'; END IF;
  IF p_reason IS NULL OR length(trim(p_reason)) < 5 THEN RAISE EXCEPTION 'REFUND_REASON'; END IF;
  v_seq := (SELECT count(*) FROM billing.dte_documents x WHERE x.dte_type = 61 AND x.idempotency_key LIKE 'nc61:pay:' || p_payment || ':%') + 1;
  UPDATE billing.payments SET refunded_clp = refunded_clp + p_amount,
         status = CASE WHEN refunded_clp + p_amount = amount_clp THEN 'REFUNDED'::billing."PaymentStatus" ELSE status END
   WHERE id = p_payment;
  FOR d IN SELECT * FROM billing.dte_documents WHERE payment_id = p_payment AND dte_type <> 61 AND status NOT IN ('REJECTED') LOOP
    v_part := round(d.total_clp::numeric * p_amount / p.amount_clp);
    INSERT INTO billing.dte_documents (idempotency_key, issuer, dte_type, status, net_clp, exempt_clp, iva_clp, total_clp, description,
        references_dte_id, payment_id, receiver_rut)
    VALUES ('nc61:pay:' || p_payment || ':' || v_seq || ':' || d.id, d.issuer, 61, 'QUEUED',
        CASE WHEN d.dte_type = 33 THEN round(v_part / 1.19) ELSE 0 END,
        CASE WHEN d.dte_type = 33 THEN 0 ELSE v_part END,
        CASE WHEN d.dte_type = 33 THEN v_part - round(v_part / 1.19) ELSE 0 END,
        v_part, left('Nota de crédito: ' || trim(p_reason), 200), d.id, p_payment, d.receiver_rut);
    v_n := v_n + 1;
  END LOOP;
  PERFORM audit_core.append('BILLING_SII', 'PAYMENT_REFUNDED', 'payments', p_payment::text, NULL, NULL,
    jsonb_build_object('amount', p_amount, 'credit_notes', v_n));
  RETURN v_n;
END $$;

-- ---------------------------------------------------------- tarjetas Oneclick

CREATE OR REPLACE FUNCTION billing.card_inscription_start(p_username text, p_token text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
DECLARE v_id uuid;
BEGIN
  IF platform.ctx_user_id() IS NULL THEN RAISE EXCEPTION 'CARD_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  INSERT INTO billing.card_inscriptions (user_id, username, inscription_token) VALUES (platform.ctx_user_id(), p_username, p_token)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

/** Cierre de la inscripción (retorno desde Transbank, ya verificado por la aplicación). */
CREATE OR REPLACE FUNCTION billing.card_inscription_finish(p_token text, p_ok boolean, p_tbk_user_enc bytea, p_card_type text, p_last4 text, p_code int)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform, audit_core AS $$
DECLARE r billing.card_inscriptions%ROWTYPE;
BEGIN
  SELECT * INTO r FROM billing.card_inscriptions WHERE inscription_token = p_token FOR UPDATE;
  IF NOT FOUND OR NOT (r.user_id = platform.ctx_user_id() OR platform.ctx_is('SYSTEM')) THEN RAISE EXCEPTION 'CARD_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF r.status <> 'PENDING' THEN RETURN r.id; END IF;
  IF p_ok THEN
    UPDATE billing.card_inscriptions SET status = 'REMOVED', removed_at = now() WHERE user_id = r.user_id AND status = 'ACTIVE';
    UPDATE billing.card_inscriptions SET status = 'ACTIVE', tbk_user_enc = p_tbk_user_enc, card_type = p_card_type, card_last4 = p_last4,
           response_code = p_code, activated_at = now()
     WHERE id = r.id;
    PERFORM audit_core.append('BILLING_SII', 'CARD_INSCRIBED', 'card_inscriptions', r.id::text, NULL, NULL, jsonb_build_object('card', p_card_type));
  ELSE
    UPDATE billing.card_inscriptions SET status = 'FAILED', response_code = p_code WHERE id = r.id;
  END IF;
  RETURN r.id;
END $$;

CREATE OR REPLACE FUNCTION billing.card_inscription_remove(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform, audit_core AS $$
BEGIN
  UPDATE billing.card_inscriptions SET status = 'REMOVED', removed_at = now()
   WHERE id = p_id AND status = 'ACTIVE' AND (user_id = platform.ctx_user_id() OR platform.ctx_is('SYSTEM'));
  IF NOT FOUND THEN RAISE EXCEPTION 'CARD_NOT_FOUND'; END IF;
  PERFORM audit_core.append('BILLING_SII', 'CARD_REMOVED', 'card_inscriptions', p_id::text);
END $$;

/** Datos de cobro de la tarjeta activa (solo SYSTEM, para el cargo PAT). */
CREATE OR REPLACE FUNCTION billing.card_for_charge(p_user uuid)
RETURNS TABLE(id uuid, username text, tbk_user_enc bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
  SELECT c.id, c.username, c.tbk_user_enc FROM billing.card_inscriptions c
   WHERE platform.ctx_is('SYSTEM') AND c.user_id = p_user AND c.status = 'ACTIVE'
$$;

-- ---------------------------------------------------------- webhooks

/** Registra un webhook (firma ya verificada por la aplicación). true si es nuevo. */
CREATE OR REPLACE FUNCTION billing.webhook_record(p_source text, p_event text, p_signature_ok boolean, p_payload jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  INSERT INTO billing.webhook_events (source, event_id, signature_ok, payload) VALUES (p_source, p_event, p_signature_ok, p_payload)
  ON CONFLICT (source, event_id) DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION billing.webhook_processed(p_source text, p_event text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
  UPDATE billing.webhook_events SET processed_at = now()
   WHERE platform.ctx_is('SYSTEM') AND source = p_source AND event_id = p_event AND processed_at IS NULL
$$;

-- ============================================================ 2. DTE SII

ALTER TABLE billing.dte_documents
  ADD COLUMN caf_range_id     uuid REFERENCES billing.caf_folio_ranges(id),
  ADD COLUMN attempts         smallint NOT NULL DEFAULT 0,
  ADD COLUMN last_error       text,
  ADD COLUMN next_attempt_at  timestamptz,
  ADD COLUMN receiver_name    text;
ALTER TABLE billing.caf_folio_ranges ADD CONSTRAINT caf_range_valid CHECK (folio_from > 0 AND folio_to >= folio_from
  AND next_folio BETWEEN folio_from AND folio_to + 1);
ALTER TABLE billing.caf_folio_ranges ADD CONSTRAINT caf_type_valid CHECK (dte_type IN (33, 34, 41, 61));

/** Un DTE con folio ya no cambia sus montos ni su folio; solo avanza de estado. */
CREATE OR REPLACE FUNCTION billing.dte_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.folio IS NOT NULL AND (NEW.folio IS DISTINCT FROM OLD.folio OR NEW.total_clp <> OLD.total_clp OR NEW.net_clp <> OLD.net_clp
     OR NEW.exempt_clp <> OLD.exempt_clp OR NEW.iva_clp <> OLD.iva_clp OR NEW.issuer <> OLD.issuer OR NEW.dte_type <> OLD.dte_type
     OR NEW.description <> OLD.description) THEN
    RAISE EXCEPTION 'DTE_IMMUTABLE';
  END IF;
  IF OLD.status IN ('ACCEPTED','ACCEPTED_WITH_REPAIRS') AND NEW.status <> OLD.status THEN RAISE EXCEPTION 'DTE_FINAL'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dte_guard BEFORE UPDATE ON billing.dte_documents FOR EACH ROW EXECUTE FUNCTION billing.dte_guard();

/** Carga de un CAF autorizado por el SII (el XML va cifrado). */
CREATE OR REPLACE FUNCTION billing.caf_register(p_issuer billing."DteIssuer", p_type int, p_from int, p_to int, p_caf_enc bytea, p_authorized timestamptz)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform, audit_core AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT platform.ctx_is('FINANCE','SUPER_ADMIN','SYSTEM') THEN RAISE EXCEPTION 'FINANCE_ONLY' USING ERRCODE = '42501'; END IF;
  IF NOT ((p_issuer = 'SPA' AND p_type IN (33, 41, 61)) OR (p_issuer = 'FOUNDATION' AND p_type IN (34, 61))) THEN
    RAISE EXCEPTION 'CAF_TYPE_NOT_ALLOWED';
  END IF;
  IF EXISTS (SELECT 1 FROM billing.caf_folio_ranges r WHERE r.issuer = p_issuer AND r.dte_type = p_type
             AND int4range(r.folio_from, r.folio_to, '[]') && int4range(p_from, p_to, '[]')) THEN
    RAISE EXCEPTION 'CAF_OVERLAP';
  END IF;
  INSERT INTO billing.caf_folio_ranges (issuer, dte_type, folio_from, folio_to, next_folio, caf_xml_enc, authorized_at)
  VALUES (p_issuer, p_type, p_from, p_to, p_from, p_caf_enc, p_authorized) RETURNING id INTO v_id;
  PERFORM audit_core.append('BILLING_SII', 'CAF_REGISTERED', 'caf_folio_ranges', v_id::text, NULL, NULL,
    jsonb_build_object('issuer', p_issuer, 'type', p_type, 'from', p_from, 'to', p_to));
  RETURN v_id;
END $$;

/** Documentos listos para enviar: en cola o en contingencia con reintento vencido. */
CREATE OR REPLACE FUNCTION billing.dte_due(p_limit int DEFAULT 100) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
  SELECT d.id FROM billing.dte_documents d
   WHERE platform.ctx_is('SYSTEM')
     AND (d.status = 'QUEUED' OR (d.status = 'CONTINGENCY' AND coalesce(d.next_attempt_at, now()) <= now()))
     AND (d.dte_type <> 61 OR EXISTS (SELECT 1 FROM billing.dte_documents r WHERE r.id = d.references_dte_id AND r.folio IS NOT NULL))
   ORDER BY d.created_at
   LIMIT p_limit
$$;

/**
 * Asigna el siguiente folio del CAF vigente (con candado). Devuelve el folio
 * y el CAF cifrado para el timbre. Idempotente: si ya tiene folio, lo repite.
 */
CREATE OR REPLACE FUNCTION billing.dte_assign_folio(p_dte uuid)
RETURNS TABLE(folio int, caf_range_id uuid, caf_xml_enc bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform, audit_core AS $$
#variable_conflict use_column
DECLARE d billing.dte_documents%ROWTYPE; r billing.caf_folio_ranges%ROWTYPE;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  SELECT * INTO d FROM billing.dte_documents WHERE id = p_dte FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DTE_NOT_FOUND'; END IF;
  IF d.folio IS NOT NULL THEN
    RETURN QUERY SELECT d.folio, d.caf_range_id, (SELECT x.caf_xml_enc FROM billing.caf_folio_ranges x WHERE x.id = d.caf_range_id);
    RETURN;
  END IF;
  SELECT * INTO r FROM billing.caf_folio_ranges x
   WHERE x.issuer = d.issuer AND x.dte_type = d.dte_type AND x.exhausted_at IS NULL AND x.next_folio <= x.folio_to
   ORDER BY x.folio_from LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO platform.ops_incidents (kind, ref_id, detail)
    SELECT 'CAF_EXHAUSTED', p_dte, format('Sin folios CAF para %s tipo %s.', d.issuer, d.dte_type)
     WHERE NOT EXISTS (SELECT 1 FROM platform.ops_incidents i WHERE i.kind = 'CAF_EXHAUSTED' AND i.resolved_at IS NULL
                         AND i.detail = format('Sin folios CAF para %s tipo %s.', d.issuer, d.dte_type));
    RETURN;  -- sin filas: el despachador deja el DTE en cola y sigue

  END IF;
  UPDATE billing.caf_folio_ranges SET next_folio = next_folio + 1,
         exhausted_at = CASE WHEN next_folio + 1 > folio_to THEN now() ELSE NULL END
   WHERE id = r.id;
  UPDATE billing.dte_documents SET folio = r.next_folio, caf_range_id = r.id WHERE id = p_dte;
  RETURN QUERY SELECT r.next_folio, r.id, r.caf_xml_enc;
END $$;

/** Folios restantes bajo el umbral (alerta de stock). */
CREATE OR REPLACE FUNCTION billing.caf_low_stock(p_alert_pct numeric)
RETURNS TABLE(issuer text, dte_type int, remaining bigint, authorized bigint, remaining_pct numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
  WITH t AS (SELECT * FROM (VALUES ('SPA', 33), ('SPA', 41), ('SPA', 61), ('FOUNDATION', 34), ('FOUNDATION', 61)) v(issuer, dte_type))
  SELECT t.issuer, t.dte_type, coalesce(s.remaining, 0), coalesce(s.authorized, 0), coalesce(s.remaining_pct, 0)
    FROM t LEFT JOIN billing.caf_stock s ON s.issuer::text = t.issuer AND s.dte_type = t.dte_type
   WHERE platform.ctx_is('FINANCE','ADMIN','SUPER_ADMIN','SYSTEM','AUDITOR')
     AND coalesce(s.remaining_pct, 0) < p_alert_pct
$$;

/** Resultado del envío al SII (o al proveedor). */
CREATE OR REPLACE FUNCTION billing.dte_mark(p_dte uuid, p_status billing."DteStatus", p_track text, p_xml_key text, p_error text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform, audit_core AS $$
DECLARE d billing.dte_documents%ROWTYPE; v_delay interval;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  SELECT * INTO d FROM billing.dte_documents WHERE id = p_dte FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DTE_NOT_FOUND'; END IF;
  IF p_status = 'CONTINGENCY' THEN
    -- Reintento con espera creciente: 5, 10, 20, 40 min... tope 6 horas.
    v_delay := least(interval '5 minutes' * power(2, d.attempts), interval '6 hours');
    UPDATE billing.dte_documents SET status = 'CONTINGENCY', attempts = attempts + 1, last_error = left(p_error, 500),
           next_attempt_at = now() + v_delay
     WHERE id = p_dte;
    IF d.attempts + 1 = 8 THEN
      INSERT INTO platform.ops_incidents (kind, ref_id, detail)
      VALUES ('DTE_CONTINGENCY', p_dte, format('DTE %s folio %s sin enviar tras 8 intentos: %s', d.dte_type, d.folio, left(p_error, 200)));
    END IF;
    RETURN;
  END IF;
  IF d.folio IS NULL THEN RAISE EXCEPTION 'DTE_WITHOUT_FOLIO'; END IF;
  UPDATE billing.dte_documents SET status = p_status, sii_track_id = coalesce(p_track, sii_track_id), xml_key = coalesce(p_xml_key, xml_key),
         issued_at = coalesce(issued_at, now()), last_error = CASE WHEN p_status = 'REJECTED' THEN left(p_error, 500) ELSE NULL END,
         attempts = attempts + 1
   WHERE id = p_dte;
  IF p_status = 'REJECTED' THEN
    INSERT INTO platform.ops_incidents (kind, ref_id, detail)
    VALUES ('DTE_REJECTED', p_dte, format('El SII rechazó el DTE %s folio %s: %s', d.dte_type, d.folio, left(coalesce(p_error, '?'), 200)));
  END IF;
  PERFORM audit_core.append('BILLING_SII', 'DTE_' || p_status::text, 'dte_documents', p_dte::text, NULL, NULL,
    jsonb_build_object('issuer', d.issuer, 'type', d.dte_type, 'folio', d.folio, 'track', p_track));
END $$;

/** Documento con su referencia (para armar el XML). */
CREATE OR REPLACE FUNCTION billing.dte_for_emission(p_dte uuid)
RETURNS TABLE(id uuid, issuer text, dte_type int, folio int, net_clp int, exempt_clp int, iva_clp int, total_clp int, description text,
              receiver_rut text, receiver_name text, created_at timestamptz, ref_type int, ref_folio int, ref_date date, is_blind boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
  SELECT d.id, d.issuer::text, d.dte_type::int, d.folio, d.net_clp, d.exempt_clp, d.iva_clp, d.total_clp, d.description,
         d.receiver_rut, d.receiver_name, d.created_at, r.dte_type::int, r.folio, (coalesce(r.issued_at, r.created_at) AT TIME ZONE 'America/Santiago')::date,
         d.is_blind
    FROM billing.dte_documents d LEFT JOIN billing.dte_documents r ON r.id = d.references_dte_id
   WHERE platform.ctx_is('SYSTEM','FINANCE','SUPER_ADMIN') AND d.id = p_dte
$$;

/** XML timbrado de cada DTE (respaldo legal: 6 años). Solo SYSTEM escribe. */
CREATE TABLE billing.dte_xml_store (
  dte_id      uuid PRIMARY KEY REFERENCES billing.dte_documents(id),
  xml         bytea NOT NULL CHECK (octet_length(xml) BETWEEN 200 AND 1048576),
  sha256      char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  stored_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE billing.dte_xml_store ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON billing.dte_xml_store TO koinonos_app;
CREATE POLICY dte_xml_read ON billing.dte_xml_store FOR SELECT USING (platform.ctx_is('FINANCE','SUPER_ADMIN','SYSTEM','AUDITOR'));

/** Guarda el XML timbrado (idempotente: el mismo DTE no cambia de XML). */
CREATE OR REPLACE FUNCTION billing.dte_store_xml(p_dte uuid, p_xml bytea) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, platform AS $$
DECLARE v_sha text := encode(sha256(p_xml), 'hex'); v_old text;
BEGIN
  IF NOT platform.ctx_is('SYSTEM') THEN RAISE EXCEPTION 'SYSTEM_ONLY' USING ERRCODE = '42501'; END IF;
  SELECT sha256 INTO v_old FROM billing.dte_xml_store WHERE dte_id = p_dte;
  IF FOUND THEN RETURN 'db:' || v_old; END IF;
  INSERT INTO billing.dte_xml_store (dte_id, xml, sha256) VALUES (p_dte, p_xml, v_sha);
  RETURN 'db:' || v_sha;
END $$;

/**
 * Factura B2B en cola (Finanzas). SpA: 33 afecta (neto + IVA 19 %).
 * Fundación: 34 exenta. Con p_bag_public_no se arma la factura ciega pastoral:
 * la glosa sale de org_anonymous.pae_blind_invoice_line y nunca nombra a
 * personas ni a la congregación atendida.
 */
CREATE OR REPLACE FUNCTION billing.queue_b2b_invoice(
  p_issuer billing."DteIssuer", p_receiver_rut text, p_receiver_name text, p_amount_clp int, p_description text,
  p_bag_public_no int, p_from date, p_to date, p_idem text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, org_anonymous, platform, audit_core AS $$
DECLARE v_id uuid; v_type int := CASE WHEN p_issuer = 'SPA' THEN 33 ELSE 34 END; v_desc text := p_description;
        v_net int := 0; v_exe int := 0; v_iva int := 0; v_total int;
BEGIN
  IF NOT platform.ctx_is('FINANCE','SUPER_ADMIN') THEN RAISE EXCEPTION 'FINANCE_ONLY' USING ERRCODE = '42501'; END IF;
  IF p_idem IS NULL OR length(p_idem) < 8 THEN RAISE EXCEPTION 'INVOICE_IDEMPOTENCY_KEY'; END IF;
  SELECT id INTO v_id FROM billing.dte_documents WHERE idempotency_key = 'b2b:' || p_idem;
  IF FOUND THEN RETURN v_id; END IF;
  IF p_receiver_rut !~ '^[0-9]{1,8}-[0-9K]$' THEN RAISE EXCEPTION 'INVOICE_RECEIVER_RUT'; END IF;
  IF p_amount_clp IS NULL OR p_amount_clp <= 0 THEN RAISE EXCEPTION 'INVOICE_AMOUNT'; END IF;
  IF p_bag_public_no IS NOT NULL THEN
    SELECT l.description INTO v_desc FROM org_anonymous.pae_blind_invoice_line(p_bag_public_no, p_from, p_to) l;
    IF v_desc IS NULL THEN RAISE EXCEPTION 'INVOICE_BAG_NOT_FOUND'; END IF;
  END IF;
  IF v_desc IS NULL OR length(trim(v_desc)) < 5 THEN RAISE EXCEPTION 'INVOICE_DESCRIPTION'; END IF;
  -- p_amount_clp es el total facturado; en la 33 se desglosa neto + IVA.
  IF v_type = 33 THEN
    v_net := round(p_amount_clp / 1.19); v_iva := p_amount_clp - v_net;
  ELSE
    v_exe := p_amount_clp;
  END IF;
  v_total := p_amount_clp;
  INSERT INTO billing.dte_documents (idempotency_key, issuer, dte_type, status, net_clp, exempt_clp, iva_clp, total_clp, description,
      is_blind, receiver_rut, receiver_name)
  VALUES ('b2b:' || p_idem, p_issuer, v_type, 'QUEUED', v_net, v_exe, v_iva, v_total, left(trim(v_desc), 200),
      p_bag_public_no IS NOT NULL, p_receiver_rut, left(trim(p_receiver_name), 100))
  RETURNING id INTO v_id;
  PERFORM audit_core.append('BILLING_SII', 'B2B_INVOICE_QUEUED', 'dte_documents', v_id::text, NULL, NULL,
    jsonb_build_object('issuer', p_issuer, 'type', v_type, 'total', v_total, 'blind', p_bag_public_no IS NOT NULL));
  RETURN v_id;
END $$;

-- ---------------------------------------------------------- compras y F29

/** Documentos de compra del mes, clasificados para el crédito fiscal. */
CREATE TABLE billing.purchase_invoices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer        billing."DteIssuer" NOT NULL,
  period        date NOT NULL CHECK (period = date_trunc('month', period)::date),
  supplier_rut  text NOT NULL CHECK (supplier_rut ~ '^[0-9]{1,8}-[0-9K]$'),
  doc_type      smallint NOT NULL CHECK (doc_type IN (33, 34, 46, 56, 61)),
  folio         bigint NOT NULL CHECK (folio > 0),
  net_clp       int NOT NULL DEFAULT 0,
  exempt_clp    int NOT NULL DEFAULT 0,
  iva_clp       int NOT NULL DEFAULT 0,
  -- AFECTO: crédito íntegro; COMUN: proporcional (Art. 23 N° 3); EXENTO: sin crédito.
  usage         text NOT NULL CHECK (usage IN ('AFECTO','COMUN','EXENTO')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  UNIQUE (issuer, supplier_rut, doc_type, folio)
);
ALTER TABLE billing.purchase_invoices ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON billing.purchase_invoices TO koinonos_app;
CREATE POLICY purchases_finance ON billing.purchase_invoices FOR ALL
  USING (platform.ctx_is('FINANCE','SUPER_ADMIN','SYSTEM','AUDITOR'))
  WITH CHECK (platform.ctx_is('FINANCE','SUPER_ADMIN'));

ALTER TABLE billing.f29_drafts
  ADD COLUMN credit_iva_specific_clp bigint NOT NULL DEFAULT 0,
  ADD COLUMN credit_iva_common_clp   bigint NOT NULL DEFAULT 0,
  ADD COLUMN iva_to_pay_clp          bigint NOT NULL DEFAULT 0,
  ADD COLUMN remanente_clp           bigint NOT NULL DEFAULT 0,
  ADD COLUMN total_to_pay_clp        bigint NOT NULL DEFAULT 0,
  ADD COLUMN ytd_affect_clp          bigint NOT NULL DEFAULT 0,
  ADD COLUMN ytd_exempt_clp          bigint NOT NULL DEFAULT 0;

/**
 * Borrador F29 de un emisor y mes:
 *   ventas afectas (33 − NC) y exentas (34, 41 − NC) emitidas en el mes;
 *   débito IVA; crédito específico íntegro y crédito de uso común × factor;
 *   factor de proporcionalidad = ventas afectas / ventas totales acumuladas
 *   del año hasta el mes (Art. 23 N° 3 DL 825, cálculo provisional mensual);
 *   retenciones de BHE recibidas por la SpA en el mes; PPM = tasa × ventas netas.
 */
CREATE OR REPLACE FUNCTION billing.f29_compute(p_issuer billing."DteIssuer", p_period date, p_ppm_pct numeric)
RETURNS billing.f29_drafts
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, billing, clinical_core, platform, audit_core AS $$
DECLARE
  v_from timestamptz := (p_period::timestamp) AT TIME ZONE 'America/Santiago';
  v_to   timestamptz := ((p_period + interval '1 month')::timestamp) AT TIME ZONE 'America/Santiago';
  v_year timestamptz := (date_trunc('year', p_period)::timestamp) AT TIME ZONE 'America/Santiago';
  v_aff bigint; v_exe bigint; v_debit bigint; v_ytd_aff bigint; v_ytd_exe bigint; v_factor numeric;
  v_cr_total bigint; v_cr_spec bigint; v_cr_common bigint; v_cr_usable bigint; v_ret bigint; v_ppm bigint; v_prev_rem bigint;
  r billing.f29_drafts%ROWTYPE;
BEGIN
  IF NOT platform.ctx_is('FINANCE','SUPER_ADMIN','SYSTEM') THEN RAISE EXCEPTION 'FINANCE_ONLY' USING ERRCODE = '42501'; END IF;
  IF p_period <> date_trunc('month', p_period)::date THEN RAISE EXCEPTION 'F29_PERIOD_INVALID'; END IF;

  WITH s AS (
    SELECT d.dte_type, coalesce(ref.dte_type, d.dte_type) AS base_type, d.net_clp, d.exempt_clp, d.iva_clp, d.issued_at
      FROM billing.dte_documents d LEFT JOIN billing.dte_documents ref ON ref.id = d.references_dte_id
     WHERE d.issuer = p_issuer AND d.folio IS NOT NULL AND d.status IN ('SENT','ACCEPTED','ACCEPTED_WITH_REPAIRS')
       AND d.issued_at >= v_year AND d.issued_at < v_to)
  SELECT
    coalesce(sum(CASE WHEN base_type = 33 THEN (CASE WHEN dte_type = 61 THEN -net_clp ELSE net_clp END) END) FILTER (WHERE issued_at >= v_from), 0),
    coalesce(sum(CASE WHEN base_type IN (34, 41) THEN (CASE WHEN dte_type = 61 THEN -exempt_clp ELSE exempt_clp END) END) FILTER (WHERE issued_at >= v_from), 0),
    coalesce(sum(CASE WHEN dte_type = 61 THEN -iva_clp ELSE iva_clp END) FILTER (WHERE issued_at >= v_from), 0),
    coalesce(sum(CASE WHEN base_type = 33 THEN (CASE WHEN dte_type = 61 THEN -net_clp ELSE net_clp END) END), 0),
    coalesce(sum(CASE WHEN base_type IN (34, 41) THEN (CASE WHEN dte_type = 61 THEN -exempt_clp ELSE exempt_clp END) END), 0)
  INTO v_aff, v_exe, v_debit, v_ytd_aff, v_ytd_exe FROM s;

  v_factor := CASE WHEN v_ytd_aff + v_ytd_exe <= 0 THEN 0 ELSE round(v_ytd_aff::numeric / (v_ytd_aff + v_ytd_exe), 6) END;

  SELECT coalesce(sum(CASE WHEN doc_type = 61 THEN -iva_clp ELSE iva_clp END), 0),
         coalesce(sum(CASE WHEN doc_type = 61 THEN -iva_clp ELSE iva_clp END) FILTER (WHERE usage = 'AFECTO'), 0),
         coalesce(sum(CASE WHEN doc_type = 61 THEN -iva_clp ELSE iva_clp END) FILTER (WHERE usage = 'COMUN'), 0)
    INTO v_cr_total, v_cr_spec, v_cr_common
    FROM billing.purchase_invoices WHERE issuer = p_issuer AND period = p_period;
  v_cr_usable := v_cr_spec + round(v_cr_common * v_factor);

  -- Retención de honorarios: BHE recibidas y validadas por la SpA en el mes.
  v_ret := CASE WHEN p_issuer = 'SPA' THEN coalesce((
    SELECT sum(m.retencion_sii_clp) FROM clinical_core.monthly_settlements m JOIN clinical_core.settlement_invoices i ON i.id = m.invoice_id
     WHERE i.status = 'VALIDATED' AND i.doc_kind = 'BHE' AND i.received_at >= v_from AND i.received_at < v_to), 0) ELSE 0 END;
  v_ppm := round((v_aff + v_exe) * p_ppm_pct / 100.0);
  SELECT remanente_clp INTO v_prev_rem FROM billing.f29_drafts WHERE issuer = p_issuer AND period = (p_period - interval '1 month')::date;

  INSERT INTO billing.f29_drafts AS f (issuer, period, sales_affect_clp, sales_exempt_clp, debit_iva_clp, credit_iva_total_clp,
      proportional_factor, credit_iva_usable_clp, retentions_clp, ppm_clp, credit_iva_specific_clp, credit_iva_common_clp,
      iva_to_pay_clp, remanente_clp, total_to_pay_clp, ytd_affect_clp, ytd_exempt_clp, generated_at)
  VALUES (p_issuer, p_period, v_aff, v_exe, v_debit, v_cr_total, v_factor, v_cr_usable, v_ret, v_ppm, v_cr_spec, v_cr_common,
      greatest(v_debit - v_cr_usable - coalesce(v_prev_rem, 0), 0), greatest(v_cr_usable + coalesce(v_prev_rem, 0) - v_debit, 0),
      greatest(v_debit - v_cr_usable - coalesce(v_prev_rem, 0), 0) + v_ret + v_ppm, v_ytd_aff, v_ytd_exe, now())
  ON CONFLICT (issuer, period) DO UPDATE SET
      sales_affect_clp = EXCLUDED.sales_affect_clp, sales_exempt_clp = EXCLUDED.sales_exempt_clp, debit_iva_clp = EXCLUDED.debit_iva_clp,
      credit_iva_total_clp = EXCLUDED.credit_iva_total_clp, proportional_factor = EXCLUDED.proportional_factor,
      credit_iva_usable_clp = EXCLUDED.credit_iva_usable_clp, retentions_clp = EXCLUDED.retentions_clp, ppm_clp = EXCLUDED.ppm_clp,
      credit_iva_specific_clp = EXCLUDED.credit_iva_specific_clp, credit_iva_common_clp = EXCLUDED.credit_iva_common_clp,
      iva_to_pay_clp = EXCLUDED.iva_to_pay_clp, remanente_clp = EXCLUDED.remanente_clp, total_to_pay_clp = EXCLUDED.total_to_pay_clp,
      ytd_affect_clp = EXCLUDED.ytd_affect_clp, ytd_exempt_clp = EXCLUDED.ytd_exempt_clp, generated_at = now()
  RETURNING * INTO r;
  PERFORM audit_core.append('BILLING_SII', 'F29_DRAFTED', 'f29_drafts', r.id::text, NULL, NULL,
    jsonb_build_object('issuer', p_issuer, 'period', p_period, 'factor', v_factor, 'total', r.total_to_pay_clp));
  RETURN r;
END $$;

-- ============================================================ 3. Panel ejecutivo

/**
 * KPIs agregados del mes (sin datos personales). Solo Finanzas, Administración
 * y Superadministración.
 */
CREATE OR REPLACE FUNCTION platform.executive_kpis(p_month date, p_ij_capacity int, p_ij_alert_pct numeric)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, billing, clinical_core AS $$
DECLARE
  v_from timestamptz := (date_trunc('month', p_month)::timestamp) AT TIME ZONE 'America/Santiago';
  v_to   timestamptz := ((date_trunc('month', p_month) + interval '1 month')::timestamp) AT TIME ZONE 'America/Santiago';
  v jsonb := '{}'::jsonb; v_ij int;
BEGIN
  IF NOT platform.ctx_is('FINANCE','ADMIN','SUPER_ADMIN') THEN RAISE EXCEPTION 'EXECUTIVE_ONLY' USING ERRCODE = '42501'; END IF;

  -- MRR: cuota mensual equivalente de los planes en cuotas activos.
  v := v || jsonb_build_object('mrr_clp', coalesce((SELECT sum(round(net_price_clp::numeric / installments)) FROM clinical_core.care_plans
                                                    WHERE status = 'ACTIVE' AND installments > 1 AND funding_source = 'PRIVATE'), 0));
  v := v || jsonb_build_object('active_plans', coalesce((SELECT jsonb_object_agg(plan_code, n) FROM
            (SELECT plan_code, count(*) n FROM clinical_core.care_plans WHERE status = 'ACTIVE' GROUP BY plan_code) x), '{}'::jsonb));
  v := v || jsonb_build_object('collected_clp', coalesce((SELECT sum(amount_clp - refunded_clp) FROM billing.payments
                                                          WHERE status IN ('PAID','REFUNDED') AND paid_at >= v_from AND paid_at < v_to), 0));
  v := v || jsonb_build_object('collected_by_gateway', coalesce((SELECT jsonb_object_agg(gateway, s) FROM
            (SELECT gateway::text, sum(amount_clp - refunded_clp) s FROM billing.payments
              WHERE status IN ('PAID','REFUNDED') AND paid_at >= v_from AND paid_at < v_to GROUP BY gateway) x), '{}'::jsonb));

  -- Churn PAT: planes en cuotas con una cuota sin cobrar tras los reintentos, sobre los activos del mes.
  v := v || jsonb_build_object('pat', (SELECT jsonb_build_object(
      'base', count(DISTINCT c.id),
      'churned', count(DISTINCT c.id) FILTER (WHERE EXISTS (
          SELECT 1 FROM billing.payments p WHERE p.care_plan_id = c.id AND p.status = 'FAILED'
             AND NOT EXISTS (SELECT 1 FROM billing.payment_attempts a WHERE a.payment_id = p.id AND a.executed_at IS NULL)
             AND EXISTS (SELECT 1 FROM billing.payment_attempts a WHERE a.payment_id = p.id AND a.executed_at >= v_from AND a.executed_at < v_to))),
      'in_retry', count(DISTINCT c.id) FILTER (WHERE EXISTS (
          SELECT 1 FROM billing.payments p JOIN billing.payment_attempts a ON a.payment_id = p.id
           WHERE p.care_plan_id = c.id AND p.status = 'FAILED' AND a.executed_at IS NULL)))
    FROM clinical_core.care_plans c
   WHERE c.installments > 1 AND c.funding_source = 'PRIVATE' AND c.started_at < v_to AND (c.status IN ('ACTIVE','SUSPENDED','CANCELLED','COMPLETED'))
     AND EXISTS (SELECT 1 FROM billing.payments p WHERE p.care_plan_id = c.id AND p.gateway = 'ONECLICK')));

  -- Ocupación: minutos agendados sobre minutos disponibles, por profesión.
  v := v || jsonb_build_object('occupancy', coalesce((SELECT jsonb_agg(jsonb_build_object('profession', profession, 'available_min', avail,
              'booked_min', booked, 'pct', CASE WHEN avail > 0 THEN round(100.0 * booked / avail, 1) END) ORDER BY profession) FROM (
      SELECT pr.profession,
             coalesce((SELECT sum(extract(epoch FROM (least(b.ends_at, v_to) - greatest(b.starts_at, v_from))) / 60)
                         FROM clinical_core.availability_blocks b JOIN clinical_core.practitioners p2 ON p2.id = b.practitioner_id
                        WHERE p2.profession = pr.profession AND b.ends_at > v_from AND b.starts_at < v_to), 0)::bigint AS avail,
             coalesce((SELECT sum(extract(epoch FROM (a.ends_at - a.starts_at)) / 60)
                         FROM clinical_core.appointments a JOIN clinical_core.practitioners p3 ON p3.id = a.practitioner_id
                        WHERE p3.profession = pr.profession AND a.starts_at >= v_from AND a.starts_at < v_to
                          AND a.status NOT IN ('CANCELLED_BY_PATIENT','CANCELLED_BY_PROVIDER')), 0)::bigint AS booked
        FROM (SELECT DISTINCT profession FROM clinical_core.practitioners WHERE is_active) pr) o), '[]'::jsonb));

  -- Psiquiatría IJ: cupos usados del mes frente a la capacidad (alerta al 85 %).
  SELECT count(*) INTO v_ij FROM clinical_core.appointments a
   WHERE a.service_kind = 'PSYCHIATRY_IJ' AND a.starts_at >= v_from AND a.starts_at < v_to
     AND a.status NOT IN ('CANCELLED_BY_PATIENT','CANCELLED_BY_PROVIDER');
  v := v || jsonb_build_object('psychiatry_ij', jsonb_build_object('used', v_ij, 'capacity', p_ij_capacity,
          'pct', CASE WHEN p_ij_capacity > 0 THEN round(100.0 * v_ij / p_ij_capacity, 1) END,
          'alert', p_ij_capacity > 0 AND 100.0 * v_ij / p_ij_capacity >= p_ij_alert_pct));

  -- NPS por segmento (nota de la plataforma; % promotores 9-10 − % detractores 0-6).
  v := v || jsonb_build_object('nps', coalesce((SELECT jsonb_agg(jsonb_build_object('segment', seg, 'n', n,
              'nps', round(100.0 * (prom - det) / n, 1), 'specialist_avg', spec) ORDER BY seg) FROM (
      SELECT CASE WHEN c.plan_code = 'FONASA' THEN 'Fonasa' WHEN c.funding_source IN ('PAE_BAG','INSTITUTIONAL_BAG') THEN 'Institucional / PAE'
                  WHEN c.plan_code LIKE 'CRAFT%' THEN 'CRAFT' WHEN c.plan_code IS NULL THEN 'Sin plan' ELSE 'Isapre / particular' END AS seg,
             count(*) AS n, count(*) FILTER (WHERE r.score_platform_0_10 >= 9) AS prom, count(*) FILTER (WHERE r.score_platform_0_10 <= 6) AS det,
             round(avg(r.score_specialist_0_10), 2) AS spec
        FROM clinical_core.specialist_nps_ratings r JOIN clinical_core.appointments a ON a.id = r.appointment_id
        LEFT JOIN clinical_core.care_plans c ON c.id = a.care_plan_id
       WHERE r.created_at >= v_from - interval '2 months' AND r.created_at < v_to
       GROUP BY 1) x), '[]'::jsonb));

  -- Sesiones del mes por estado (no-show incluido).
  v := v || jsonb_build_object('appointments', coalesce((SELECT jsonb_object_agg(status, n) FROM
            (SELECT status::text, count(*) n FROM clinical_core.appointments WHERE starts_at >= v_from AND starts_at < v_to GROUP BY status) x), '{}'::jsonb));

  -- Flujo esperado: cuotas por cobrar de los próximos 6 meses y liquidaciones pendientes de pago.
  v := v || jsonb_build_object('receivables', coalesce((SELECT jsonb_agg(jsonb_build_object('month', m, 'clp', s) ORDER BY m) FROM
            (SELECT to_char(date_trunc('month', due_on), 'YYYY-MM') m, sum(amount_clp) s FROM billing.payments
              WHERE status IN ('PENDING','FAILED') AND due_on < (date_trunc('month', p_month) + interval '6 months')::date
              GROUP BY 1) x), '[]'::jsonb));
  v := v || jsonb_build_object('payouts_pending_clp', coalesce((SELECT sum(liquido_a_pagar_clp) FROM clinical_core.monthly_settlements
                                                                WHERE status IN ('OPEN','CLOSED','NOTICE_SENT','INVOICE_RECEIVED','ROLLED_OVER')), 0));
  v := v || jsonb_build_object('open_incidents', coalesce((SELECT jsonb_object_agg(kind, n) FROM
            (SELECT kind, count(*) n FROM platform.ops_incidents WHERE resolved_at IS NULL GROUP BY kind) x), '{}'::jsonb));
  RETURN v;
END $$;

-- ============================================================ 4. Paquetes de auditoría

/**
 * Conjuntos de datos de los 4 paquetes oficiales. Solo AUDITOR y
 * SUPER_ADMIN. Ningún conjunto entrega contenido clínico, nombres ni RUT:
 * solo identificadores, fechas, estados y hashes.
 */
CREATE OR REPLACE FUNCTION audit_core.export_dataset(p_dataset text, p_from timestamptz, p_to timestamptz)
RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, audit_core, clinical_core, education, billing, org_anonymous, platform AS $$
BEGIN
  IF NOT platform.ctx_is('AUDITOR','SUPER_ADMIN') THEN RAISE EXCEPTION 'AUDITOR_ONLY' USING ERRCODE = '42501'; END IF;
  CASE p_dataset
  -- ---------------------------------------------------------------- comunes
  WHEN 'chain_verification' THEN
    RETURN QUERY SELECT to_jsonb(v) FROM audit_core.verify_chain() v;
  WHEN 'audit_log_clinical' THEN
    RETURN QUERY SELECT jsonb_build_object('seq', l.seq, 'event_id', l.event_id, 'occurred_at', l.occurred_at, 'module', l.module,
        'actor_id', l.actor_id, 'actor_role', l.actor_role, 'action', l.action, 'entity_type', l.entity_type, 'entity_id', l.entity_id,
        'before_hash', l.before_hash, 'after_hash', l.after_hash, 'prev_row_hash', l.prev_row_hash, 'current_row_hash', l.current_row_hash)
      FROM audit_core.audit_logs l
     WHERE l.module IN ('CLINICAL','TRIAGE','RING_FENCING','ROM','SECURITY_ACCESS') AND l.occurred_at >= p_from AND l.occurred_at < p_to
     ORDER BY l.seq;
  WHEN 'audit_log_education' THEN
    RETURN QUERY SELECT jsonb_build_object('seq', l.seq, 'event_id', l.event_id, 'occurred_at', l.occurred_at, 'actor_role', l.actor_role,
        'action', l.action, 'entity_type', l.entity_type, 'entity_id', l.entity_id, 'prev_row_hash', l.prev_row_hash, 'current_row_hash', l.current_row_hash)
      FROM audit_core.audit_logs l WHERE l.module = 'EDUCATION' AND l.occurred_at >= p_from AND l.occurred_at < p_to ORDER BY l.seq;
  WHEN 'audit_log_billing' THEN
    RETURN QUERY SELECT jsonb_build_object('seq', l.seq, 'event_id', l.event_id, 'occurred_at', l.occurred_at, 'actor_role', l.actor_role,
        'action', l.action, 'entity_type', l.entity_type, 'entity_id', l.entity_id, 'metadata', l.metadata,
        'prev_row_hash', l.prev_row_hash, 'current_row_hash', l.current_row_hash)
      FROM audit_core.audit_logs l WHERE l.module = 'BILLING_SII' AND l.occurred_at >= p_from AND l.occurred_at < p_to ORDER BY l.seq;
  WHEN 'audit_log_privacy' THEN
    RETURN QUERY SELECT jsonb_build_object('seq', l.seq, 'event_id', l.event_id, 'occurred_at', l.occurred_at, 'actor_role', l.actor_role,
        'action', l.action, 'entity_type', l.entity_type, 'prev_row_hash', l.prev_row_hash, 'current_row_hash', l.current_row_hash)
      FROM audit_core.audit_logs l WHERE (l.module = 'IDOK_DO' OR l.action ILIKE 'ARCOP%' OR l.action ILIKE '%PAE%')
       AND l.occurred_at >= p_from AND l.occurred_at < p_to ORDER BY l.seq;
  -- ---------------------------------------------------------------- 1. sanitaria
  WHEN 'consents' THEN
    RETURN QUERY SELECT jsonb_build_object('consent_id', c.id, 'patient_ref', c.patient_id, 'template_version', t.version,
        'signer_role', c.signer_role, 'status', c.status, 'otp_verified', c.otp_hash IS NOT NULL, 'signed_at', c.signed_at, 'revoked_at', c.revoked_at)
      FROM clinical_core.consents c JOIN clinical_core.consent_templates t ON t.id = c.template_id
     WHERE c.created_at < p_to AND (c.signed_at IS NULL OR c.signed_at >= p_from OR c.revoked_at >= p_from) ORDER BY c.created_at;
  WHEN 'addenda' THEN
    RETURN QUERY SELECT jsonb_build_object('addendum_id', a.id, 'note_id', a.note_id, 'author_id', a.author_id, 'content_sha256', a.content_sha256,
        'key_version', a.key_version, 'signed_at', a.signed_at)
      FROM clinical_core.clinical_addenda a WHERE a.signed_at >= p_from AND a.signed_at < p_to ORDER BY a.signed_at;
  WHEN 'rom' THEN
    RETURN QUERY SELECT jsonb_build_object('rom_id', r.id, 'patient_ref', r.patient_id, 'care_plan_id', r.care_plan_id, 'instrument', r.instrument,
        'session_number', r.session_number, 'status', r.status, 'sent_at', r.sent_at, 'completed_at', r.completed_at,
        'item9_flag', coalesce(r.item9_score, 0) > 0)
      FROM clinical_core.rom_assessments r WHERE r.sent_at >= p_from AND r.sent_at < p_to ORDER BY r.sent_at;
  WHEN 'urgent_referrals' THEN
    RETURN QUERY SELECT jsonb_build_object('incident_id', s.id, 'kind', s.kind, 'patient_ref', s.patient_id, 'involves_minor', s.involves_minor,
        'emergency_line_shown', s.emergency_line_shown, 'emergency_line_clicked', s.emergency_line_clicked, 'status', s.status,
        'handled_by', s.handled_by, 'created_at', s.created_at, 'resolved_at', s.resolved_at,
        'minutes_to_resolution', round(extract(epoch FROM (s.resolved_at - s.created_at)) / 60))
      FROM clinical_core.safety_incidents s WHERE s.created_at >= p_from AND s.created_at < p_to ORDER BY s.created_at;
  -- ---------------------------------------------------------------- 2. educacional
  WHEN 'screenings' THEN
    RETURN QUERY SELECT jsonb_build_object('school_id', s.school_id, 'year', s.year, 'cut', s.cut, 'cycle', s.cycle, 'course_label', s.course_label,
        'respondents', s.respondents, 'complete_mental_health', s.complete_mental_health, 'vulnerable', s.vulnerable,
        'symptomatic_but_content', s.symptomatic_but_content, 'troubled', s.troubled, 'created_at', s.created_at)
      FROM education.screening_aggregates s WHERE s.created_at >= p_from AND s.created_at < p_to ORDER BY s.created_at;
  WHEN 'trainings' THEN
    RETURN QUERY SELECT jsonb_build_object('training_id', t.id, 'school_id', t.school_id, 'title', t.title, 'held_at', t.held_at,
        'attendees', t.attendees, 'facilitator', t.facilitator, 'acta_on_file', t.acta_file_key IS NOT NULL)
      FROM education.training_records t WHERE t.held_at >= p_from AND t.held_at < p_to ORDER BY t.held_at;
  WHEN 'protocols' THEN
    RETURN QUERY SELECT jsonb_build_object('case_id', c.id, 'school_id', c.school_id, 'protocol', c.protocol, 'status', c.status,
        'opened_at', c.opened_at,
        'step_24h_on_time', c.step_24h_done_at IS NOT NULL AND c.step_24h_done_at <= c.due_24h_at,
        'step_48h_on_time', c.step_48h_done_at IS NOT NULL AND c.step_48h_done_at <= c.due_48h_at,
        'step_10d_on_time', c.step_10d_done_at IS NOT NULL AND c.step_10d_done_at <= c.due_10d_at,
        'step_24h_done_at', c.step_24h_done_at, 'step_48h_done_at', c.step_48h_done_at, 'step_10d_done_at', c.step_10d_done_at, 'closed_at', c.closed_at)
      FROM education.protocol_cases c WHERE c.opened_at >= p_from AND c.opened_at < p_to ORDER BY c.opened_at;
  WHEN 'pme_folders' THEN
    RETURN QUERY SELECT jsonb_build_object('folder_id', f.id, 'school_id', f.school_id, 'month', f.month, 'sha256', f.sha256, 'generated_at', f.generated_at)
      FROM education.sep_monthly_folders f WHERE f.generated_at >= p_from AND f.generated_at < p_to ORDER BY f.month;
  -- ---------------------------------------------------------------- 3. tributaria y financiera
  WHEN 'payments_dte_reconciliation' THEN
    RETURN QUERY SELECT jsonb_build_object('payment_id', p.id, 'gateway', p.gateway, 'status', p.status, 'amount_clp', p.amount_clp,
        'refunded_clp', p.refunded_clp, 'paid_at', p.paid_at, 'buy_order', p.buy_order, 'gateway_tx_id', p.gateway_tx_id,
        'dte_ids', (SELECT jsonb_agg(d.id) FROM billing.dte_documents d WHERE d.payment_id = p.id),
        'dte_total_clp', coalesce((SELECT sum(CASE WHEN d.dte_type = 61 THEN -d.total_clp ELSE d.total_clp END) FROM billing.dte_documents d WHERE d.payment_id = p.id), 0),
        'difference_clp', (p.amount_clp - p.refunded_clp) - coalesce((SELECT sum(CASE WHEN d.dte_type = 61 THEN -d.total_clp ELSE d.total_clp END)
                                                      FROM billing.dte_documents d WHERE d.payment_id = p.id), 0))
      FROM billing.payments p WHERE p.paid_at >= p_from AND p.paid_at < p_to ORDER BY p.paid_at;
  WHEN 'dte_issued' THEN
    RETURN QUERY SELECT jsonb_build_object('dte_id', d.id, 'issuer', d.issuer, 'dte_type', d.dte_type, 'folio', d.folio, 'status', d.status,
        'net_clp', d.net_clp, 'exempt_clp', d.exempt_clp, 'iva_clp', d.iva_clp, 'total_clp', d.total_clp, 'is_blind', d.is_blind,
        'references_dte_id', d.references_dte_id, 'payment_id', d.payment_id, 'appointment_id', d.appointment_id,
        'caf_range_id', d.caf_range_id, 'sii_track_id', d.sii_track_id, 'issued_at', d.issued_at, 'created_at', d.created_at)
      FROM billing.dte_documents d WHERE d.created_at >= p_from AND d.created_at < p_to ORDER BY d.issuer, d.dte_type, d.folio NULLS LAST;
  WHEN 'caf_folios' THEN
    RETURN QUERY SELECT jsonb_build_object('caf_range_id', r.id, 'issuer', r.issuer, 'dte_type', r.dte_type, 'folio_from', r.folio_from,
        'folio_to', r.folio_to, 'next_folio', r.next_folio, 'used', r.next_folio - r.folio_from,
        'assigned_documents', (SELECT count(*) FROM billing.dte_documents d WHERE d.caf_range_id = r.id),
        'gaps', (r.next_folio - r.folio_from) - (SELECT count(*) FROM billing.dte_documents d WHERE d.caf_range_id = r.id),
        'authorized_at', r.authorized_at, 'exhausted_at', r.exhausted_at)
      FROM billing.caf_folio_ranges r ORDER BY r.issuer, r.dte_type, r.folio_from;
  WHEN 'f29_drafts' THEN
    RETURN QUERY SELECT to_jsonb(f) - 'id' FROM billing.f29_drafts f
     WHERE (f.period::timestamp AT TIME ZONE 'America/Santiago') < p_to AND ((f.period + interval '1 month')::timestamp AT TIME ZONE 'America/Santiago') > p_from
     ORDER BY f.issuer, f.period;
  WHEN 'settlements' THEN
    RETURN QUERY SELECT jsonb_build_object('settlement_no', m.settlement_no, 'practitioner_id', m.practitioner_id, 'period', m.period, 'status', m.status,
        'merit_level', m.merit_level, 'tier_pct', m.tier_pct, 'total_atenciones_clp', m.total_atenciones_clp,
        'descuento_plataforma_clp', m.descuento_plataforma_clp, 'monto_bruto_boleta_clp', m.monto_bruto_boleta_clp, 'tax_regime', m.tax_regime,
        'retention_pct', m.retention_pct, 'retencion_sii_clp', m.retencion_sii_clp, 'liquido_a_pagar_clp', m.liquido_a_pagar_clp,
        'invoice_status', (SELECT i.status FROM clinical_core.settlement_invoices i WHERE i.id = m.invoice_id),
        'payout_batch', (SELECT b.batch_no FROM clinical_core.payout_batches b WHERE b.id = m.payout_batch_id),
        'formula_ok', m.descuento_plataforma_clp + m.monto_bruto_boleta_clp = m.total_atenciones_clp
                      AND m.retencion_sii_clp + m.liquido_a_pagar_clp = m.monto_bruto_boleta_clp)
      FROM clinical_core.monthly_settlements m
     WHERE (m.period::timestamp AT TIME ZONE 'America/Santiago') < p_to AND ((m.period + interval '1 month')::timestamp AT TIME ZONE 'America/Santiago') > p_from
     ORDER BY m.period, m.settlement_no;
  -- ---------------------------------------------------------------- 4. privacidad y ética
  WHEN 'k_anonymity' THEN
    RETURN QUERY SELECT jsonb_build_object('campaign_id', c.id, 'instrument_version', c.instrument_version, 'calibration_status', c.calibration_status,
        'closes_on', c.closes_on, 'min_group', k.min_group, 'min_block', k.min_block, 'groups', k.groups, 'compliant', k.compliant)
      FROM org_anonymous.idok_campaigns c CROSS JOIN LATERAL org_anonymous.k_anonymity_proof(c.id, 5) k
     WHERE c.opens_on < (p_to AT TIME ZONE 'America/Santiago')::date ORDER BY c.opens_on;
  WHEN 'isolation' THEN
    RETURN QUERY SELECT jsonb_build_object('check', 'isolation_violations', 'constraint_name', v.constraint_name, 'from_schema', v.from_schema, 'to_schema', v.to_schema)
      FROM org_anonymous.isolation_violations() v
    UNION ALL
    SELECT jsonb_build_object('check', 'forbidden_columns', 'table_name', f.table_name, 'column_name', f.column_name)
      FROM org_anonymous.forbidden_columns() f;
  WHEN 'arcop' THEN
    RETURN QUERY SELECT jsonb_build_object('request_id', a.id, 'kind', a.kind, 'status', a.status, 'created_at', a.created_at, 'due_at', a.due_at,
        'fulfilled_at', a.fulfilled_at, 'on_time', a.fulfilled_at IS NOT NULL AND a.fulfilled_at <= a.due_at, 'export_sha256', a.export_sha256)
      FROM clinical_core.arcop_requests a WHERE a.created_at >= p_from AND a.created_at < p_to ORDER BY a.created_at;
  WHEN 'blind_invoices' THEN
    RETURN QUERY SELECT jsonb_build_object('dte_id', d.id, 'issuer', d.issuer, 'dte_type', d.dte_type, 'folio', d.folio, 'total_clp', d.total_clp,
        'description', d.description, 'receiver_rut_present', d.receiver_rut IS NOT NULL,
        'description_has_rut', d.description ~ '[0-9]{1,2}\.?[0-9]{3}\.?[0-9]{3}-[0-9kK]',
        'template_ok', d.description ~ '^Bolsa Institucional Anónima N° [0-9]+')
      FROM billing.dte_documents d WHERE d.is_blind AND d.created_at >= p_from AND d.created_at < p_to ORDER BY d.created_at;
  ELSE
    RAISE EXCEPTION 'AUDIT_DATASET_UNKNOWN %', p_dataset;
  END CASE;
END $$;

/** Registra la exportación de un paquete (quién, cuál, período y hash del ZIP). */
CREATE OR REPLACE FUNCTION audit_core.log_package_export(p_package text, p_from timestamptz, p_to timestamptz, p_sha256 text, p_chain_ok boolean)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, audit_core, platform AS $$
BEGIN
  IF NOT platform.ctx_is('AUDITOR','SUPER_ADMIN') THEN RAISE EXCEPTION 'AUDITOR_ONLY' USING ERRCODE = '42501'; END IF;
  RETURN audit_core.append('SECURITY_ACCESS', 'AUDIT_PACKAGE_EXPORTED', 'audit_package', p_package, NULL, p_sha256,
    jsonb_build_object('from', p_from, 'to', p_to, 'chain_ok', p_chain_ok));
END $$;

-- ============================================================ corrección CRAFT (zona horaria)

/**
 * La fecha de inscripción se compara en hora de Chile. Antes se usaba la fecha
 * UTC: entre las 21:00 y las 24:00 de Chile ninguna fecha era válida.
 */
CREATE OR REPLACE FUNCTION clinical_core.craft_update_enrollment(p_enrollment uuid, p_status text, p_engaged_on date)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE e clinical_core.craft_enrollments%ROWTYPE;
BEGIN
  SELECT * INTO e FROM clinical_core.craft_enrollments WHERE id = p_enrollment;
  IF NOT FOUND OR NOT clinical_core.can_manage_craft(e.group_id) THEN RAISE EXCEPTION 'CRAFT_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('ACTIVE','COMPLETED','WITHDRAWN') THEN RAISE EXCEPTION 'CRAFT_STATUS_INVALID'; END IF;
  IF p_engaged_on IS NOT NULL AND (p_engaged_on < (e.enrolled_at AT TIME ZONE 'America/Santiago')::date
                                   OR p_engaged_on > (now() AT TIME ZONE 'America/Santiago')::date) THEN
    RAISE EXCEPTION 'CRAFT_ENGAGED_DATE';
  END IF;
  UPDATE clinical_core.craft_enrollments
     SET status = p_status, loved_one_engaged_on = coalesce(p_engaged_on, loved_one_engaged_on)
   WHERE id = p_enrollment;
  PERFORM audit_core.append('CLINICAL', 'CRAFT_ENROLLMENT_UPDATED', 'craft_enrollments', p_enrollment::text, NULL, NULL,
    jsonb_build_object('status', p_status, 'engaged', p_engaged_on IS NOT NULL));
END $$;

-- ============================================================ permisos

REVOKE EXECUTE ON FUNCTION
  billing.checkout_plan(uuid, text, int, int, int, int, int[], jsonb, int, billing."PaymentGateway", uuid, text),
  billing.my_payments(uuid), billing.payment_begin(uuid, billing."PaymentGateway", text, text),
  billing.payment_lookup(billing."PaymentGateway", text, text),
  billing.payment_settle(uuid, boolean, int, text, text, jsonb, int[]), billing.payments_to_charge(int),
  billing.payment_refund(uuid, int, text), billing.card_inscription_start(text, text),
  billing.card_inscription_finish(text, boolean, bytea, text, text, int), billing.card_inscription_remove(uuid),
  billing.card_for_charge(uuid), billing.webhook_record(text, text, boolean, jsonb), billing.webhook_processed(text, text),
  billing.caf_register(billing."DteIssuer", int, int, int, bytea, timestamptz), billing.dte_due(int), billing.dte_assign_folio(uuid),
  billing.caf_low_stock(numeric), billing.dte_mark(uuid, billing."DteStatus", text, text, text), billing.dte_for_emission(uuid),
  billing.f29_compute(billing."DteIssuer", date, numeric), platform.executive_kpis(date, int, numeric),
  audit_core.export_dataset(text, timestamptz, timestamptz), audit_core.log_package_export(text, timestamptz, timestamptz, text, boolean),
  billing.payment_claim(uuid), billing.dte_store_xml(uuid, bytea),
  billing.queue_b2b_invoice(billing."DteIssuer", text, text, int, text, int, date, date, text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  billing.checkout_plan(uuid, text, int, int, int, int, int[], jsonb, int, billing."PaymentGateway", uuid, text),
  billing.my_payments(uuid), billing.payment_begin(uuid, billing."PaymentGateway", text, text),
  billing.payment_lookup(billing."PaymentGateway", text, text),
  billing.payment_settle(uuid, boolean, int, text, text, jsonb, int[]), billing.payments_to_charge(int),
  billing.payment_refund(uuid, int, text), billing.card_inscription_start(text, text),
  billing.card_inscription_finish(text, boolean, bytea, text, text, int), billing.card_inscription_remove(uuid),
  billing.card_for_charge(uuid), billing.webhook_record(text, text, boolean, jsonb), billing.webhook_processed(text, text),
  billing.caf_register(billing."DteIssuer", int, int, int, bytea, timestamptz), billing.dte_due(int), billing.dte_assign_folio(uuid),
  billing.caf_low_stock(numeric), billing.dte_mark(uuid, billing."DteStatus", text, text, text), billing.dte_for_emission(uuid),
  billing.f29_compute(billing."DteIssuer", date, numeric), platform.executive_kpis(date, int, numeric),
  audit_core.export_dataset(text, timestamptz, timestamptz), audit_core.log_package_export(text, timestamptz, timestamptz, text, boolean),
  billing.payment_claim(uuid), billing.dte_store_xml(uuid, bytea),
  billing.queue_b2b_invoice(billing."DteIssuer", text, text, int, text, int, date, date, text)
TO koinonos_app;
