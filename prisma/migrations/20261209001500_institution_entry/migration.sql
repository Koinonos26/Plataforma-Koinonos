-- Integración educación y laboral, paso 2: puerta de entrada por institución.
--
--   1. Enlace de convenio /c/<access_slug>: la página pública solo obtiene el
--      nombre y el tipo de una institución activa (public_org_by_slug).
--   2. El triaje guarda la institución de origen (origin_org_id). Un código
--      Fast-Track canjeado marca como origen el colegio que lo emitió.
--   3. La ficha muestra al equipo tratante por dónde llegó el paciente
--      (patient_origins): enlace de convenio, Fast-Track, bolsa o Retorno al
--      Trabajo. La institución no ve nada de esto: ninguna función le
--      devuelve triajes ni pacientes.

ALTER TABLE clinical_core.triage_sessions
  ADD COLUMN origin_org_id uuid REFERENCES platform.organizations(id);
-- Triajes anteriores que canjearon un código Fast-Track: su origen es el colegio emisor.
UPDATE clinical_core.triage_sessions t SET origin_org_id = s.organization_id
  FROM education.school_referrals r JOIN education.schools s ON s.id = r.school_id
 WHERE r.referral_code = t.school_referral_code AND t.origin_org_id IS NULL;
CREATE INDEX triage_origin_org_idx ON clinical_core.triage_sessions (origin_org_id) WHERE origin_org_id IS NOT NULL;

/** Datos públicos mínimos de una institución activa, para la página del enlace de convenio. */
CREATE OR REPLACE FUNCTION platform.public_org_by_slug(p_slug text)
RETURNS TABLE(id uuid, name text, kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT o.id, o.name, o.kind::text FROM platform.organizations o
  WHERE o.access_slug = lower(trim(p_slug)) AND o.is_active
$$;
REVOKE EXECUTE ON FUNCTION platform.public_org_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.public_org_by_slug(text) TO koinonos_app;

/**
 * Origen del triaje: una institución inactiva o inexistente se descarta; si
 * se canjeó un código Fast-Track (trigger triage_redeem_school_referral, que
 * corre antes por orden alfabético), el origen es el colegio emisor.
 */
CREATE OR REPLACE FUNCTION clinical_core.triage_set_origin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, education, platform AS $$
DECLARE v_school_org uuid;
BEGIN
  IF NEW.origin_org_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM platform.organizations o WHERE o.id = NEW.origin_org_id AND o.is_active) THEN
    NEW.origin_org_id := NULL;
  END IF;
  IF NEW.school_referral_code IS NOT NULL THEN
    SELECT s.organization_id INTO v_school_org
      FROM education.school_referrals r JOIN education.schools s ON s.id = r.school_id
     WHERE r.referral_code = NEW.school_referral_code;
    IF v_school_org IS NOT NULL THEN NEW.origin_org_id := v_school_org; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER triage_set_origin BEFORE INSERT ON clinical_core.triage_sessions
  FOR EACH ROW EXECUTE FUNCTION clinical_core.triage_set_origin();

/**
 * Por dónde llegó el paciente, para el equipo tratante. Solo quien puede leer
 * la ficha. La bolsa se informa por su número, sin la institución que la
 * financia (las bolsas son anónimas por diseño).
 */
CREATE OR REPLACE FUNCTION clinical_core.patient_origins(p_patient uuid)
RETURNS TABLE(source text, org_name text, org_kind text, detail text, since timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, education, platform AS $$
BEGIN
  IF NOT clinical_core.can_read_clinical(p_patient) THEN
    RAISE EXCEPTION 'ORIGIN_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT CASE WHEN t.school_referral_code IS NOT NULL THEN 'FAST_TRACK' ELSE 'CONVENIO' END,
         o.name, o.kind::text,
         coalesce(t.school_referral_code, t.entry_channel), t.completed_at
    FROM clinical_core.triage_sessions t
    LEFT JOIN platform.organizations o ON o.id = t.origin_org_id
   WHERE t.patient_id = p_patient AND (t.origin_org_id IS NOT NULL OR t.school_referral_code IS NOT NULL
          OR t.entry_channel IN ('CONVENIO_UNION','COLEGIO_ADVENTISTA','QR_WEBINAR','CONVENIO_INSTITUCION'))
  UNION ALL
  SELECT 'BOLSA', NULL, NULL, cp.funding_source::text || ':' || cp.funding_bag_public_no::text, cp.created_at
    FROM clinical_core.care_plans cp
   WHERE cp.patient_id = p_patient AND cp.funding_source IN ('PAE_BAG','INSTITUTIONAL_BAG') AND cp.funding_bag_public_no IS NOT NULL
  UNION ALL
  SELECT 'RETORNO_TRABAJO', o.name, o.kind::text,
         CASE WHEN c.employer_share_consent THEN 'CON_CONSENTIMIENTO' ELSE 'SIN_CONSENTIMIENTO' END || ':' || c.status,
         c.created_at
    FROM clinical_core.rtw_cases c
    LEFT JOIN platform.organizations o ON o.id = c.employer_org_id
   WHERE c.patient_id = p_patient
  ORDER BY 5 DESC;
END $$;
REVOKE EXECUTE ON FUNCTION clinical_core.patient_origins(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.patient_origins(uuid) TO koinonos_app;

/** Enlaces de convenio de las instituciones que la persona administra (todas para la administración). */
CREATE OR REPLACE FUNCTION platform.my_org_links()
RETURNS TABLE(id uuid, name text, kind text, access_slug text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT o.id, o.name, o.kind::text, o.access_slug FROM platform.organizations o
  WHERE o.is_active AND o.access_slug IS NOT NULL AND (
    platform.ctx_is('ADMIN','SUPER_ADMIN') OR EXISTS (
      SELECT 1 FROM platform.user_roles ur
      WHERE ur.user_id = platform.ctx_user_id() AND ur.organization_id = o.id AND ur.revoked_at IS NULL
        AND ur.role::text = platform.ctx_role() AND ur.role IN ('SCHOOL_COORD','ORG_CLIENT_ADMIN')))
  ORDER BY o.name
$$;
REVOKE EXECUTE ON FUNCTION platform.my_org_links() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.my_org_links() TO koinonos_app;
