-- Videollamada de prueba (solo cuentas de demostración @demo.koinonos.cl).
-- 1. Las citas en línea de demostración sin sala reciben su identificador.
-- 2. clinical_core.demo_video_appointment() crea (o reutiliza) una cita en línea
--    que empieza ahora entre un paciente demo y un profesional demo, para probar
--    la sala sin esperar la hora agendada. Nunca toca pacientes ni profesionales
--    reales: ambos deben tener correo @demo.koinonos.cl.

UPDATE clinical_core.appointments a
   SET video_room_id = 'k-' || replace(a.id::text, '-', '')
 WHERE a.video_room_id IS NULL AND a.modality = 'ONLINE'
   AND EXISTS (SELECT 1 FROM clinical_core.practitioners p JOIN platform.users u ON u.id = p.user_id
                WHERE p.id = a.practitioner_id AND u.email::text LIKE '%@demo.koinonos.cl');

CREATE OR REPLACE FUNCTION clinical_core.demo_video_appointment(p_patient_email text, p_practitioner_email text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE
  v_caller   text;
  v_patient  uuid;
  v_pract    uuid;
  v_kind     clinical_core."ServiceKind";
  v_plan     uuid;
  v_id       uuid;
  v_start    timestamptz := date_trunc('minute', now());
BEGIN
  IF p_patient_email NOT LIKE '%@demo.koinonos.cl' OR p_practitioner_email NOT LIKE '%@demo.koinonos.cl' THEN
    RAISE EXCEPTION 'DEMO_ONLY: solo cuentas de demostración';
  END IF;
  SELECT u.email::text INTO v_caller FROM platform.users u WHERE u.id = platform.ctx_user_id();
  IF NOT (platform.ctx_is('ADMIN', 'SUPER_ADMIN') OR coalesce(v_caller, '') LIKE '%@demo.koinonos.cl') THEN
    RAISE EXCEPTION 'DEMO_FORBIDDEN: solo administración o cuentas de demostración';
  END IF;

  SELECT pa.id INTO v_patient FROM clinical_core.patients pa
    LEFT JOIN platform.users u ON u.id = pa.user_id
    LEFT JOIN clinical_core.legal_representatives lr ON lr.patient_id = pa.id
    LEFT JOIN platform.users g ON g.id = lr.user_id
   WHERE lower(u.email::text) = lower(p_patient_email) OR lower(g.email::text) = lower(p_patient_email)
   LIMIT 1;
  SELECT pr.id, CASE WHEN pr.profession::text = 'PSIQUIATRIA_IJ' THEN 'PSYCHIATRY_IJ' ELSE 'PSYCHOTHERAPY' END::clinical_core."ServiceKind"
    INTO v_pract, v_kind
    FROM clinical_core.practitioners pr JOIN platform.users u ON u.id = pr.user_id
   WHERE lower(u.email::text) = lower(p_practitioner_email);
  IF v_patient IS NULL OR v_pract IS NULL THEN RAISE EXCEPTION 'DEMO_NOT_FOUND: faltan las cuentas de demostración'; END IF;

  -- Reutiliza una cita abierta de la pareja que esté ocurriendo ahora.
  SELECT a.id INTO v_id FROM clinical_core.appointments a
   WHERE a.patient_id = v_patient AND a.practitioner_id = v_pract AND a.modality = 'ONLINE'
     AND a.status IN ('SCHEDULED', 'CONFIRMED', 'IN_PROGRESS') AND a.ends_at > now() AND a.starts_at <= now() + interval '10 minutes'
   ORDER BY a.starts_at LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  SELECT cp.id INTO v_plan FROM clinical_core.care_plans cp
   WHERE cp.patient_id = v_patient AND cp.status = 'ACTIVE' ORDER BY cp.started_at DESC NULLS LAST LIMIT 1;
  v_id := gen_random_uuid();
  BEGIN
    INSERT INTO clinical_core.appointments (id, patient_id, practitioner_id, care_plan_id, service_kind, modality,
                                            session_number, starts_at, ends_at, status, video_room_id)
    VALUES (v_id, v_patient, v_pract, v_plan, v_kind, 'ONLINE', 99, v_start, v_start + interval '45 minutes', 'SCHEDULED',
            'k-' || replace(v_id::text, '-', ''));
  EXCEPTION WHEN exclusion_violation THEN
    RAISE EXCEPTION 'DEMO_SLOT_BUSY: el paciente o el profesional ya tiene una hora en este momento';
  END;
  RETURN v_id;
END $$;

REVOKE ALL ON FUNCTION clinical_core.demo_video_appointment(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.demo_video_appointment(text, text) TO koinonos_app;
