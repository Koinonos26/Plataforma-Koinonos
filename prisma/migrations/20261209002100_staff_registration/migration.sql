-- Alta del equipo en producción (página Administración → Equipo).
--
-- Hasta ahora las cuentas de profesionales y personal solo las creaba la carga
-- de datos de práctica. Estas funciones permiten a la administración darlas de
-- alta sin abrir la tabla de roles, que sigue reservada a SUPER_ADMIN:
--   - ADMIN y SUPER_ADMIN registran roles clínicos, dirección médica y finanzas.
--   - Solo SUPER_ADMIN registra ADMIN, SUPER_ADMIN y AUDITOR (separación de funciones).
--   - Los roles institucionales (colegio, empresa) tienen su propio flujo.
-- El equipo entra con Google o correo y queda obligado a configurar el segundo factor.

CREATE OR REPLACE FUNCTION platform.is_clinical_role(p_role platform."UserRole") RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$ SELECT p_role IN ('PSYCHOLOGIST','PSYCHIATRIST','PSYCHIATRIST_IJ','MEV_PHYSICIAN') $$;

CREATE OR REPLACE FUNCTION platform.register_staff(
  p_email citext, p_name text, p_role platform."UserRole",
  p_profession text DEFAULT NULL, p_rnpi text DEFAULT NULL, p_rnpi_verified boolean DEFAULT false,
  p_specialties text[] DEFAULT '{}', p_accepts_minors boolean DEFAULT false, p_can_prescribe boolean DEFAULT false
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform, clinical_core AS $$
DECLARE
  v_user uuid;
  v_rnpi text := nullif(btrim(p_rnpi), '');
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN') THEN RAISE EXCEPTION 'ADMIN_ONLY' USING ERRCODE = '42501'; END IF;
  IF p_role IN ('PATIENT','GUARDIAN','SCHOOL_COORD','ORG_CLIENT_ADMIN') THEN RAISE EXCEPTION 'STAFF_ROLE_INVALID' USING ERRCODE = '22023'; END IF;
  IF p_role IN ('ADMIN','SUPER_ADMIN','AUDITOR') AND NOT platform.ctx_is('SUPER_ADMIN') THEN
    RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_email IS NULL OR p_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RAISE EXCEPTION 'EMAIL_INVALID' USING ERRCODE = '22023'; END IF;
  IF length(btrim(coalesce(p_name, ''))) < 3 THEN RAISE EXCEPTION 'NAME_INVALID' USING ERRCODE = '22023'; END IF;
  IF platform.is_clinical_role(p_role) AND length(btrim(coalesce(p_profession, ''))) = 0 THEN
    RAISE EXCEPTION 'PROFESSION_REQUIRED' USING ERRCODE = '22023';
  END IF;
  IF p_rnpi_verified AND v_rnpi IS NULL THEN RAISE EXCEPTION 'RNPI_REQUIRED' USING ERRCODE = '22023'; END IF;

  SELECT id INTO v_user FROM platform.users WHERE email = p_email;
  IF v_user IS NULL THEN
    INSERT INTO platform.users (email, display_name, updated_at) VALUES (p_email, btrim(p_name), now()) RETURNING id INTO v_user;
  END IF;

  INSERT INTO platform.user_roles (user_id, role, granted_by)
  SELECT v_user, p_role, platform.ctx_user_id()
   WHERE NOT EXISTS (SELECT 1 FROM platform.user_roles WHERE user_id = v_user AND role = p_role AND organization_id IS NULL AND revoked_at IS NULL);

  IF platform.is_clinical_role(p_role) THEN
    INSERT INTO clinical_core.practitioners (user_id, profession, specialties, accepts_minors, can_prescribe, rnpi_number, rnpi_verified_at)
    VALUES (v_user, btrim(p_profession), coalesce(p_specialties, '{}'), p_accepts_minors, p_can_prescribe, v_rnpi,
            CASE WHEN p_rnpi_verified THEN now() END)
    ON CONFLICT (user_id) DO UPDATE SET
      profession = EXCLUDED.profession,
      specialties = EXCLUDED.specialties,
      accepts_minors = EXCLUDED.accepts_minors,
      can_prescribe = EXCLUDED.can_prescribe,
      rnpi_number = coalesce(EXCLUDED.rnpi_number, practitioners.rnpi_number),
      -- Cambiar el número anula la verificación anterior; marcar verificado la renueva.
      rnpi_verified_at = CASE
        WHEN p_rnpi_verified THEN now()
        WHEN EXCLUDED.rnpi_number IS NOT NULL AND EXCLUDED.rnpi_number IS DISTINCT FROM practitioners.rnpi_number THEN NULL
        ELSE practitioners.rnpi_verified_at END,
      is_active = true;
  END IF;
  RETURN v_user;
END $$;

CREATE OR REPLACE FUNCTION platform.set_staff_active(p_user uuid, p_active boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform, clinical_core AS $$
DECLARE
  v_roles platform."UserRole"[];
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN') THEN RAISE EXCEPTION 'ADMIN_ONLY' USING ERRCODE = '42501'; END IF;
  IF p_user = platform.ctx_user_id() THEN RAISE EXCEPTION 'SELF_CHANGE' USING ERRCODE = '42501'; END IF;
  SELECT array_agg(role) INTO v_roles FROM platform.user_roles WHERE user_id = p_user AND revoked_at IS NULL AND organization_id IS NULL
     AND role NOT IN ('PATIENT','GUARDIAN','SCHOOL_COORD','ORG_CLIENT_ADMIN');
  IF v_roles IS NULL THEN RETURN false; END IF;
  IF v_roles && ARRAY['ADMIN','SUPER_ADMIN','AUDITOR']::platform."UserRole"[] AND NOT platform.ctx_is('SUPER_ADMIN') THEN
    RAISE EXCEPTION 'SUPER_ADMIN_REQUIRED' USING ERRCODE = '42501';
  END IF;
  UPDATE platform.users SET is_active = p_active, updated_at = now() WHERE id = p_user;
  UPDATE clinical_core.practitioners SET is_active = p_active WHERE user_id = p_user;
  -- Al desactivar se cierran las sesiones abiertas.
  IF NOT p_active THEN
    UPDATE platform.refresh_tokens SET revoked_at = now() WHERE user_id = p_user AND revoked_at IS NULL;
  END IF;
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION platform.staff_directory()
RETURNS TABLE (
  user_id uuid, email text, display_name text, is_active boolean, last_login_at timestamptz, roles text[],
  profession text, rnpi_number text, rnpi_verified boolean, specialties text[], accepts_minors boolean, can_prescribe boolean, has_mfa boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, clinical_core AS $$
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN') THEN RAISE EXCEPTION 'ADMIN_ONLY' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT u.id, u.email::text, u.display_name, u.is_active, u.last_login_at,
         array_agg(DISTINCT r.role::text ORDER BY r.role::text),
         p.profession, p.rnpi_number, p.rnpi_verified_at IS NOT NULL, p.specialties, p.accepts_minors, p.can_prescribe,
         EXISTS (SELECT 1 FROM platform.mfa_factors f WHERE f.user_id = u.id)
    FROM platform.users u
    JOIN platform.user_roles r ON r.user_id = u.id AND r.revoked_at IS NULL AND r.organization_id IS NULL
         AND r.role NOT IN ('PATIENT','GUARDIAN','SCHOOL_COORD','ORG_CLIENT_ADMIN')
    LEFT JOIN clinical_core.practitioners p ON p.user_id = u.id
   GROUP BY u.id, p.id
   ORDER BY u.is_active DESC, u.display_name;
END $$;

REVOKE ALL ON FUNCTION platform.register_staff(citext, text, platform."UserRole", text, text, boolean, text[], boolean, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.set_staff_active(uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.staff_directory() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.register_staff(citext, text, platform."UserRole", text, text, boolean, text[], boolean, boolean) TO koinonos_app;
GRANT EXECUTE ON FUNCTION platform.set_staff_active(uuid, boolean) TO koinonos_app;
GRANT EXECUTE ON FUNCTION platform.staff_directory() TO koinonos_app;
