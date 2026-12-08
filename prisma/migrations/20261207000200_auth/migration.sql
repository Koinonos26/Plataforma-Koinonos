-- =============================================================================
-- KOINONOS — Fase 2: autenticación, sesiones, OTP, límite de intentos y triaje
-- =============================================================================
-- Todo lo que toca credenciales pasa por funciones SECURITY DEFINER con
-- search_path fijo. La aplicación (koinonos_app) no lee ni escribe
-- directamente refresh_tokens, otp_challenges ni rate_limits.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Límite de intentos (ventana fija, atómico)
-- -----------------------------------------------------------------------------
CREATE TABLE platform.rate_limits (
  bucket       text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  hits         integer NOT NULL
);
ALTER TABLE platform.rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform.rate_limits FROM koinonos_app;

/**
 * Registra un intento en el balde y dice si está permitido.
 * Un solo UPSERT: dos solicitudes simultáneas nunca leen el mismo conteo.
 */
CREATE OR REPLACE FUNCTION platform.rate_limit_hit(p_bucket text, p_window_seconds int, p_limit int)
RETURNS TABLE(allowed boolean, remaining int, reset_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
DECLARE v_start timestamptz; v_hits int;
BEGIN
  IF p_window_seconds <= 0 OR p_limit <= 0 THEN
    RAISE EXCEPTION 'rate_limit_hit: ventana y límite deben ser positivos';
  END IF;
  INSERT INTO platform.rate_limits AS r (bucket, window_start, hits)
  VALUES (p_bucket, now(), 1)
  ON CONFLICT (bucket) DO UPDATE SET
    window_start = CASE WHEN r.window_start + make_interval(secs => p_window_seconds) <= now()
                        THEN now() ELSE r.window_start END,
    hits         = CASE WHEN r.window_start + make_interval(secs => p_window_seconds) <= now()
                        THEN 1 ELSE r.hits + 1 END
  RETURNING r.window_start, r.hits INTO v_start, v_hits;
  allowed   := v_hits <= p_limit;
  remaining := greatest(p_limit - v_hits, 0);
  reset_at  := v_start + make_interval(secs => p_window_seconds);
  RETURN NEXT;
END $$;

/** Limpia baldes vencidos (tarea programada). */
CREATE OR REPLACE FUNCTION platform.rate_limit_purge(p_older_than_seconds int DEFAULT 86400)
RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  WITH d AS (DELETE FROM platform.rate_limits
             WHERE window_start < now() - make_interval(secs => p_older_than_seconds) RETURNING 1)
  SELECT count(*)::int FROM d
$$;

-- -----------------------------------------------------------------------------
-- 2. Registro e inicio de sesión
-- -----------------------------------------------------------------------------

/**
 * Autoregistro: solo crea cuentas PATIENT o GUARDIAN. Las cuentas clínicas,
 * administrativas e institucionales las crea SUPER_ADMIN (user_roles exige ese rol).
 */
CREATE OR REPLACE FUNCTION platform.register_user(
  p_id uuid, p_email citext, p_password_hash text, p_display_name text,
  p_phone text, p_rut_enc bytea, p_rut_hash text, p_role platform."UserRole"
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
BEGIN
  IF p_role NOT IN ('PATIENT','GUARDIAN') THEN
    RAISE EXCEPTION 'REGISTER_ROLE_FORBIDDEN: el autoregistro solo admite PATIENT o GUARDIAN'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO platform.users (id, email, password_hash, display_name, phone_e164, rut_enc, rut_hash, updated_at)
  VALUES (p_id, p_email, p_password_hash, p_display_name, p_phone, p_rut_enc, p_rut_hash, now());
  INSERT INTO platform.user_roles (user_id, role) VALUES (p_id, p_role);
  RETURN p_id;
END $$;

/**
 * Datos mínimos para verificar una contraseña. platform.users tiene RLS, y en el
 * login aún no hay contexto; esta función expone solo lo necesario.
 */
CREATE OR REPLACE FUNCTION platform.auth_lookup(p_email citext)
RETURNS TABLE(user_id uuid, password_hash text, is_active boolean, display_name text,
              roles text[], mfa_methods text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT u.id, u.password_hash, u.is_active, u.display_name,
         coalesce((SELECT array_agg(ur.role::text ORDER BY ur.role) FROM platform.user_roles ur
                   WHERE ur.user_id = u.id AND ur.revoked_at IS NULL), '{}'),
         coalesce((SELECT array_agg(DISTINCT m.method::text) FROM platform.mfa_factors m
                   WHERE m.user_id = u.id), '{}')
  FROM platform.users u WHERE u.email = p_email
$$;

/** Igual que auth_lookup, por id (renovación de sesión, ClaveÚnica). */
CREATE OR REPLACE FUNCTION platform.auth_lookup_id(p_user uuid)
RETURNS TABLE(user_id uuid, is_active boolean, display_name text, roles text[], mfa_methods text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT u.id, u.is_active, u.display_name,
         coalesce((SELECT array_agg(ur.role::text ORDER BY ur.role) FROM platform.user_roles ur
                   WHERE ur.user_id = u.id AND ur.revoked_at IS NULL), '{}'),
         coalesce((SELECT array_agg(DISTINCT m.method::text) FROM platform.mfa_factors m
                   WHERE m.user_id = u.id), '{}')
  FROM platform.users u WHERE u.id = p_user
$$;

/** Busca por sub de ClaveÚnica o por hash de RUT (primer ingreso). */
CREATE OR REPLACE FUNCTION platform.auth_lookup_claveunica(p_sub text, p_rut_hash text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT id FROM platform.users
  WHERE clave_unica_sub = p_sub OR rut_hash = p_rut_hash
  ORDER BY (clave_unica_sub = p_sub) DESC NULLS LAST
  LIMIT 1
$$;

/** Liga la cuenta a ClaveÚnica y marca la identidad como verificada. */
CREATE OR REPLACE FUNCTION platform.auth_link_claveunica(p_user uuid, p_sub text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  UPDATE platform.users SET clave_unica_sub = p_sub, identity_verified = true, updated_at = now()
  WHERE id = p_user AND (clave_unica_sub IS NULL OR clave_unica_sub = p_sub)
$$;

CREATE OR REPLACE FUNCTION platform.auth_mark_login(p_user uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  UPDATE platform.users SET last_login_at = now() WHERE id = p_user
$$;

-- -----------------------------------------------------------------------------
-- 3. Refresh tokens: rotación con detección de reutilización
-- -----------------------------------------------------------------------------
ALTER TABLE platform.refresh_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform.refresh_tokens FROM koinonos_app;
-- Métodos de autenticación de la sesión (pwd, otp, hwk, claveunica) y rol
-- activo: la renovación los conserva sin volver a pedir el segundo factor.
ALTER TABLE platform.refresh_tokens
  ADD COLUMN amr text[] NOT NULL DEFAULT '{pwd}',
  ADD COLUMN active_role text;

CREATE OR REPLACE FUNCTION platform.refresh_issue(
  p_user uuid, p_family uuid, p_token_hash text, p_ttl_seconds int, p_user_agent text,
  p_amr text[], p_active_role text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM platform.user_roles WHERE user_id = p_user
                 AND role::text = p_active_role AND revoked_at IS NULL) THEN
    RAISE EXCEPTION 'REFRESH_ROLE_INVALID: el rol % no está asignado', p_active_role;
  END IF;
  INSERT INTO platform.refresh_tokens (user_id, family_id, token_hash, expires_at, user_agent, amr, active_role)
  VALUES (p_user, p_family, p_token_hash, now() + make_interval(secs => p_ttl_seconds), left(p_user_agent, 300),
          p_amr, p_active_role)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

/**
 * Canjea un refresh token por uno nuevo de la misma familia.
 * status:
 *   OK              token válido; se emitió el reemplazo
 *   INVALID         no existe
 *   EXPIRED         vencido
 *   REUSE_DETECTED  ya había sido rotado o revocado: se revoca TODA la familia
 *                   (un tercero pudo haber copiado el token)
 */
CREATE OR REPLACE FUNCTION platform.refresh_rotate(
  p_old_hash text, p_new_hash text, p_ttl_seconds int, p_user_agent text
) RETURNS TABLE(status text, user_id uuid, family_id uuid, amr text[], active_role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
DECLARE r platform.refresh_tokens%ROWTYPE;
BEGIN
  SELECT * INTO r FROM platform.refresh_tokens t WHERE t.token_hash = p_old_hash FOR UPDATE;
  IF NOT FOUND THEN
    status := 'INVALID'; RETURN NEXT; RETURN;
  END IF;
  user_id := r.user_id; family_id := r.family_id; amr := r.amr; active_role := r.active_role;
  IF r.rotated_at IS NOT NULL OR r.revoked_at IS NOT NULL THEN
    UPDATE platform.refresh_tokens t SET revoked_at = coalesce(t.revoked_at, now())
    WHERE t.family_id = r.family_id;
    status := 'REUSE_DETECTED'; RETURN NEXT; RETURN;
  END IF;
  IF r.expires_at <= now() THEN
    UPDATE platform.refresh_tokens t SET revoked_at = now() WHERE t.id = r.id;
    status := 'EXPIRED'; RETURN NEXT; RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM platform.users u WHERE u.id = r.user_id AND u.is_active) THEN
    UPDATE platform.refresh_tokens t SET revoked_at = now() WHERE t.family_id = r.family_id;
    status := 'INVALID'; RETURN NEXT; RETURN;
  END IF;
  UPDATE platform.refresh_tokens t SET rotated_at = now() WHERE t.id = r.id;
  INSERT INTO platform.refresh_tokens (user_id, family_id, token_hash, expires_at, user_agent, amr, active_role)
  VALUES (r.user_id, r.family_id, p_new_hash, now() + make_interval(secs => p_ttl_seconds), left(p_user_agent, 300),
          r.amr, r.active_role);
  status := 'OK'; RETURN NEXT;
END $$;

/** Cierre de sesión: revoca la familia del token presentado. */
CREATE OR REPLACE FUNCTION platform.refresh_revoke_family(p_token_hash text)
RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  WITH f AS (SELECT family_id FROM platform.refresh_tokens WHERE token_hash = p_token_hash),
       u AS (UPDATE platform.refresh_tokens t SET revoked_at = coalesce(t.revoked_at, now())
             WHERE t.family_id IN (SELECT family_id FROM f) RETURNING 1)
  SELECT count(*)::int FROM u
$$;

/** ¿Sigue viva la sesión? (el JWT de acceso lleva el family_id como sid). */
CREATE OR REPLACE FUNCTION platform.session_is_active(p_family uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT EXISTS (SELECT 1 FROM platform.refresh_tokens
                 WHERE family_id = p_family AND revoked_at IS NULL AND expires_at > now())
$$;

/** Cierra todas las sesiones de un usuario (cambio de contraseña, desactivación). */
CREATE OR REPLACE FUNCTION platform.refresh_revoke_user(p_user uuid)
RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  WITH u AS (UPDATE platform.refresh_tokens SET revoked_at = now()
             WHERE user_id = p_user AND revoked_at IS NULL RETURNING 1)
  SELECT count(*)::int FROM u
$$;

-- -----------------------------------------------------------------------------
-- 4. Códigos OTP de un solo uso (consentimiento, verificación de teléfono)
-- -----------------------------------------------------------------------------
ALTER TABLE platform.otp_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON platform.otp_challenges FROM koinonos_app;
ALTER TABLE platform.otp_challenges
  ADD CONSTRAINT otp_attempts_nonneg CHECK (attempts >= 0),
  ADD CONSTRAINT otp_channel_valid CHECK (channel IN ('WHATSAPP','SMS','EMAIL','CONSOLE'));

/** Crea un desafío e invalida los anteriores pendientes del mismo sujeto y propósito. */
CREATE OR REPLACE FUNCTION platform.otp_create(
  p_purpose text, p_subject uuid, p_code_hash text, p_channel text, p_ttl_seconds int
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
DECLARE v_id uuid;
BEGIN
  UPDATE platform.otp_challenges SET consumed_at = now()
  WHERE subject_ref = p_subject AND purpose = p_purpose AND consumed_at IS NULL;
  INSERT INTO platform.otp_challenges (purpose, subject_ref, code_hash, channel, expires_at)
  VALUES (p_purpose, p_subject, p_code_hash, p_channel, now() + make_interval(secs => p_ttl_seconds))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

/**
 * Verifica un código. Cada intento fallido suma; al llegar al máximo el
 * desafío queda bloqueado aunque luego llegue el código correcto.
 * status: OK | INVALID | EXPIRED | LOCKED | CONSUMED | NOT_FOUND
 */
CREATE OR REPLACE FUNCTION platform.otp_verify(
  p_challenge uuid, p_purpose text, p_subject uuid, p_code_hash text, p_max_attempts int
) RETURNS TABLE(status text, attempts_left int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
DECLARE r platform.otp_challenges%ROWTYPE;
BEGIN
  SELECT * INTO r FROM platform.otp_challenges o
  WHERE o.id = p_challenge AND o.purpose = p_purpose AND o.subject_ref = p_subject FOR UPDATE;
  IF NOT FOUND THEN status := 'NOT_FOUND'; attempts_left := 0; RETURN NEXT; RETURN; END IF;
  IF r.consumed_at IS NOT NULL THEN status := 'CONSUMED'; attempts_left := 0; RETURN NEXT; RETURN; END IF;
  IF r.expires_at <= now() THEN status := 'EXPIRED'; attempts_left := 0; RETURN NEXT; RETURN; END IF;
  IF r.attempts >= p_max_attempts THEN status := 'LOCKED'; attempts_left := 0; RETURN NEXT; RETURN; END IF;
  IF r.code_hash = p_code_hash THEN
    UPDATE platform.otp_challenges SET consumed_at = now() WHERE id = r.id;
    status := 'OK'; attempts_left := p_max_attempts - r.attempts; RETURN NEXT; RETURN;
  END IF;
  UPDATE platform.otp_challenges SET attempts = attempts + 1 WHERE id = r.id;
  attempts_left := p_max_attempts - r.attempts - 1;
  status := CASE WHEN attempts_left <= 0 THEN 'LOCKED' ELSE 'INVALID' END;
  RETURN NEXT;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Triaje anónimo: el visitante aún no tiene cuenta
-- -----------------------------------------------------------------------------
-- anonymous_token guarda el SHA-256 de un token aleatorio que vive en una
-- cookie HttpOnly del visitante. Con él puede registrar el clic en la línea de
-- emergencia y, una vez registrado, reclamar su triaje.

/** Registra a qué línea de emergencia llamó el visitante (bloqueo vital). */
CREATE OR REPLACE FUNCTION clinical_core.triage_record_emergency_click(
  p_triage uuid, p_token_hash text, p_line text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM clinical_core.triage_sessions
                 WHERE id = p_triage AND anonymous_token = p_token_hash) THEN
    RETURN false;
  END IF;
  UPDATE clinical_core.safety_incidents
     SET emergency_line_clicked = left(p_line, 40)
   WHERE triage_session_id = p_triage AND emergency_line_clicked IS NULL;
  RETURN true;
END $$;

/** Lectura del resultado por el propio visitante (sin cuenta). */
CREATE OR REPLACE FUNCTION clinical_core.triage_result_for_token(p_triage uuid, p_token_hash text)
RETURNS TABLE(outcome text, light text, recommended_plans text[], blocked_plans text[],
              checkout_blocked boolean, consultant_type text, completed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
  SELECT t.outcome::text, t.light::text, t.recommended_plans, t.blocked_plans,
         t.checkout_blocked, t.consultant_type::text, t.completed_at
  FROM clinical_core.triage_sessions t
  WHERE t.id = p_triage AND t.anonymous_token = p_token_hash
$$;

/**
 * Asocia el triaje anónimo a la ficha del paciente que acaba de registrarse.
 * Solo el propio paciente (o su representante) puede reclamarlo, y una sola vez.
 */
CREATE OR REPLACE FUNCTION clinical_core.triage_claim(p_triage uuid, p_token_hash text, p_patient uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
BEGIN
  IF NOT clinical_core.is_own_patient(p_patient) THEN
    RAISE EXCEPTION 'TRIAGE_CLAIM_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE clinical_core.triage_sessions
     SET patient_id = p_patient, anonymous_token = NULL
   WHERE id = p_triage AND anonymous_token = p_token_hash AND patient_id IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE clinical_core.safety_incidents SET patient_id = p_patient
   WHERE triage_session_id = p_triage AND patient_id IS NULL;
  RETURN true;
END $$;

-- Un triaje con bloqueo vital debe tener su incidente; la función lo garantiza
-- al cerrar la transacción (constraint trigger diferido).
CREATE OR REPLACE FUNCTION clinical_core.enforce_vital_incident() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
BEGIN
  IF NEW.outcome = 'VITAL_BLOCK' AND NOT EXISTS (
       SELECT 1 FROM clinical_core.safety_incidents s
       WHERE s.triage_session_id = NEW.id
         AND s.kind IN ('SUICIDE_RISK_ACTIVE_PLAN','ACUTE_PSYCHOSIS','SEVERE_WITHDRAWAL')) THEN
    RAISE EXCEPTION 'VITAL_INCIDENT_REQUIRED: el triaje % con bloqueo vital no tiene incidente de seguridad', NEW.id;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER triage_vital_incident
  AFTER INSERT ON clinical_core.triage_sessions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_vital_incident();

-- Los incidentes de triajes anónimos (patient_id NULL) los ve el director
-- médico: can_read_clinical(NULL) es verdadero solo para MEDICAL_DIRECTOR y SYSTEM.

-- -----------------------------------------------------------------------------
-- 6. Portal Paciente: ARCOP y ROM
-- -----------------------------------------------------------------------------

/** Plazo legal de respuesta ARCOP (días corridos), parametrizable. */
ALTER TABLE clinical_core.arcop_requests
  ADD CONSTRAINT arcop_due_after_created CHECK (due_at > created_at);

/**
 * La cancelación (supresión) de datos clínicos no procede mientras rija la
 * custodia de 15 años: la solicitud queda registrada y se responde con
 * REJECTED_LEGAL_RETENTION, salvo para datos no clínicos.
 */
CREATE OR REPLACE FUNCTION clinical_core.arcop_cancellation_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
DECLARE v_until date;
BEGIN
  IF NEW.kind = 'CANCELLATION' AND NEW.status = 'FULFILLED' THEN
    SELECT retention_until INTO v_until FROM clinical_core.patients WHERE id = NEW.patient_id;
    IF v_until IS NOT NULL AND v_until > current_date THEN
      RAISE EXCEPTION 'ARCOP_RETENTION: la ficha está bajo custodia legal hasta %', v_until
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER arcop_cancellation_guard BEFORE INSERT OR UPDATE ON clinical_core.arcop_requests
  FOR EACH ROW EXECUTE FUNCTION clinical_core.arcop_cancellation_guard();

/** El paciente responde su ROM: queda COMPLETED y no se puede volver a editar. */
CREATE OR REPLACE FUNCTION clinical_core.enforce_rom_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'COMPLETED' THEN
    RAISE EXCEPTION 'ROM_COMPLETED: la medición % ya fue respondida', OLD.id;
  END IF;
  IF NEW.status = 'COMPLETED' THEN
    NEW.completed_at := coalesce(NEW.completed_at, now());
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER rom_once BEFORE UPDATE ON clinical_core.rom_assessments
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_rom_once();

-- -----------------------------------------------------------------------------
-- 7. Permisos de ejecución
-- -----------------------------------------------------------------------------
-- Las funciones nuevas se crean con EXECUTE para PUBLIC; se quita y se
-- concede solo a quien corresponde.
REVOKE EXECUTE ON FUNCTION
  platform.rate_limit_hit(text, int, int), platform.rate_limit_purge(int),
  platform.register_user(uuid, citext, text, text, text, bytea, text, platform."UserRole"),
  platform.auth_lookup(citext), platform.auth_lookup_id(uuid),
  platform.auth_lookup_claveunica(text, text), platform.auth_link_claveunica(uuid, text),
  platform.auth_mark_login(uuid),
  platform.refresh_issue(uuid, uuid, text, int, text, text[], text),
  platform.refresh_rotate(text, text, int, text),
  platform.refresh_revoke_family(text), platform.refresh_revoke_user(uuid),
  platform.session_is_active(uuid),
  platform.otp_create(text, uuid, text, text, int),
  platform.otp_verify(uuid, text, uuid, text, int),
  clinical_core.triage_record_emergency_click(uuid, text, text),
  clinical_core.triage_result_for_token(uuid, text),
  clinical_core.triage_claim(uuid, text, uuid)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  platform.rate_limit_hit(text, int, int),
  platform.register_user(uuid, citext, text, text, text, bytea, text, platform."UserRole"),
  platform.auth_lookup(citext), platform.auth_lookup_id(uuid),
  platform.auth_lookup_claveunica(text, text), platform.auth_link_claveunica(uuid, text),
  platform.auth_mark_login(uuid),
  platform.refresh_issue(uuid, uuid, text, int, text, text[], text),
  platform.refresh_rotate(text, text, int, text),
  platform.refresh_revoke_family(text), platform.refresh_revoke_user(uuid),
  platform.session_is_active(uuid),
  platform.otp_create(text, uuid, text, text, int),
  platform.otp_verify(uuid, text, uuid, text, int)
TO koinonos_app;
GRANT EXECUTE ON FUNCTION platform.rate_limit_purge(int) TO koinonos_jobs;
GRANT EXECUTE ON FUNCTION
  clinical_core.triage_record_emergency_click(uuid, text, text),
  clinical_core.triage_result_for_token(uuid, text),
  clinical_core.triage_claim(uuid, text, uuid)
TO koinonos_app;
