-- =============================================================================
-- Ficha clínica unificada, etapa 1: episodio de atención, formulación de caso,
-- plan clínico y objetivos terapéuticos.
--
-- Reglas que garantiza la base (no solo la aplicación):
--   * Un solo episodio ABIERTO por paciente.
--   * Formulación y plan son versionados: una versión firmada no se modifica
--     (DS 41, art. 8); se corrige firmando una versión nueva.
--   * Un solo borrador por episodio para formulación y para plan.
--   * Máximo 3 objetivos ACTIVOS por episodio; el texto de un objetivo no cambia
--     después de creado (solo su estado, y solo desde ACTIVO).
--   * Formulación, plan y objetivos pertenecen al mismo paciente que su
--     episodio (FK compuesta).
--   * Acceso: equipo tratante y director médico (can_read_clinical), sin DELETE.
-- =============================================================================

CREATE TYPE clinical_core."EpisodeStatus" AS ENUM ('OPEN', 'CLOSED');
CREATE TYPE clinical_core."ClinicalDocStatus" AS ENUM ('DRAFT', 'SIGNED');
CREATE TYPE clinical_core."GoalStatus" AS ENUM ('ACTIVE', 'ACHIEVED', 'PARTIAL', 'DROPPED');

CREATE TABLE clinical_core.care_episodes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id     uuid NOT NULL REFERENCES clinical_core.patients(id) ON DELETE RESTRICT,
  opened_by      uuid NOT NULL REFERENCES clinical_core.practitioners(id),
  status         clinical_core."EpisodeStatus" NOT NULL DEFAULT 'OPEN',
  -- Motivo de consulta con las palabras del paciente (cifrado, AAD por paciente).
  reason_enc     bytea NOT NULL,
  opened_at      timestamptz(6) NOT NULL DEFAULT now(),
  closed_at      timestamptz(6),
  close_reason   text,
  CONSTRAINT care_episodes_id_patient UNIQUE (id, patient_id),
  CONSTRAINT care_episodes_closed CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX care_episodes_one_open ON clinical_core.care_episodes (patient_id) WHERE status = 'OPEN';
CREATE INDEX care_episodes_patient_idx ON clinical_core.care_episodes (patient_id, opened_at DESC);

CREATE TABLE clinical_core.case_formulations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  episode_id      uuid NOT NULL,
  patient_id      uuid NOT NULL,
  version         smallint NOT NULL CHECK (version >= 1),
  author_id       uuid NOT NULL REFERENCES clinical_core.practitioners(id),
  status          clinical_core."ClinicalDocStatus" NOT NULL DEFAULT 'DRAFT',
  content_enc     bytea NOT NULL,
  content_sha256  char(64) NOT NULL,
  key_version     integer NOT NULL DEFAULT 1,
  created_at      timestamptz(6) NOT NULL DEFAULT now(),
  updated_at      timestamptz(6) NOT NULL DEFAULT now(),
  signed_at       timestamptz(6),
  CONSTRAINT case_formulations_episode_fk FOREIGN KEY (episode_id, patient_id)
    REFERENCES clinical_core.care_episodes (id, patient_id) ON DELETE RESTRICT,
  CONSTRAINT case_formulations_version UNIQUE (episode_id, version),
  CONSTRAINT case_formulations_signed CHECK ((status = 'SIGNED') = (signed_at IS NOT NULL))
);
CREATE UNIQUE INDEX case_formulations_one_draft ON clinical_core.case_formulations (episode_id) WHERE status = 'DRAFT';

CREATE TABLE clinical_core.treatment_plans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  episode_id      uuid NOT NULL,
  patient_id      uuid NOT NULL,
  version         smallint NOT NULL CHECK (version >= 1),
  author_id       uuid NOT NULL REFERENCES clinical_core.practitioners(id),
  status          clinical_core."ClinicalDocStatus" NOT NULL DEFAULT 'DRAFT',
  content_enc     bytea NOT NULL,
  content_sha256  char(64) NOT NULL,
  key_version     integer NOT NULL DEFAULT 1,
  created_at      timestamptz(6) NOT NULL DEFAULT now(),
  updated_at      timestamptz(6) NOT NULL DEFAULT now(),
  signed_at       timestamptz(6),
  CONSTRAINT treatment_plans_episode_fk FOREIGN KEY (episode_id, patient_id)
    REFERENCES clinical_core.care_episodes (id, patient_id) ON DELETE RESTRICT,
  CONSTRAINT treatment_plans_version UNIQUE (episode_id, version),
  CONSTRAINT treatment_plans_signed CHECK ((status = 'SIGNED') = (signed_at IS NOT NULL))
);
CREATE UNIQUE INDEX treatment_plans_one_draft ON clinical_core.treatment_plans (episode_id) WHERE status = 'DRAFT';

