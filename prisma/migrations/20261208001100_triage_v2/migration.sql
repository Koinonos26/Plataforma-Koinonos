-- Tamizaje v2 (triage-2.0.0): ASQ positivo no agudo o autolesión informada
-- por el cuidador → revisión de seguridad antes de agendar.
ALTER TYPE "clinical_core"."TriageOutcome" ADD VALUE IF NOT EXISTS 'SAFETY_REVIEW' AFTER 'VITAL_BLOCK';
ALTER TYPE "clinical_core"."SafetyIncidentKind" ADD VALUE IF NOT EXISTS 'SUICIDE_RISK_NON_ACUTE' AFTER 'SUICIDE_RISK_ACTIVE_PLAN';

-- Una revisión de seguridad también bloquea el pago en línea. Se compara como
-- texto porque el valor nuevo del enum no puede usarse en esta transacción.
ALTER TABLE clinical_core.triage_sessions
  ADD CONSTRAINT triage_safety_review_blocks_checkout CHECK (outcome::text <> 'SAFETY_REVIEW' OR checkout_blocked);
