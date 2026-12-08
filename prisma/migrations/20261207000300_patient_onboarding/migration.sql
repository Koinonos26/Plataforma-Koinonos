-- =============================================================================
-- KOINONOS — Fase 2: alta de pacientes y textos de consentimiento informado
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Alta de ficha administrativa
-- -----------------------------------------------------------------------------
-- Adulto: el propio PATIENT crea su ficha (user_id = él mismo).
-- NNA: el GUARDIAN crea la ficha del menor y queda como representante legal en
-- la misma transacción (sin esto, RLS no le dejaría insertar la primera fila
-- de legal_representatives, porque aún no es "su" paciente).

CREATE OR REPLACE FUNCTION clinical_core.register_adult_patient(
  p_id uuid, p_rut_enc bytea, p_rut_hash text, p_full_name_enc bytea, p_birth_date date,
  p_insurance clinical_core."HealthInsurance", p_isapre_name text, p_region text, p_commune text,
  p_phone_verified boolean DEFAULT false
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE v_user uuid := platform.ctx_user_id();
BEGIN
  IF NOT platform.ctx_is('PATIENT') OR v_user IS NULL THEN
    RAISE EXCEPTION 'REGISTER_PATIENT_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF age(current_date, p_birth_date) < interval '18 years' THEN
    RAISE EXCEPTION 'REGISTER_PATIENT_MINOR: la ficha de un menor la crea su representante legal'
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM clinical_core.patients WHERE user_id = v_user) THEN
    RAISE EXCEPTION 'REGISTER_PATIENT_EXISTS' USING ERRCODE = 'unique_violation';
  END IF;
  INSERT INTO clinical_core.patients (id, user_id, rut_enc, rut_hash, full_name_enc, birth_date, insurance,
                                      isapre_name, region, commune, updated_at)
  VALUES (p_id, v_user, p_rut_enc, p_rut_hash, p_full_name_enc, p_birth_date, p_insurance,
          p_isapre_name, p_region, p_commune, now());
  RETURN p_id;
END $$;