CREATE TABLE clinical_core.treatment_goals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  episode_id      uuid NOT NULL,
  patient_id      uuid NOT NULL,
  created_by      uuid NOT NULL REFERENCES clinical_core.practitioners(id),
  -- Objetivo con las palabras del paciente y criterio observable de logro (cifrados).
  title_enc       bytea NOT NULL,
  criterion_enc   bytea NOT NULL,
  status          clinical_core."GoalStatus" NOT NULL DEFAULT 'ACTIVE',
  created_at      timestamptz(6) NOT NULL DEFAULT now(),
  closed_at       timestamptz(6),
  CONSTRAINT treatment_goals_episode_fk FOREIGN KEY (episode_id, patient_id)
    REFERENCES clinical_core.care_episodes (id, patient_id) ON DELETE RESTRICT,
  CONSTRAINT treatment_goals_closed CHECK ((status = 'ACTIVE') = (closed_at IS NULL))
);
CREATE INDEX treatment_goals_episode_idx ON clinical_core.treatment_goals (episode_id, created_at);

-- Las evoluciones quedan ligadas al episodio abierto al momento de escribirlas.
ALTER TABLE clinical_core.clinical_notes ADD COLUMN episode_id uuid REFERENCES clinical_core.care_episodes(id);
CREATE INDEX clinical_notes_episode_idx ON clinical_core.clinical_notes (episode_id);

-- -----------------------------------------------------------------------------
-- Integridad
-- -----------------------------------------------------------------------------

/** Formulación y plan firmados no cambian; tampoco su paciente, episodio o versión. */
CREATE OR REPLACE FUNCTION clinical_core.enforce_versioned_doc() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'SIGNED' THEN
    RAISE EXCEPTION 'DS41: el documento % (%) está firmado; firme una versión nueva', OLD.id, TG_TABLE_NAME
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.patient_id <> OLD.patient_id OR NEW.episode_id <> OLD.episode_id
     OR NEW.version <> OLD.version OR NEW.author_id <> OLD.author_id THEN
    RAISE EXCEPTION 'El paciente, episodio, versión y autor de % no se modifican', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := now();
  IF NEW.status = 'SIGNED' AND NEW.signed_at IS NULL THEN NEW.signed_at := now(); END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER versioned_doc_guard BEFORE UPDATE ON clinical_core.case_formulations
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_versioned_doc();
CREATE TRIGGER versioned_doc_guard BEFORE UPDATE ON clinical_core.treatment_plans
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_versioned_doc();

/** Solo se escribe dentro de un episodio abierto. */
CREATE OR REPLACE FUNCTION clinical_core.require_open_episode() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM clinical_core.care_episodes WHERE id = NEW.episode_id AND status = 'OPEN') THEN
    RAISE EXCEPTION 'El episodio % está cerrado', NEW.episode_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER open_episode_guard BEFORE INSERT OR UPDATE ON clinical_core.case_formulations
  FOR EACH ROW EXECUTE FUNCTION clinical_core.require_open_episode();
CREATE TRIGGER open_episode_guard BEFORE INSERT OR UPDATE ON clinical_core.treatment_plans
  FOR EACH ROW EXECUTE FUNCTION clinical_core.require_open_episode();
CREATE TRIGGER open_episode_guard BEFORE INSERT OR UPDATE ON clinical_core.treatment_goals
  FOR EACH ROW EXECUTE FUNCTION clinical_core.require_open_episode();

