-- Integración educación y laboral, paso 3: retorno de estado a la institución.
--
--   1. El paciente adulto, o el representante legal de un menor, puede
--      autorizar que el colegio o el empleador por el que llegó vea su
--      estado de atención. Se autoriza institución por institución y se
--      retira cuando quiera (institution_status_shares).
--   2. La institución ve solo el nombre y uno de tres estados: HORA_AGENDADA,
--      EN_ATENCION o ALTA. Nunca fechas de sesión, profesional, diagnóstico,
--      respuestas ni notas. Sin autorización vigente no ve nada, ni siquiera
--      cuántas personas llegaron por su convenio.
--   3. Toda autorización, retiro y consulta de la institución queda en la
--      bitácora de auditoría.

CREATE TABLE clinical_core.institution_status_shares (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id   uuid NOT NULL REFERENCES clinical_core.patients(id),
  org_id       uuid NOT NULL REFERENCES platform.organizations(id),
  granted_by   uuid NOT NULL REFERENCES platform.users(id),
  signer_role  text NOT NULL CHECK (signer_role IN ('PATIENT', 'GUARDIAN')),
  granted_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  revoked_by   uuid REFERENCES platform.users(id),
  CONSTRAINT status_share_revoked CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE UNIQUE INDEX status_share_one_active ON clinical_core.institution_status_shares (patient_id, org_id)
  WHERE revoked_at IS NULL;
CREATE INDEX status_share_org_idx ON clinical_core.institution_status_shares (org_id) WHERE revoked_at IS NULL;

-- Sin acceso directo: todo pasa por las funciones de abajo.
ALTER TABLE clinical_core.institution_status_shares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON clinical_core.institution_status_shares FROM PUBLIC;

/**
 * Instituciones por las que llegó el paciente: origen del triaje (enlace de
 * convenio o Fast-Track), convenio de la ficha y empleador de Retorno al
 * Trabajo. Solo instituciones activas.
 */
CREATE OR REPLACE FUNCTION clinical_core.patient_linked_orgs(p_patient uuid)
RETURNS TABLE(org_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
  SELECT DISTINCT o.id FROM platform.organizations o
  WHERE o.is_active AND o.id IN (
    SELECT t.origin_org_id FROM clinical_core.triage_sessions t WHERE t.patient_id = p_patient AND t.origin_org_id IS NOT NULL
    UNION SELECT p.convenio_org_id FROM clinical_core.patients p WHERE p.id = p_patient AND p.convenio_org_id IS NOT NULL
    UNION SELECT c.employer_org_id FROM clinical_core.rtw_cases c WHERE c.patient_id = p_patient AND c.employer_org_id IS NOT NULL)
$$;
REVOKE EXECUTE ON FUNCTION clinical_core.patient_linked_orgs(uuid) FROM PUBLIC;

/**
 * Estado que puede ver la institución. Orden de precedencia:
 *   ALTA          sin episodio abierto ni hora futura, y con un episodio
 *                 cerrado o el último plan terminado.
 *   EN_ATENCION   al menos una sesión realizada.
 *   HORA_AGENDADA una hora futura agendada o confirmada.
 * NULL si no corresponde a ninguno (por ejemplo, aún no agenda).
 */
CREATE OR REPLACE FUNCTION clinical_core.patient_share_status(p_patient uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
  WITH f AS (
    SELECT
      EXISTS (SELECT 1 FROM clinical_core.care_episodes e WHERE e.patient_id = p_patient AND e.status = 'OPEN') AS open_ep,
      EXISTS (SELECT 1 FROM clinical_core.care_episodes e WHERE e.patient_id = p_patient AND e.status = 'CLOSED') AS closed_ep,
      EXISTS (SELECT 1 FROM clinical_core.appointments a WHERE a.patient_id = p_patient
                AND a.status IN ('SCHEDULED', 'CONFIRMED') AND a.starts_at > now()) AS upcoming,
      EXISTS (SELECT 1 FROM clinical_core.appointments a WHERE a.patient_id = p_patient
                AND a.status IN ('COMPLETED', 'IN_PROGRESS')) AS attended,
      (SELECT cp.status::text FROM clinical_core.care_plans cp WHERE cp.patient_id = p_patient
                AND cp.status <> 'CANCELLED' ORDER BY cp.created_at DESC LIMIT 1) AS last_plan
  )
  SELECT CASE
    WHEN NOT open_ep AND NOT upcoming AND (closed_ep OR (attended AND last_plan = 'COMPLETED')) THEN 'ALTA'
    WHEN attended THEN 'EN_ATENCION'
    WHEN upcoming THEN 'HORA_AGENDADA'
  END FROM f
$$;
REVOKE EXECUTE ON FUNCTION clinical_core.patient_share_status(uuid) FROM PUBLIC;

/** Instituciones del paciente y si la autorización está vigente (paciente o su representante). */
CREATE OR REPLACE FUNCTION clinical_core.my_status_shares(p_patient uuid)
RETURNS TABLE(org_id uuid, org_name text, org_kind text, shared boolean, granted_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
BEGIN
  IF NOT clinical_core.is_own_patient(p_patient) THEN
    RAISE EXCEPTION 'STATUS_SHARE_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT o.id, o.name, o.kind::text, s.id IS NOT NULL, s.granted_at
    FROM clinical_core.patient_linked_orgs(p_patient) l
    JOIN platform.organizations o ON o.id = l.org_id
    LEFT JOIN clinical_core.institution_status_shares s
      ON s.patient_id = p_patient AND s.org_id = o.id AND s.revoked_at IS NULL
   ORDER BY o.name;
END $$;
REVOKE EXECUTE ON FUNCTION clinical_core.my_status_shares(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.my_status_shares(uuid) TO koinonos_app;

/** Autoriza o retira el retorno de estado a una institución. Idempotente. */
CREATE OR REPLACE FUNCTION clinical_core.set_status_share(p_patient uuid, p_org uuid, p_share boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
DECLARE v_changed int;
BEGIN
  IF NOT clinical_core.is_own_patient(p_patient) THEN
    RAISE EXCEPTION 'STATUS_SHARE_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_share THEN
    IF NOT EXISTS (SELECT 1 FROM clinical_core.patient_linked_orgs(p_patient) l WHERE l.org_id = p_org) THEN
      RAISE EXCEPTION 'STATUS_SHARE_ORG_NOT_LINKED' USING ERRCODE = '22023';
    END IF;
    INSERT INTO clinical_core.institution_status_shares (patient_id, org_id, granted_by, signer_role)
    VALUES (p_patient, p_org, platform.ctx_user_id(), platform.ctx_role())
    ON CONFLICT (patient_id, org_id) WHERE revoked_at IS NULL DO NOTHING;
  ELSE
    UPDATE clinical_core.institution_status_shares SET revoked_at = now(), revoked_by = platform.ctx_user_id()
     WHERE patient_id = p_patient AND org_id = p_org AND revoked_at IS NULL;
  END IF;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  IF v_changed > 0 THEN
    PERFORM audit_core.append('CLINICAL', CASE WHEN p_share THEN 'STATUS_SHARE_GRANTED' ELSE 'STATUS_SHARE_REVOKED' END,
      'institution_status_share', p_patient::text, NULL, NULL, jsonb_build_object('org_id', p_org));
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION clinical_core.set_status_share(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.set_status_share(uuid, uuid, boolean) TO koinonos_app;

/**
 * Lo que ve la institución: personas con autorización vigente y uno de los
 * tres estados. Solo ADMIN o quien tiene el rol de coordinación del colegio
 * o de administración de esa organización. El nombre viaja cifrado y lo
 * descifra la aplicación.
 */
CREATE OR REPLACE FUNCTION clinical_core.institution_status_view(p_org uuid)
RETURNS TABLE(share_id uuid, patient_id uuid, full_name_enc bytea, status text, granted_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform, audit_core AS $$
BEGIN
  IF NOT (platform.ctx_is('ADMIN', 'SUPER_ADMIN') OR EXISTS (
      SELECT 1 FROM platform.user_roles ur
       WHERE ur.user_id = platform.ctx_user_id() AND ur.organization_id = p_org AND ur.revoked_at IS NULL
         AND ur.role::text = platform.ctx_role() AND ur.role IN ('SCHOOL_COORD', 'ORG_CLIENT_ADMIN'))) THEN
    RAISE EXCEPTION 'STATUS_VIEW_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  PERFORM audit_core.append('CLINICAL', 'STATUS_SHARE_VIEWED', 'organization', p_org::text);
  RETURN QUERY
  SELECT s.id, p.id, p.full_name_enc, x.st, s.granted_at
    FROM clinical_core.institution_status_shares s
    JOIN clinical_core.patients p ON p.id = s.patient_id
    CROSS JOIN LATERAL (SELECT clinical_core.patient_share_status(p.id) AS st) x
   WHERE s.org_id = p_org AND s.revoked_at IS NULL AND x.st IS NOT NULL
   ORDER BY s.granted_at;
END $$;
REVOKE EXECUTE ON FUNCTION clinical_core.institution_status_view(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.institution_status_view(uuid) TO koinonos_app;

/** Para el equipo tratante: a qué instituciones se informa el estado de este paciente. */
CREATE OR REPLACE FUNCTION clinical_core.patient_status_shares(p_patient uuid)
RETURNS TABLE(org_name text, signer_role text, granted_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
BEGIN
  IF NOT clinical_core.can_read_clinical(p_patient) THEN
    RAISE EXCEPTION 'ORIGIN_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT o.name, s.signer_role, s.granted_at
    FROM clinical_core.institution_status_shares s JOIN platform.organizations o ON o.id = s.org_id
   WHERE s.patient_id = p_patient AND s.revoked_at IS NULL
   ORDER BY s.granted_at;
END $$;
REVOKE EXECUTE ON FUNCTION clinical_core.patient_status_shares(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.patient_status_shares(uuid) TO koinonos_app;
