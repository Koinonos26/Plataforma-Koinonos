-- Integración educación y laboral, paso 4: panel de institución dual.
--
-- Un sostenedor (por ejemplo, una fundación educacional) tiene colegios a su
-- cargo y, a la vez, trabajadores propios. Su administración ve en un solo
-- panel:
--   - Estudiantes: por colegio, solo cifras agregadas (tamizaje con k >= 5,
--     protocolos, CICO y derivaciones Fast-Track). Nunca estudiantes.
--   - Trabajadores: lo que ya ve como cliente (IDOK-42, bolsas, crisis y
--     retorno de estado autorizado).
-- La jerarquía es de un nivel: el colegio apunta a su sostenedor.

ALTER TABLE platform.organizations
  ADD COLUMN parent_org_id uuid REFERENCES platform.organizations(id),
  ADD CONSTRAINT org_parent_not_self CHECK (parent_org_id IS NULL OR parent_org_id <> id);
CREATE INDEX org_parent_idx ON platform.organizations (parent_org_id) WHERE parent_org_id IS NOT NULL;

/** Un sostenedor no puede a su vez depender de otro (un solo nivel). */
CREATE OR REPLACE FUNCTION platform.org_parent_one_level() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_org_id IS NOT NULL AND (
       EXISTS (SELECT 1 FROM platform.organizations p WHERE p.id = NEW.parent_org_id AND p.parent_org_id IS NOT NULL)
    OR EXISTS (SELECT 1 FROM platform.organizations c WHERE c.parent_org_id = NEW.id)) THEN
    RAISE EXCEPTION 'ORG_PARENT_ONE_LEVEL' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER org_parent_one_level BEFORE INSERT OR UPDATE OF parent_org_id ON platform.organizations
  FOR EACH ROW EXECUTE FUNCTION platform.org_parent_one_level();

/** ¿Administra el contexto actual este sostenedor? ADMIN siempre. */
CREATE OR REPLACE FUNCTION platform.ctx_is_network_admin(p_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT platform.ctx_is('ADMIN', 'SUPER_ADMIN') OR platform.ctx_is_org_admin(p_org)
$$;
REVOKE EXECUTE ON FUNCTION platform.ctx_is_network_admin(uuid) FROM PUBLIC;

/** Sostenedores visibles: los que tienen al menos un colegio activo a cargo. */
CREATE OR REPLACE FUNCTION platform.my_networks()
RETURNS TABLE(id uuid, name text, schools int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT o.id, o.name, count(c.id)::int FROM platform.organizations o
    JOIN platform.organizations c ON c.parent_org_id = o.id AND c.is_active AND c.kind = 'SCHOOL'
   WHERE o.is_active AND platform.ctx_is_network_admin(o.id)
   GROUP BY o.id, o.name ORDER BY o.name
$$;
REVOKE EXECUTE ON FUNCTION platform.my_networks() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.my_networks() TO koinonos_app;

/**
 * Cifras por colegio del sostenedor. El tamizaje es el último corte del
 * colegio, sumado sobre todos sus cursos, y se omite si respondieron menos
 * de 5 estudiantes. Sin cursos, estudiantes ni textos de protocolos.
 */
CREATE OR REPLACE FUNCTION education.network_schools(p_org uuid)
RETURNS TABLE(school_id uuid, name text, rbd text, student_count int, sep_funded boolean,
              screening_year int, screening_cut int, respondents int, complete_mental_health int,
              vulnerable int, symptomatic_but_content int, troubled int, internalizing_flags int,
              protocols_open int, protocols_overdue int, cico_active int,
              referrals_issued int, referrals_redeemed int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, education, platform AS $$
BEGIN
  IF NOT platform.ctx_is_network_admin(p_org) THEN
    RAISE EXCEPTION 'NETWORK_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT s.id, o.name, s.rbd, s.student_count, s.sep_funded,
         l.year, l.cut,
         CASE WHEN sc.n >= 5 THEN sc.n END, CASE WHEN sc.n >= 5 THEN sc.ok END, CASE WHEN sc.n >= 5 THEN sc.vul END,
         CASE WHEN sc.n >= 5 THEN sc.sym END, CASE WHEN sc.n >= 5 THEN sc.tro END, CASE WHEN sc.n >= 5 THEN sc.intl END,
         (SELECT count(*)::int FROM education.protocol_cases pc WHERE pc.school_id = s.id AND pc.status <> 'CLOSED'),
         (SELECT count(*)::int FROM education.protocol_cases pc WHERE pc.school_id = s.id AND pc.status = 'OVERDUE'),
         (SELECT count(*)::int FROM education.cico_students cs WHERE cs.school_id = s.id AND cs.status = 'ACTIVE'),
         (SELECT count(*)::int FROM education.school_referrals r WHERE r.school_id = s.id AND r.issued_at >= date_trunc('year', now())),
         (SELECT count(*)::int FROM education.school_referrals r WHERE r.school_id = s.id AND r.status = 'REDEEMED' AND r.issued_at >= date_trunc('year', now()))
    FROM platform.organizations o
    JOIN education.schools s ON s.organization_id = o.id
    LEFT JOIN LATERAL (SELECT a.year::int AS year, a.cut::int AS cut FROM education.screening_aggregates a
                        WHERE a.school_id = s.id ORDER BY a.year DESC, a.cut DESC LIMIT 1) l ON true
    LEFT JOIN LATERAL (SELECT sum(a.respondents)::int AS n, sum(a.complete_mental_health)::int AS ok, sum(a.vulnerable)::int AS vul,
                              sum(a.symptomatic_but_content)::int AS sym, sum(a.troubled)::int AS tro, sum(a.internalizing_flags)::int AS intl
                         FROM education.screening_aggregates a WHERE a.school_id = s.id AND a.year = l.year AND a.cut = l.cut) sc ON true
   WHERE o.parent_org_id = p_org AND o.is_active
   ORDER BY o.name;
END $$;
REVOKE EXECUTE ON FUNCTION education.network_schools(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION education.network_schools(uuid) TO koinonos_app;