/** Objetivos: texto inmutable, cambio de estado solo desde ACTIVO, máximo 3 activos. */
CREATE OR REPLACE FUNCTION clinical_core.enforce_goal_rules() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_active int;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.title_enc <> OLD.title_enc OR NEW.criterion_enc <> OLD.criterion_enc
       OR NEW.episode_id <> OLD.episode_id OR NEW.patient_id <> OLD.patient_id OR NEW.created_by <> OLD.created_by THEN
      RAISE EXCEPTION 'El texto del objetivo % no se modifica; cierre el objetivo y cree uno nuevo', OLD.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.status <> 'ACTIVE' AND NEW.status <> OLD.status THEN
      RAISE EXCEPTION 'El objetivo % ya está cerrado', OLD.id USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status <> 'ACTIVE' AND NEW.closed_at IS NULL THEN NEW.closed_at := now(); END IF;
  END IF;
  IF NEW.status = 'ACTIVE' AND (TG_OP = 'INSERT' OR OLD.status <> 'ACTIVE') THEN
    PERFORM pg_advisory_xact_lock(hashtext('treatment_goals:' || NEW.episode_id::text));
    SELECT count(*) INTO v_active FROM clinical_core.treatment_goals
     WHERE episode_id = NEW.episode_id AND status = 'ACTIVE' AND id <> NEW.id;
    IF v_active >= 3 THEN
      RAISE EXCEPTION 'GOAL_LIMIT: el episodio % ya tiene 3 objetivos activos', NEW.episode_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER goal_rules BEFORE INSERT OR UPDATE ON clinical_core.treatment_goals
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_goal_rules();

/** El motivo de consulta y el paciente de un episodio no cambian; un episodio cerrado no se reabre. */
CREATE OR REPLACE FUNCTION clinical_core.enforce_episode_rules() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.patient_id <> OLD.patient_id OR NEW.reason_enc <> OLD.reason_enc
     OR NEW.opened_at <> OLD.opened_at OR NEW.opened_by <> OLD.opened_by THEN
    RAISE EXCEPTION 'Los datos de apertura del episodio % no se modifican', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'CLOSED' THEN
    RAISE EXCEPTION 'El episodio % está cerrado', OLD.id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER episode_rules BEFORE UPDATE ON clinical_core.care_episodes
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_episode_rules();

-- -----------------------------------------------------------------------------
-- Acceso (RLS), permisos, bitácora y custodia de 15 años
-- -----------------------------------------------------------------------------

-- Las tablas nuevas no heredan el GRANT masivo de la migración 0100.
GRANT SELECT, INSERT, UPDATE ON clinical_core.care_episodes, clinical_core.case_formulations,
  clinical_core.treatment_plans, clinical_core.treatment_goals TO koinonos_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['care_episodes','case_formulations','treatment_plans','treatment_goals'] LOOP
    EXECUTE format('ALTER TABLE clinical_core.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY clinical_read ON clinical_core.%I
      FOR SELECT USING (clinical_core.can_read_clinical(patient_id))$p$, t);
    EXECUTE format($p$CREATE POLICY clinical_update ON clinical_core.%I
      FOR UPDATE USING (clinical_core.can_read_clinical(patient_id))
      WITH CHECK (clinical_core.can_read_clinical(patient_id))$p$, t);
    EXECUTE format('CREATE TRIGGER audit_change AFTER INSERT OR UPDATE OR DELETE ON clinical_core.%I
                    FOR EACH ROW EXECUTE FUNCTION audit_core.log_clinical_change()', t);
    EXECUTE format('CREATE TRIGGER retention_touch AFTER INSERT ON clinical_core.%I
                    FOR EACH ROW EXECUTE FUNCTION clinical_core.touch_retention()', t);
  END LOOP;
END $$;

-- Se escribe a nombre propio: el autor es el profesional del contexto.
CREATE POLICY clinical_write ON clinical_core.care_episodes FOR INSERT WITH CHECK (
  clinical_core.can_read_clinical(patient_id) AND opened_by = clinical_core.ctx_practitioner_id());
CREATE POLICY clinical_write ON clinical_core.case_formulations FOR INSERT WITH CHECK (
  clinical_core.can_read_clinical(patient_id) AND author_id = clinical_core.ctx_practitioner_id());
CREATE POLICY clinical_write ON clinical_core.treatment_plans FOR INSERT WITH CHECK (
  clinical_core.can_read_clinical(patient_id) AND author_id = clinical_core.ctx_practitioner_id());
CREATE POLICY clinical_write ON clinical_core.treatment_goals FOR INSERT WITH CHECK (
  clinical_core.can_read_clinical(patient_id) AND created_by = clinical_core.ctx_practitioner_id());

-- Solo el autor edita su borrador (la firma también es suya).
CREATE POLICY own_draft_only ON clinical_core.case_formulations AS RESTRICTIVE FOR UPDATE
  USING (author_id = clinical_core.ctx_practitioner_id());
CREATE POLICY own_draft_only ON clinical_core.treatment_plans AS RESTRICTIVE FOR UPDATE
  USING (author_id = clinical_core.ctx_practitioner_id());