CREATE OR REPLACE FUNCTION clinical_core.register_minor_patient(
  p_id uuid, p_rut_enc bytea, p_rut_hash text, p_full_name_enc bytea, p_birth_date date,
  p_insurance clinical_core."HealthInsurance", p_isapre_name text, p_region text, p_commune text,
  p_rep_rut_enc bytea, p_rep_rut_hash text, p_rep_name_enc bytea, p_relationship text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE v_user uuid := platform.ctx_user_id();
BEGIN
  IF NOT platform.ctx_is('GUARDIAN') OR v_user IS NULL THEN
    RAISE EXCEPTION 'REGISTER_MINOR_FORBIDDEN' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF age(current_date, p_birth_date) >= interval '18 years' THEN
    RAISE EXCEPTION 'REGISTER_MINOR_ADULT: la persona es mayor de edad y debe registrarse por sí misma'
      USING ERRCODE = 'check_violation';
  END IF;
  IF p_relationship NOT IN ('MADRE','PADRE','TUTOR_LEGAL','CUIDADOR_PERSONAL') THEN
    RAISE EXCEPTION 'REGISTER_MINOR_RELATIONSHIP: relación no válida' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO clinical_core.patients (id, user_id, rut_enc, rut_hash, full_name_enc, birth_date, insurance,
                                      isapre_name, region, commune, updated_at)
  VALUES (p_id, NULL, p_rut_enc, p_rut_hash, p_full_name_enc, p_birth_date, p_insurance,
          p_isapre_name, p_region, p_commune, now());
  INSERT INTO clinical_core.legal_representatives (patient_id, user_id, rut_enc, rut_hash, full_name_enc, relationship)
  VALUES (p_id, v_user, p_rep_rut_enc, p_rep_rut_hash, p_rep_name_enc, p_relationship);
  RETURN p_id;
END $$;

REVOKE EXECUTE ON FUNCTION
  clinical_core.register_adult_patient(uuid, bytea, text, bytea, date, clinical_core."HealthInsurance", text, text, text, boolean),
  clinical_core.register_minor_patient(uuid, bytea, text, bytea, date, clinical_core."HealthInsurance", text, text, text, bytea, text, bytea, text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  clinical_core.register_adult_patient(uuid, bytea, text, bytea, date, clinical_core."HealthInsurance", text, text, text, boolean),
  clinical_core.register_minor_patient(uuid, bytea, text, bytea, date, clinical_core."HealthInsurance", text, text, text, bytea, text, bytea, text)
TO koinonos_app;

-- -----------------------------------------------------------------------------
-- 2. Consentimiento: la firma queda ligada a la versión exacta del texto
-- -----------------------------------------------------------------------------
-- body_sha256 se calcula en la base: nadie puede publicar un texto con un hash
-- que no le corresponde.
CREATE OR REPLACE FUNCTION clinical_core.consent_template_hash() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.body_sha256 := encode(sha256(convert_to(NEW.body_markdown, 'UTF8')), 'hex');
  RETURN NEW;
END $$;
CREATE TRIGGER consent_template_hash BEFORE INSERT ON clinical_core.consent_templates
  FOR EACH ROW EXECUTE FUNCTION clinical_core.consent_template_hash();

-- El rol del firmante debe calzar con el tipo de texto y con la edad del paciente.
CREATE OR REPLACE FUNCTION clinical_core.enforce_consent_template_match() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core AS $$
DECLARE v_version text; v_minor boolean;
BEGIN
  SELECT version INTO v_version FROM clinical_core.consent_templates WHERE id = NEW.template_id;
  SELECT age(current_date, birth_date) < interval '18 years' INTO v_minor
  FROM clinical_core.patients WHERE id = NEW.patient_id;
  IF (NEW.signer_role = 'PATIENT' AND (v_minor OR v_version NOT LIKE 'adulto-%'))
     OR (NEW.signer_role = 'LEGAL_REPRESENTATIVE' AND (NOT v_minor OR v_version NOT LIKE 'nna-representante-%'))
     OR (NEW.signer_role = 'MINOR_ASSENT' AND (NOT v_minor OR v_version NOT LIKE 'nna-asentimiento-%')) THEN
    RAISE EXCEPTION 'CONSENT_TEMPLATE_MISMATCH: texto % no corresponde a firmante % (menor: %)',
      v_version, NEW.signer_role, v_minor USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER consent_template_match BEFORE INSERT ON clinical_core.consents
  FOR EACH ROW EXECUTE FUNCTION clinical_core.enforce_consent_template_match();

-- -----------------------------------------------------------------------------
-- 3. Textos versión 1.0
--    [REVISIÓN LEGAL PENDIENTE antes de producción: abogado(a) de salud y
--     Director Médico. Una nueva versión se publica con una migración nueva.]
-- -----------------------------------------------------------------------------
INSERT INTO clinical_core.consent_templates (version, for_minors, body_markdown, body_sha256) VALUES
('adulto-1.0', false, $md$# Consentimiento informado para atención de salud mental

**KOINONOS — Propósito Compartido** · Versión adulto-1.0

Antes de su primera sesión le pedimos leer este documento y firmarlo con el código que enviaremos a su celular. Puede hacer preguntas a su profesional antes de firmar y puede revocar este consentimiento cuando quiera.

## 1. En qué consiste la atención

Recibirá atención de psicología, psiquiatría o Medicina del Estilo de Vida (MEV), según el plan que elija, por videoconsulta o en forma presencial. Las sesiones grupales de MEV (SMA) reúnen a entre 6 y 8 pacientes con un médico; en ellas se comparte información sobre hábitos, nunca su ficha clínica.

Sus derechos y deberes como paciente están establecidos en la Ley N° 20.584. Tiene derecho a recibir información clara sobre su diagnóstico y tratamiento, a que se respete su privacidad y a rechazar o suspender la atención.

## 2. Ficha clínica compartida por el equipo tratante

Su ficha clínica es única y la comparte el equipo que le atiende (psicólogo, psiquiatra y médico MEV de su plan). Ninguna otra persona de KOINONOS puede leerla: ni el personal administrativo, ni finanzas, ni su empleador, colegio o iglesia. La ficha se conserva durante 15 años desde la última atención, como exige la normativa vigente, y no puede eliminarse en ese período.

## 3. Medición de resultados (ROM)

Antes de las sesiones 1, 5 y 9 le enviaremos cuestionarios breves (PHQ-9, GAD-7 y BAT-12) para seguir su evolución. Si sus respuestas muestran un deterioro importante o pensamientos de hacerse daño, su profesional y el Director Médico recibirán una alerta para contactarle.

## 4. Situaciones de riesgo y violencia

Si durante la atención aparece un riesgo vital para usted o para otras personas, el equipo podrá contactar a servicios de urgencia o a la persona de contacto que usted indique. En casos de violencia intrafamiliar se aplicará el protocolo VIF de KOINONOS, que prioriza la seguridad de las víctimas; en ese contexto no se ofrece terapia de pareja.

## 5. Límites de la confidencialidad

La confidencialidad tiene límites legales. Los profesionales de salud están obligados a denunciar los hechos que revistan caracteres de delito de los que tomen conocimiento en el ejercicio de su profesión (artículo 175 del Código Procesal Penal), en especial cuando afectan a niños, niñas o adolescentes.

## 6. Exclusión de peritajes judiciales

**La atención de KOINONOS es exclusivamente clínica. Sus profesionales no emiten peritajes, informes ni declaraciones para causas en Tribunales de Familia** (cuidado personal, relación directa y regular, alimentos, violencia intrafamiliar u otras). Si un tribunal lo requiere, deberá recurrir a un perito independiente.

## 7. Videoconsulta

Las sesiones en línea usan una conexión cifrada y no se graban, salvo que usted lo autorice por escrito para un fin específico. Le pedimos conectarse desde un lugar privado. Si la conexión falla, la sesión continuará por teléfono.

## 8. Inasistencias

Puede cancelar o reagendar hasta 24 horas antes. Una cancelación con menos de 24 horas de aviso, o no conectarse dentro de los primeros 15 minutos, se considera sesión realizada y se descuenta de su plan.

## 9. Protección de sus datos personales

Tratamos sus datos conforme a la Ley N° 21.719 sobre protección de datos personales. Sus datos de salud son datos sensibles: se guardan cifrados y solo se usan para su atención. Puede ejercer sus derechos de acceso, rectificación, supresión, oposición y portabilidad desde el Portal ARCOP de su cuenta. Los datos agregados que reciben colegios u organizaciones nunca le identifican.

## 10. Declaración

Declaro que leí este documento, que pude hacer preguntas y que acepto recibir atención de salud mental en KOINONOS en las condiciones descritas. Sé que puedo revocar este consentimiento en cualquier momento desde mi cuenta.
$md$, ''),
('nna-representante-1.0', true, $md$# Consentimiento informado del representante legal (niños, niñas y adolescentes)

**KOINONOS — Propósito Compartido** · Versión nna-representante-1.0

Usted firma como madre, padre, tutor(a) legal o persona que tiene el cuidado personal del niño, niña o adolescente (NNA) que recibirá atención. Además de su firma, pediremos el asentimiento del propio NNA, adecuado a su edad.

## 1. En qué consiste la atención

El NNA recibirá atención de psicología, psicometría o psiquiatría infanto-juvenil según el plan elegido. En psiquiatría infanto-juvenil, el psicodiagnóstico se realiza antes de la primera consulta psiquiátrica para que el especialista cuente con la evaluación completa. Los derechos del paciente están establecidos en la Ley N° 20.584.

## 2. Ficha clínica y confidencialidad del NNA

La ficha es única y la comparte solo el equipo tratante. Usted recibirá información sobre la evolución y las indicaciones. Para que la terapia funcione, el NNA necesita un espacio de confianza: el profesional no le relatará en detalle lo conversado en cada sesión, salvo cuando exista un riesgo para su vida o integridad. La ficha se conserva 15 años y no puede eliminarse en ese período.

## 3. Medición de resultados (ROM)

Se aplicarán cuestionarios breves en las sesiones 1, 5 y 9. Si muestran deterioro o riesgo, el equipo y el Director Médico recibirán una alerta.

## 4. Protección de NNA y límites de la confidencialidad

Si durante la atención aparecen antecedentes de maltrato, abuso o cualquier hecho que revista caracteres de delito contra el NNA, los profesionales de salud están obligados a denunciarlo (artículo 175 del Código Procesal Penal) y se activará el protocolo de protección de KOINONOS. Esto aplica aun cuando la persona involucrada sea un familiar o quien firma este documento.

## 5. Exclusión de peritajes judiciales

**La atención es exclusivamente clínica. KOINONOS no emite peritajes, informes ni declaraciones para causas en Tribunales de Familia** (cuidado personal, relación directa y regular, alimentos u otras), ni a solicitud de uno de los padres en contra del otro.

## 6. Videoconsulta e inasistencias

Las sesiones en línea no se graban. El NNA debe conectarse desde un lugar privado, con un adulto responsable disponible en el domicilio. Las cancelaciones con menos de 24 horas de aviso se descuentan del plan.

## 7. Datos personales

Los datos del NNA se tratan conforme a la Ley N° 21.719 y con el interés superior del niño como criterio. Usted puede ejercer los derechos de acceso, rectificación, supresión, oposición y portabilidad desde el Portal ARCOP.

## 8. Declaración

Declaro que tengo la representación legal o el cuidado personal del NNA, que leí este documento, que pude hacer preguntas y que autorizo su atención en las condiciones descritas.
$md$, ''),
('nna-asentimiento-1.0', true, $md$# Tu asentimiento para comenzar

**KOINONOS — Propósito Compartido** · Versión nna-asentimiento-1.0

Tu mamá, papá o la persona que te cuida ya autorizó que te atendamos. Igual queremos saber si tú estás de acuerdo.

- Vas a conversar con un psicólogo o psicóloga (y a veces con un médico) para entender cómo te sientes y buscar formas de estar mejor.
- Lo que conversemos es privado. Les contaremos a tus adultos cómo vas en general, pero no lo que dices en cada sesión.
- Hay una excepción: si alguien te está haciendo daño, o si tu vida corre peligro, tenemos que avisar para protegerte.
- Algunas veces te pediremos responder cuestionarios cortos para ver cómo vas.
- Puedes hacer todas las preguntas que quieras y puedes decir que no quieres seguir.

**Declaro que me explicaron cómo será la atención, que pude preguntar y que estoy de acuerdo en comenzar.**
$md$, '');

-- -----------------------------------------------------------------------------
-- 4. ROM: el paciente responde y la base decide la alerta temprana
-- -----------------------------------------------------------------------------
-- El paciente no puede insertar alertas (son contenido clínico). Esta función
-- valida que la medición sea suya y esté enviada, calcula el puntaje y crea
-- las alertas y el incidente de seguridad cuando corresponde.
CREATE OR REPLACE FUNCTION clinical_core.rom_submit(
  p_assessment uuid, p_items smallint[],
  p_worsening_delta int, p_evaluated_session int, p_item9_threshold int
) RETURNS TABLE(total int, alerts text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, platform AS $$
DECLARE
  r clinical_core.rom_assessments%ROWTYPE;
  v_n int; v_min int; v_max int; v_total int; v_item9 int; v_base int;
  v_alerts text[] := '{}';
BEGIN
  SELECT * INTO r FROM clinical_core.rom_assessments WHERE id = p_assessment FOR UPDATE;
  IF NOT FOUND OR NOT clinical_core.is_own_patient(r.patient_id) THEN
    RAISE EXCEPTION 'ROM_NOT_FOUND' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF r.status <> 'SENT' THEN
    RAISE EXCEPTION 'ROM_NOT_OPEN: la medición % no está disponible para responder', p_assessment;
  END IF;
  SELECT CASE r.instrument WHEN 'PHQ9' THEN 9 WHEN 'GAD7' THEN 7 WHEN 'BAT12' THEN 12 WHEN 'PHQ4' THEN 4 END,
         CASE r.instrument WHEN 'BAT12' THEN 1 ELSE 0 END,
         CASE r.instrument WHEN 'BAT12' THEN 5 ELSE 3 END
    INTO v_n, v_min, v_max;
  IF coalesce(array_length(p_items, 1), 0) <> v_n
     OR EXISTS (SELECT 1 FROM unnest(p_items) x WHERE x IS NULL OR x < v_min OR x > v_max) THEN
    RAISE EXCEPTION 'ROM_ITEMS_INVALID: % requiere % respuestas entre % y %', r.instrument, v_n, v_min, v_max;
  END IF;
  SELECT sum(x)::int INTO v_total FROM unnest(p_items) x;
  v_item9 := CASE WHEN r.instrument = 'PHQ9' THEN p_items[9] END;

  UPDATE clinical_core.rom_assessments
     SET item_scores = p_items, total_score = v_total, item9_score = v_item9, status = 'COMPLETED'
   WHERE id = r.id;

  IF r.instrument = 'PHQ9' AND v_item9 >= p_item9_threshold THEN
    INSERT INTO clinical_core.early_warning_alerts (patient_id, reason, instrument, baseline, current)
    VALUES (r.patient_id, 'PHQ9_ITEM9_POSITIVE', 'PHQ9', NULL, v_item9);
    INSERT INTO clinical_core.safety_incidents (kind, patient_id) VALUES ('ROM_ITEM9_POSITIVE', r.patient_id);
    v_alerts := array_append(v_alerts, 'PHQ9_ITEM9_POSITIVE');
  END IF;

  IF r.instrument IN ('PHQ9','GAD7') AND r.session_number = p_evaluated_session THEN
    SELECT b.total_score INTO v_base FROM clinical_core.rom_assessments b
     WHERE b.patient_id = r.patient_id AND b.instrument = r.instrument
       AND b.care_plan_id IS NOT DISTINCT FROM r.care_plan_id
       AND b.status = 'COMPLETED' AND b.session_number < r.session_number
     ORDER BY b.session_number ASC LIMIT 1;
    IF v_base IS NOT NULL AND v_total - v_base >= p_worsening_delta THEN
      INSERT INTO clinical_core.early_warning_alerts (patient_id, reason, instrument, baseline, current)
      VALUES (r.patient_id, 'WORSENING_DELTA', r.instrument, v_base, v_total);
      v_alerts := array_append(v_alerts, 'WORSENING_DELTA');
    END IF;
  END IF;

  total := v_total; alerts := v_alerts;
  RETURN NEXT;
END $$;

REVOKE EXECUTE ON FUNCTION clinical_core.rom_submit(uuid, smallint[], int, int, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.rom_submit(uuid, smallint[], int, int, int) TO koinonos_app;

-- La respuesta del paciente pasa solo por rom_submit(): un UPDATE directo
-- se saltaría las alertas tempranas.
DROP POLICY rom_own_answer ON clinical_core.rom_assessments;
