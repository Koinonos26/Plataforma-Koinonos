-- =============================================================================
-- Fase 4 · Desarrollo organizacional IDOK-42 y bolsas anónimas (PAE pastoral
-- e institucional UnACh/CALA)
--
-- IDOK-42
--   * Catálogo de 42 ítems (BAT-12, AWS-12, HoL-8, Rumor/Ley Karin-5,
--     Pastoral-5). Los textos son editables por la administración solo
--     mientras no tengan respuestas.
--   * Encuesta por QR sin login: el rol koinonos_survey solo puede llamar a
--     survey_form() y submit_idok(). Se guarda la fecha, nunca la hora, la IP,
--     el usuario ni el correo.
--   * Reporte con k-anonimato por grupo Y por bloque (un bloque respondido por
--     menos de k personas del grupo no se informa). El cliente lo ve solo
--     después del cierre, para evitar inferencias por diferencia.
--
-- Bolsas anónimas
--   * La bolsa tiene composición por prestación. Los códigos son
--     independientes (pastor / esposa de pastor / colaborador) y se guardan
--     solo como hash. El canje crea un plan PAE_BAG o INSTITUTIONAL_BAG.
--   * Cada crédito consumido se registra en org_anonymous sin paciente ni
--     profesional. Tesorería ve solo la glosa "Bolsa Institucional Anónima N° X".
-- =============================================================================

-- ------------------------------------------------------------- utilidades

/** ¿La persona en sesión administra la organización cliente indicada? */
CREATE OR REPLACE FUNCTION org_anonymous.ctx_is_client_admin(p_client uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform AS $$
  SELECT platform.ctx_is('ORG_CLIENT_ADMIN') AND EXISTS (
    SELECT 1 FROM platform.user_roles ur
    WHERE ur.user_id = platform.ctx_user_id() AND ur.role = 'ORG_CLIENT_ADMIN'
      AND ur.organization_id = p_client AND ur.revoked_at IS NULL)
$$;
REVOKE EXECUTE ON FUNCTION org_anonymous.ctx_is_client_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.ctx_is_client_admin(uuid) TO koinonos_app;

/** Código aleatorio legible (sin 0/O/1/I), desde el generador criptográfico del servidor. */
CREATE OR REPLACE FUNCTION org_anonymous.random_code(p_prefix text, p_groups int) RETURNS text
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  idx constant int[] := ARRAY[0,1,2,3,4,5,7,9,10,11,12,13,14,15];
  v text := p_prefix; b bytea; n int := 0;
BEGIN
  b := decode(replace(gen_random_uuid()::text, '-', ''), 'hex') || decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  FOR g IN 1..p_groups LOOP
    v := v || '-';
    FOR i IN 1..4 LOOP
      -- bytes 0..15 del primer UUID y 16..31 del segundo, salvo versión y variante
      v := v || substr(alphabet, (get_byte(b, CASE WHEN n < 14 THEN idx[n + 1] ELSE 16 + idx[n - 13] END) % 32) + 1, 1);
      n := n + 1;
    END LOOP;
  END LOOP;
  RETURN v;
END $$;

-- =============================================================== IDOK-42

ALTER TABLE org_anonymous.idok_items
  ADD COLUMN text_status text NOT NULL DEFAULT 'TRABAJO' CHECK (text_status IN ('TRABAJO','OFICIAL')),
  ADD CONSTRAINT idok_item_scale CHECK (scale_min < scale_max),
  ADD CONSTRAINT idok_item_text CHECK (length(text) BETWEEN 5 AND 300);

ALTER TABLE org_anonymous.idok_campaigns
  ADD CONSTRAINT idok_dates CHECK (closes_on >= opens_on),
  ADD CONSTRAINT idok_title CHECK (length(title) BETWEEN 3 AND 160),
  ADD CONSTRAINT idok_token CHECK (qr_token ~ '^Q-[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$');
ALTER TABLE org_anonymous.idok_units
  ADD CONSTRAINT idok_unit_label CHECK (length(label) BETWEEN 2 AND 80),
  ADD CONSTRAINT idok_unit_merge_self CHECK (merge_into_unit_id IS NULL OR merge_into_unit_id <> id);

-- Catálogo de ítems. Los textos son una versión de trabajo de Koinonos: antes
-- del uso formal deben reemplazarse por los textos validados o licenciados
-- (BAT: Schaufeli et al., 2020; AWS: Leiter y Maslach; HoL: Franke et al., 2014).
INSERT INTO org_anonymous.idok_items (code, block, position, text, scale_min, scale_max, reversed, collaborators_only) VALUES
  ('BAT01','BAT12', 1,'En el trabajo me siento mentalmente agotado(a)',1,5,false,false),
  ('BAT02','BAT12', 2,'Después de un día de trabajo me cuesta recuperar mi energía',1,5,false,false),
  ('BAT03','BAT12', 3,'En el trabajo me siento físicamente agotado(a)',1,5,false,false),
  ('BAT04','BAT12', 4,'Me cuesta encontrar entusiasmo por mi trabajo',1,5,false,false),
  ('BAT05','BAT12', 5,'Siento un fuerte rechazo hacia mi trabajo',1,5,false,false),
  ('BAT06','BAT12', 6,'Soy cínico(a) sobre lo que mi trabajo significa para otros',1,5,false,false),
  ('BAT07','BAT12', 7,'En el trabajo me cuesta mantenerme concentrado(a)',1,5,false,false),
  ('BAT08','BAT12', 8,'Cuando trabajo me cuesta pensar con claridad',1,5,false,false),
  ('BAT09','BAT12', 9,'Cometo errores en el trabajo porque tengo la mente en otras cosas',1,5,false,false),
  ('BAT10','BAT12',10,'En el trabajo me siento incapaz de controlar mis emociones',1,5,false,false),
  ('BAT11','BAT12',11,'No me reconozco en la forma en que reacciono emocionalmente en el trabajo',1,5,false,false),
  ('BAT12','BAT12',12,'En el trabajo puedo reaccionar de manera exagerada sin quererlo',1,5,false,false),
  ('AWS01','AWS12', 1,'Tengo tanto trabajo que no alcanzo a hacerlo bien',1,5,true,false),
  ('AWS02','AWS12', 2,'Tengo tiempo suficiente para hacer lo que es importante en mi trabajo',1,5,false,false),
  ('AWS03','AWS12', 3,'Puedo influir en las decisiones que afectan mi trabajo',1,5,false,false),
  ('AWS04','AWS12', 4,'Tengo autonomía para organizar cómo hago mi trabajo',1,5,false,false),
  ('AWS05','AWS12', 5,'Mi trabajo recibe el reconocimiento que merece',1,5,false,false),
  ('AWS06','AWS12', 6,'Mis esfuerzos se valoran en mi lugar de trabajo',1,5,false,false),
  ('AWS07','AWS12', 7,'Puedo contar con el apoyo de mis compañeros cuando lo necesito',1,5,false,false),
  ('AWS08','AWS12', 8,'En mi equipo hay confianza y buena comunicación',1,5,false,false),
  ('AWS09','AWS12', 9,'Las decisiones de mi organización se toman de manera justa',1,5,false,false),
  ('AWS10','AWS12',10,'En mi organización se favorece a algunas personas por sobre otras',1,5,true,false),
  ('AWS11','AWS12',11,'Los valores de mi organización coinciden con mis valores',1,5,false,false),
  ('AWS12','AWS12',12,'Mi trabajo tiene sentido para mí',1,5,false,false),
  ('HOL01','HOL8', 1,'Mi jefatura se preocupa por mi salud y bienestar',1,5,false,true),
  ('HOL02','HOL8', 2,'Mi jefatura se da cuenta cuando estoy sobrecargado(a)',1,5,false,true),
  ('HOL03','HOL8', 3,'Mi jefatura nota a tiempo si alguien del equipo no está bien',1,5,false,true),
  ('HOL04','HOL8', 4,'Mi jefatura ajusta las exigencias cuando el equipo está sobrepasado',1,5,false,true),
  ('HOL05','HOL8', 5,'Mi jefatura me anima a cuidar mi descanso y mis pausas',1,5,false,true),
  ('HOL06','HOL8', 6,'Mi jefatura conversa conmigo sobre cómo organizar mejor mi trabajo',1,5,false,true),
  ('HOL07','HOL8', 7,'Mi jefatura da el ejemplo cuidando su propia salud',1,5,false,true),
  ('HOL08','HOL8', 8,'Puedo hablar con mi jefatura sobre mi carga de trabajo sin temor',1,5,false,true),
  ('RUK01','RUMOR_KARIN',1,'En mi lugar de trabajo circulan rumores o comentarios que dañan a personas',1,5,false,false),
  ('RUK02','RUMOR_KARIN',2,'He presenciado tratos humillantes, burlas o descalificaciones en el trabajo',1,5,false,false),
  ('RUK03','RUMOR_KARIN',3,'He recibido malos tratos, hostigamiento o exclusión en el trabajo',1,5,false,false),
  ('RUK04','RUMOR_KARIN',4,'He presenciado o vivido situaciones de connotación sexual no deseadas en el trabajo',1,5,false,false),
  ('RUK05','RUMOR_KARIN',5,'Cuando se plantea un problema de convivencia, mi organización lo aborda con seriedad',1,5,true,false),
  ('PAS01','PASTORAL',1,'Cuento con espacios de apoyo para mi propio bienestar emocional y espiritual',1,5,false,false),
  ('PAS02','PASTORAL',2,'Las exigencias del ministerio me dejan tiempo para mi familia',1,5,false,false),
  ('PAS03','PASTORAL',3,'Siento que puedo pedir ayuda sin que afecte el ministerio',1,5,false,false),
  ('PAS04','PASTORAL',4,'Mi familia sobrelleva bien las demandas del ministerio',1,5,false,false),
  ('PAS05','PASTORAL',5,'Me siento solo(a) en el ejercicio del ministerio',1,5,true,false)
ON CONFLICT (code) DO NOTHING;

/** Un ítem con respuestas ya no cambia de texto, escala ni inversión. */
CREATE OR REPLACE FUNCTION org_anonymous.guard_item_update() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, org_anonymous AS $$
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN') THEN RAISE EXCEPTION 'IDOK_ITEMS_ADMIN_ONLY' USING ERRCODE = '42501'; END IF;
  IF NEW.code <> OLD.code OR NEW.block <> OLD.block THEN RAISE EXCEPTION 'IDOK_ITEM_IMMUTABLE_KEY'; END IF;
  IF EXISTS (SELECT 1 FROM org_anonymous.idok_answers a WHERE a.item_code = OLD.code) AND
     (NEW.text <> OLD.text OR NEW.scale_min <> OLD.scale_min OR NEW.scale_max <> OLD.scale_max
      OR NEW.reversed <> OLD.reversed OR NEW.collaborators_only <> OLD.collaborators_only) THEN
    RAISE EXCEPTION 'IDOK_ITEM_HAS_ANSWERS';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER idok_item_guard BEFORE UPDATE ON org_anonymous.idok_items
  FOR EACH ROW EXECUTE FUNCTION org_anonymous.guard_item_update();
REVOKE INSERT ON org_anonymous.idok_items FROM koinonos_app;

-- Campañas y unidades: RLS. El QR no lee las tablas: usa survey_form().
ALTER TABLE org_anonymous.idok_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_anonymous.idok_units ENABLE ROW LEVEL SECURITY;
REVOKE SELECT ON org_anonymous.idok_campaigns, org_anonymous.idok_units, org_anonymous.idok_items FROM koinonos_survey;
REVOKE INSERT, UPDATE ON org_anonymous.idok_campaigns, org_anonymous.idok_units FROM koinonos_app;
GRANT SELECT ON org_anonymous.idok_campaigns, org_anonymous.idok_units TO koinonos_app;
CREATE POLICY idok_campaign_read ON org_anonymous.idok_campaigns FOR SELECT
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR org_anonymous.ctx_is_client_admin(client_ref));
CREATE POLICY idok_unit_read ON org_anonymous.idok_units FOR SELECT
  USING (EXISTS (SELECT 1 FROM org_anonymous.idok_campaigns c WHERE c.id = campaign_id
                 AND (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR org_anonymous.ctx_is_client_admin(c.client_ref))));

-- Respuestas: nadie inserta directamente; solo submit_idok().
REVOKE INSERT ON org_anonymous.idok_responses, org_anonymous.idok_answers FROM koinonos_survey, koinonos_app;

/**
 * Crea una campaña con sus unidades (por ejemplo, los 7 Campos o las áreas
 * de una institución). Solo la administración de Koinonos.
 */
CREATE OR REPLACE FUNCTION org_anonymous.create_idok_campaign(
  p_client uuid, p_title text, p_opens date, p_closes date, p_pastoral boolean, p_units text[]
) RETURNS TABLE(campaign_id uuid, qr_token text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, org_anonymous, platform, audit_core AS $$
DECLARE v_id uuid; v_token text; u text;
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN') THEN RAISE EXCEPTION 'IDOK_ADMIN_ONLY' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM platform.organizations o WHERE o.id = p_client AND o.is_active) THEN
    RAISE EXCEPTION 'IDOK_CLIENT_NOT_FOUND';
  END IF;
  IF coalesce(array_length(p_units, 1), 0) = 0 THEN RAISE EXCEPTION 'IDOK_UNITS_REQUIRED'; END IF;
  v_token := org_anonymous.random_code('Q', 4);
  INSERT INTO org_anonymous.idok_campaigns (client_ref, title, qr_token, opens_on, closes_on, includes_pastoral)
  VALUES (p_client, p_title, v_token, p_opens, p_closes, p_pastoral) RETURNING id INTO v_id;
  FOREACH u IN ARRAY p_units LOOP
    INSERT INTO org_anonymous.idok_units (campaign_id, label) VALUES (v_id, trim(u));
  END LOOP;
  PERFORM audit_core.append('IDOK_DO', 'IDOK_CAMPAIGN_CREATED', 'idok_campaigns', v_id::text, NULL, NULL,
    jsonb_build_object('units', array_length(p_units, 1), 'pastoral', p_pastoral));
  RETURN QUERY SELECT v_id, v_token;
END $$;
REVOKE EXECUTE ON FUNCTION org_anonymous.create_idok_campaign(uuid, text, date, date, boolean, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.create_idok_campaign(uuid, text, date, date, boolean, text[]) TO koinonos_app;

/** Define la unidad de destino para fusionar una unidad pequeña. */
CREATE OR REPLACE FUNCTION org_anonymous.set_unit_merge(p_unit uuid, p_into uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, org_anonymous, platform AS $$
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN') THEN RAISE EXCEPTION 'IDOK_ADMIN_ONLY' USING ERRCODE = '42501'; END IF;
  IF p_into IS NOT NULL AND NOT EXISTS (SELECT 1 FROM org_anonymous.idok_units a JOIN org_anonymous.idok_units b
      ON a.campaign_id = b.campaign_id WHERE a.id = p_unit AND b.id = p_into) THEN
    RAISE EXCEPTION 'IDOK_MERGE_OTHER_CAMPAIGN';
  END IF;
  UPDATE org_anonymous.idok_units SET merge_into_unit_id = p_into WHERE id = p_unit;
END $$;
REVOKE EXECUTE ON FUNCTION org_anonymous.set_unit_merge(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.set_unit_merge(uuid, uuid) TO koinonos_app;

/** Cambia el token del QR (por ejemplo, si se filtró fuera de la organización). */
CREATE OR REPLACE FUNCTION org_anonymous.rotate_idok_token(p_campaign uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, org_anonymous, platform, audit_core AS $$
DECLARE v_token text := org_anonymous.random_code('Q', 4);
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN') THEN RAISE EXCEPTION 'IDOK_ADMIN_ONLY' USING ERRCODE = '42501'; END IF;
  UPDATE org_anonymous.idok_campaigns SET qr_token = v_token WHERE id = p_campaign;
  IF NOT FOUND THEN RAISE EXCEPTION 'IDOK_CAMPAIGN_NOT_FOUND'; END IF;
  PERFORM audit_core.append('IDOK_DO', 'IDOK_QR_ROTATED', 'idok_campaigns', p_campaign::text);
  RETURN v_token;
END $$;
REVOKE EXECUTE ON FUNCTION org_anonymous.rotate_idok_token(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.rotate_idok_token(uuid) TO koinonos_app;

/**
 * Formulario público del QR: título, unidades e ítems. Solo si el token es
 * válido; indica si la campaña está abierta hoy (hora de Chile).
 */
CREATE OR REPLACE FUNCTION org_anonymous.survey_form(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, org_anonymous AS $$
  SELECT jsonb_build_object(
    'title', c.title,
    'opensOn', c.opens_on, 'closesOn', c.closes_on,
    'isOpen', (now() AT TIME ZONE 'America/Santiago')::date BETWEEN c.opens_on AND c.closes_on,
    'includesPastoral', c.includes_pastoral,
    'units', (SELECT jsonb_agg(jsonb_build_object('id', u.id, 'label', u.label) ORDER BY u.label)
                FROM org_anonymous.idok_units u WHERE u.campaign_id = c.id),
    'items', (SELECT jsonb_agg(jsonb_build_object('code', i.code, 'block', i.block, 'text', i.text,
                       'min', i.scale_min, 'max', i.scale_max, 'collaboratorsOnly', i.collaborators_only)
                     ORDER BY CASE i.block WHEN 'BAT12' THEN 1 WHEN 'AWS12' THEN 2 WHEN 'HOL8' THEN 3
                                           WHEN 'RUMOR_KARIN' THEN 4 ELSE 5 END, i.position)
                FROM org_anonymous.idok_items i
               WHERE i.block <> 'PASTORAL' OR c.includes_pastoral))
  FROM org_anonymous.idok_campaigns c WHERE c.qr_token = upper(trim(p_token))
$$;
REVOKE EXECUTE ON FUNCTION org_anonymous.survey_form(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.survey_form(text) TO koinonos_survey, koinonos_app;

/**
 * Guarda una respuesta anónima completa. Ítems exigidos según el tipo:
 *   todos: BAT-12, AWS-12 y Rumor/Ley Karin;
 *   HoL-8: solo colaboradores;
 *   Pastoral: solo pastores y esposas de pastores, si la campaña lo incluye.
 * No devuelve identificadores (nada que permita ligar la respuesta después).
 */
CREATE OR REPLACE FUNCTION org_anonymous.submit_idok(p_token text, p_unit uuid, p_type org_anonymous."IdokRespondentType", p_answers jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, org_anonymous AS $$
DECLARE
  c org_anonymous.idok_campaigns%ROWTYPE;
  v_resp uuid; v_today date := (now() AT TIME ZONE 'America/Santiago')::date;
  v_missing text; v_extra text; it record; v_val int;
BEGIN
  SELECT * INTO c FROM org_anonymous.idok_campaigns WHERE qr_token = upper(trim(p_token));
  IF NOT FOUND THEN RAISE EXCEPTION 'IDOK_CAMPAIGN_NOT_FOUND'; END IF;
  IF v_today NOT BETWEEN c.opens_on AND c.closes_on THEN RAISE EXCEPTION 'IDOK_CAMPAIGN_CLOSED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM org_anonymous.idok_units WHERE id = p_unit AND campaign_id = c.id) THEN
    RAISE EXCEPTION 'IDOK_UNIT_INVALID';
  END IF;
  IF p_type IN ('PASTOR','PASTOR_SPOUSE') AND NOT c.includes_pastoral THEN RAISE EXCEPTION 'IDOK_TYPE_INVALID'; END IF;
  IF jsonb_typeof(p_answers) <> 'object' THEN RAISE EXCEPTION 'IDOK_ANSWERS_INVALID'; END IF;

  -- Ítems exigidos para este tipo de respondente.
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.idok_required (code text PRIMARY KEY) ON COMMIT DROP;
  DELETE FROM pg_temp.idok_required;
  INSERT INTO pg_temp.idok_required
  SELECT i.code FROM org_anonymous.idok_items i
   WHERE (i.block IN ('BAT12','AWS12','RUMOR_KARIN'))
      OR (i.block = 'HOL8' AND p_type = 'COLLABORATOR')
      OR (i.block = 'PASTORAL' AND c.includes_pastoral AND p_type IN ('PASTOR','PASTOR_SPOUSE'));

  SELECT string_agg(r.code, ',') INTO v_missing FROM pg_temp.idok_required r WHERE NOT (p_answers ? r.code);
  IF v_missing IS NOT NULL THEN RAISE EXCEPTION 'IDOK_MISSING_ITEMS: %', v_missing; END IF;
  SELECT string_agg(k, ',') INTO v_extra FROM jsonb_object_keys(p_answers) k
   WHERE k NOT IN (SELECT code FROM pg_temp.idok_required);
  IF v_extra IS NOT NULL THEN RAISE EXCEPTION 'IDOK_UNEXPECTED_ITEMS: %', v_extra; END IF;

  INSERT INTO org_anonymous.idok_responses (campaign_id, unit_id, respondent_type, submitted_on)
  VALUES (c.id, p_unit, p_type, v_today) RETURNING id INTO v_resp;
  FOR it IN SELECT r.code FROM pg_temp.idok_required r LOOP
    IF jsonb_typeof(p_answers -> it.code) <> 'number' THEN RAISE EXCEPTION 'IDOK_ANSWERS_INVALID'; END IF;
    v_val := (p_answers ->> it.code)::int;
    -- score_answer() valida la escala e invierte los ítems (R).
    INSERT INTO org_anonymous.idok_answers (response_id, item_code, block, raw_value, scored_value)
    VALUES (v_resp, it.code, 'BAT12', v_val, v_val);
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION org_anonymous.submit_idok(text, uuid, org_anonymous."IdokRespondentType", jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.submit_idok(text, uuid, org_anonymous."IdokRespondentType", jsonb) TO koinonos_survey, koinonos_app;

/**
 * Reporte IDOK-42 (reemplaza la versión de la Fase 1).
 *  1. Unidades con n < k se fusionan en su destino o en "Otras unidades (fusionadas)".
 *  2. Un grupo con n < k se suprime.
 *  3. Un bloque respondido por menos de k personas del grupo (HoL, Pastoral)
 *     no se informa para ese grupo.
 *  4. Fila "Total" con toda la campaña.
 *  5. El cliente solo lo ve después del cierre; la administración, siempre.
 */
DROP FUNCTION IF EXISTS org_anonymous.idok_report(uuid, int);
CREATE FUNCTION org_anonymous.idok_report(p_campaign uuid, p_k int DEFAULT 5)
RETURNS TABLE(group_label text, respondents int, block text, block_respondents int, mean_score numeric, merged_units int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, org_anonymous, platform AS $$
DECLARE c org_anonymous.idok_campaigns%ROWTYPE;
BEGIN
  IF p_k < 5 THEN RAISE EXCEPTION 'IDOK: k no puede ser menor que 5'; END IF;
  SELECT * INTO c FROM org_anonymous.idok_campaigns WHERE id = p_campaign;
  IF NOT FOUND OR NOT (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR org_anonymous.ctx_is_client_admin(c.client_ref)) THEN
    RAISE EXCEPTION 'IDOK_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') AND (now() AT TIME ZONE 'America/Santiago')::date <= c.closes_on THEN
    RAISE EXCEPTION 'IDOK_REPORT_AFTER_CLOSE';
  END IF;
  IF (SELECT count(*) FROM org_anonymous.idok_responses WHERE campaign_id = p_campaign) < p_k THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH unit_n AS (
    SELECT u.id, u.label, u.merge_into_unit_id, count(r.id)::int AS n
    FROM org_anonymous.idok_units u
    LEFT JOIN org_anonymous.idok_responses r ON r.unit_id = u.id
    WHERE u.campaign_id = p_campaign
    GROUP BY u.id
  ),
  target AS (
    SELECT un.id AS unit_id,
           CASE WHEN un.n >= p_k THEN un.label
                WHEN un.merge_into_unit_id IS NOT NULL THEN (SELECT t.label FROM unit_n t WHERE t.id = un.merge_into_unit_id)
                ELSE 'Otras unidades (fusionadas)' END AS glabel
    FROM unit_n un
  ),
  labeled AS (
    SELECT t.glabel, r.id AS response_id, t.unit_id FROM target t JOIN org_anonymous.idok_responses r ON r.unit_id = t.unit_id
    UNION ALL
    SELECT 'Total', r.id, r.unit_id FROM org_anonymous.idok_responses r WHERE r.campaign_id = p_campaign
  ),
  grp AS (
    SELECT l.glabel, count(DISTINCT l.response_id)::int AS n, count(DISTINCT l.unit_id)::int AS units
    FROM labeled l GROUP BY l.glabel
  ),
  per_resp AS (
    -- Promedio de cada persona en cada bloque (así cada respondente pesa igual).
    SELECT l.glabel, a.block::text AS blk, a.response_id, avg(a.scored_value) AS m
    FROM labeled l JOIN org_anonymous.idok_answers a ON a.response_id = l.response_id
    GROUP BY l.glabel, a.block, a.response_id
  )
  SELECT g.glabel, g.n, p.blk, count(*)::int, round(avg(p.m)::numeric, 2), g.units
  FROM grp g JOIN per_resp p ON p.glabel = g.glabel
  WHERE g.n >= p_k
  GROUP BY g.glabel, g.n, g.units, p.blk
  HAVING count(*) >= p_k
  ORDER BY (g.glabel = 'Total') DESC, g.glabel, p.blk;
END $$;
REVOKE EXECUTE ON FUNCTION org_anonymous.idok_report(uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.idok_report(uuid, int) TO koinonos_app;

/** Avance de la campaña: total de respuestas (nunca por unidad mientras está abierta). */
CREATE OR REPLACE FUNCTION org_anonymous.idok_progress(p_campaign uuid) RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, org_anonymous, platform AS $$
DECLARE c org_anonymous.idok_campaigns%ROWTYPE;
BEGIN
  SELECT * INTO c FROM org_anonymous.idok_campaigns WHERE id = p_campaign;
  IF NOT FOUND OR NOT (platform.ctx_is('ADMIN','SUPER_ADMIN','SYSTEM') OR org_anonymous.ctx_is_client_admin(c.client_ref)) THEN
    RAISE EXCEPTION 'IDOK_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT count(*)::int FROM org_anonymous.idok_responses WHERE campaign_id = p_campaign);
END $$;
REVOKE EXECUTE ON FUNCTION org_anonymous.idok_progress(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.idok_progress(uuid) TO koinonos_app;

/**
 * Prueba de k-anonimato para el paquete de auditoría de privacidad: el menor
 * número de respondentes detrás de cualquier cifra que el reporte entrega.
 */
CREATE OR REPLACE FUNCTION org_anonymous.k_anonymity_proof(p_campaign uuid, p_k int DEFAULT 5)
RETURNS TABLE(min_group int, min_block int, groups int, compliant boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, org_anonymous AS $$
  SELECT min(respondents), min(block_respondents), count(DISTINCT group_label)::int,
         coalesce(min(respondents) >= p_k AND min(block_respondents) >= p_k, true)
  FROM org_anonymous.idok_report(p_campaign, p_k)
$$;
REVOKE EXECUTE ON FUNCTION org_anonymous.k_anonymity_proof(uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.k_anonymity_proof(uuid, int) TO koinonos_app;

-- ======================================================= bolsas anónimas

CREATE SEQUENCE IF NOT EXISTS org_anonymous.bag_public_number START 101;
GRANT USAGE ON SEQUENCE org_anonymous.bag_public_number TO koinonos_app;

ALTER TABLE org_anonymous.pae_bags
  ALTER COLUMN public_number SET DEFAULT nextval('org_anonymous.bag_public_number'),
  ADD COLUMN kind text NOT NULL DEFAULT 'PAE_PASTORAL' CHECK (kind IN ('PAE_PASTORAL','INSTITUTIONAL')),
  ADD COLUMN composition jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN created_on date NOT NULL DEFAULT current_date,
  ADD CONSTRAINT bag_dates CHECK (valid_until > valid_from),
  ADD CONSTRAINT bag_credits CHECK (credits_total > 0);

/** La composición manda: el total de créditos es la suma por prestación. */
CREATE OR REPLACE FUNCTION org_anonymous.bag_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_sum int; k text;
BEGIN
  IF jsonb_typeof(NEW.composition) <> 'object' OR NEW.composition = '{}'::jsonb THEN RAISE EXCEPTION 'BAG_COMPOSITION_REQUIRED'; END IF;
  FOR k IN SELECT jsonb_object_keys(NEW.composition) LOOP
    IF k NOT IN ('PSYCHOTHERAPY','PSYCHIATRY','PSYCHIATRY_IJ','MEV_INDIVIDUAL','PSYCHOMETRY','COUPLE_THERAPY','EXPLORATORY') THEN
      RAISE EXCEPTION 'BAG_COMPOSITION_KIND: %', k;
    END IF;
    IF jsonb_typeof(NEW.composition -> k) <> 'number' OR (NEW.composition ->> k)::int < 0 THEN RAISE EXCEPTION 'BAG_COMPOSITION_VALUE'; END IF;
  END LOOP;
  SELECT sum(value::int) INTO v_sum FROM jsonb_each_text(NEW.composition);
  NEW.credits_total := v_sum;
  IF TG_OP = 'UPDATE' AND (NEW.public_number <> OLD.public_number OR NEW.client_ref <> OLD.client_ref OR NEW.kind <> OLD.kind) THEN
    RAISE EXCEPTION 'BAG_IMMUTABLE_FIELDS';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bag_guard BEFORE INSERT OR UPDATE ON org_anonymous.pae_bags
  FOR EACH ROW EXECUTE FUNCTION org_anonymous.bag_guard();

ALTER TABLE org_anonymous.pae_access_codes
  ADD COLUMN issued_on date NOT NULL DEFAULT current_date,
  ADD CONSTRAINT bag_code_hash CHECK (code_hash ~ '^[0-9a-f]{64}$');

-- Bolsas: Finanzas y administración; el cliente ve solo las suyas por bag_summary().
ALTER TABLE org_anonymous.pae_bags ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_anonymous.pae_access_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_anonymous.pae_consumptions ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE ON org_anonymous.pae_bags, org_anonymous.pae_access_codes FROM koinonos_app;
GRANT SELECT ON org_anonymous.pae_bags TO koinonos_app;
GRANT INSERT, UPDATE ON org_anonymous.pae_bags TO koinonos_app;
CREATE POLICY bag_staff ON org_anonymous.pae_bags FOR ALL
  USING (platform.ctx_is('ADMIN','SUPER_ADMIN','FINANCE','SYSTEM'))
  WITH CHECK (platform.ctx_is('ADMIN','SUPER_ADMIN'));
-- Códigos y consumos: sin acceso directo de la aplicación (solo funciones).
CREATE POLICY bag_codes_none ON org_anonymous.pae_access_codes FOR ALL USING (false);
CREATE POLICY bag_consumptions_none ON org_anonymous.pae_consumptions FOR ALL USING (false);

-- consume_pae_credit de la Fase 1 queda solo para uso interno.
REVOKE EXECUTE ON FUNCTION org_anonymous.consume_pae_credit(int, text) FROM PUBLIC, koinonos_app;

/**
 * Emite n códigos de acceso independientes para la bolsa. Devuelve los
 * códigos en claro una sola vez; la base guarda solo su SHA-256.
 */
CREATE OR REPLACE FUNCTION org_anonymous.issue_bag_codes(p_bag_public_no int, p_audience org_anonymous."IdokRespondentType", p_n int)
RETURNS SETOF text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, org_anonymous, platform, audit_core AS $$
DECLARE b org_anonymous.pae_bags%ROWTYPE; v_code text; v_prefix text;
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN') THEN RAISE EXCEPTION 'BAG_ADMIN_ONLY' USING ERRCODE = '42501'; END IF;
  IF p_n NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'BAG_CODES_N'; END IF;
  SELECT * INTO b FROM org_anonymous.pae_bags WHERE public_number = p_bag_public_no;
  IF NOT FOUND THEN RAISE EXCEPTION 'BAG_NOT_FOUND'; END IF;
  IF b.kind = 'PAE_PASTORAL' AND p_audience NOT IN ('PASTOR','PASTOR_SPOUSE') THEN RAISE EXCEPTION 'BAG_AUDIENCE_INVALID'; END IF;
  IF b.kind = 'INSTITUTIONAL' AND p_audience NOT IN ('COLLABORATOR','LEADER') THEN RAISE EXCEPTION 'BAG_AUDIENCE_INVALID'; END IF;
  v_prefix := CASE b.kind WHEN 'PAE_PASTORAL' THEN 'PA' ELSE 'IN' END;
  FOR i IN 1..p_n LOOP
    LOOP
      v_code := org_anonymous.random_code(v_prefix, 3);
      BEGIN
        INSERT INTO org_anonymous.pae_access_codes (bag_id, code_hash, audience)
        VALUES (b.id, encode(sha256(convert_to(v_code, 'UTF8')), 'hex'), p_audience);
        EXIT;
      EXCEPTION WHEN unique_violation THEN
      END;
    END LOOP;
    RETURN NEXT v_code;
  END LOOP;
  PERFORM audit_core.append('IDOK_DO', 'BAG_CODES_ISSUED', 'pae_bags', b.id::text, NULL, NULL,
    jsonb_build_object('bag', b.public_number, 'audience', p_audience, 'n', p_n));
END $$;
REVOKE EXECUTE ON FUNCTION org_anonymous.issue_bag_codes(int, org_anonymous."IdokRespondentType", int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.issue_bag_codes(int, org_anonymous."IdokRespondentType", int) TO koinonos_app;

/** Créditos usados y reservados por prestación (para el cupo de agenda). */
CREATE OR REPLACE FUNCTION org_anonymous.bag_credits_left(p_bag_public_no int, p_kind text) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, org_anonymous, clinical_core AS $$
  SELECT coalesce((b.composition ->> p_kind)::int, 0)
       - (SELECT count(*)::int FROM org_anonymous.pae_consumptions c WHERE c.bag_id = b.id AND c.service_kind = p_kind)
       - (SELECT count(*)::int FROM clinical_core.appointments a JOIN clinical_core.care_plans cp ON cp.id = a.care_plan_id
           WHERE cp.funding_bag_public_no = b.public_number AND cp.funding_source IN ('PAE_BAG','INSTITUTIONAL_BAG')
             AND a.service_kind::text = p_kind AND a.status IN ('SCHEDULED','CONFIRMED','IN_PROGRESS'))
  FROM org_anonymous.pae_bags b WHERE b.public_number = p_bag_public_no
    AND current_date BETWEEN b.valid_from AND b.valid_until
$$;
REVOKE EXECUTE ON FUNCTION org_anonymous.bag_credits_left(int, text) FROM PUBLIC;

/**
 * Resumen de la bolsa. El cliente (Campo o institución) ve solo totales:
 * créditos, usados, disponibles y vigencia; nunca canjes por código ni por
 * tipo de destinatario. La administración y Finanzas ven además los códigos
 * emitidos y canjeados.
 */
CREATE OR REPLACE FUNCTION org_anonymous.bag_summary(p_client uuid DEFAULT NULL)
RETURNS TABLE(public_number int, kind text, client_ref uuid, valid_from date, valid_until date, credits_total int,
              credits_used int, credits_left int, codes_issued int, codes_redeemed int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, org_anonymous, platform AS $$
DECLARE v_staff boolean := platform.ctx_is('ADMIN','SUPER_ADMIN','FINANCE','SYSTEM');
BEGIN
  IF NOT v_staff AND (p_client IS NULL OR NOT org_anonymous.ctx_is_client_admin(p_client)) THEN
    RAISE EXCEPTION 'BAG_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT b.public_number, b.kind, b.client_ref, b.valid_from, b.valid_until, b.credits_total,
         (SELECT count(*)::int FROM org_anonymous.pae_consumptions c WHERE c.bag_id = b.id),
         b.credits_total - (SELECT count(*)::int FROM org_anonymous.pae_consumptions c WHERE c.bag_id = b.id),
         CASE WHEN v_staff THEN (SELECT count(*)::int FROM org_anonymous.pae_access_codes x WHERE x.bag_id = b.id) END,
         CASE WHEN v_staff THEN (SELECT count(*)::int FROM org_anonymous.pae_access_codes x WHERE x.bag_id = b.id AND x.redeemed_on IS NOT NULL) END
  FROM org_anonymous.pae_bags b
  WHERE p_client IS NULL OR b.client_ref = p_client
  ORDER BY b.valid_until DESC, b.public_number DESC;
END $$;
REVOKE EXECUTE ON FUNCTION org_anonymous.bag_summary(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.bag_summary(uuid) TO koinonos_app;

/** Glosa de la factura ciega: solo Finanzas y administración. */
CREATE OR REPLACE FUNCTION org_anonymous.pae_blind_invoice_line(p_bag_public_no int, p_from date, p_to date)
RETURNS TABLE(description text, credits int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, org_anonymous, platform AS $$
BEGIN
  IF NOT platform.ctx_is('ADMIN','SUPER_ADMIN','FINANCE','SYSTEM') THEN RAISE EXCEPTION 'BAG_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT format('Bolsa Institucional Anónima N° %s — %s créditos ejecutados', b.public_number, count(c.id)), count(c.id)::int
  FROM org_anonymous.pae_bags b
  LEFT JOIN org_anonymous.pae_consumptions c ON c.bag_id = b.id AND c.executed_on BETWEEN p_from AND p_to
  WHERE b.public_number = p_bag_public_no
  GROUP BY b.public_number;
END $$;
REVOKE EXECUTE ON FUNCTION org_anonymous.pae_blind_invoice_line(int, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_anonymous.pae_blind_invoice_line(int, date, date) TO koinonos_app;

-- ================================================== canje y consumo (clínico)

/**
 * El paciente (o su representante) canjea un código: queda un plan financiado
 * por la bolsa. El código guarda solo la fecha del canje. La bolsa no sabe
 * quién lo canjeó; el plan clínico conoce el número de bolsa (como cualquier
 * convenio) y nada sale hacia el cliente.
 */
CREATE OR REPLACE FUNCTION clinical_core.redeem_bag_code(p_patient uuid, p_code text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, org_anonymous, platform, audit_core AS $$
DECLARE
  x org_anonymous.pae_access_codes%ROWTYPE; b org_anonymous.pae_bags%ROWTYPE; v_plan uuid;
  v_today date := (now() AT TIME ZONE 'America/Santiago')::date;
BEGIN
  IF NOT clinical_core.is_own_patient(p_patient) THEN RAISE EXCEPTION 'BAG_PATIENT_FORBIDDEN' USING ERRCODE = '42501'; END IF;
  SELECT * INTO x FROM org_anonymous.pae_access_codes
   WHERE code_hash = encode(sha256(convert_to(upper(trim(p_code)), 'UTF8')), 'hex') FOR UPDATE;
  IF NOT FOUND OR x.redeemed_on IS NOT NULL THEN RAISE EXCEPTION 'BAG_CODE_INVALID'; END IF;
  SELECT * INTO b FROM org_anonymous.pae_bags WHERE id = x.bag_id;
  IF v_today NOT BETWEEN b.valid_from AND b.valid_until THEN RAISE EXCEPTION 'BAG_EXPIRED'; END IF;
  IF EXISTS (SELECT 1 FROM clinical_core.care_plans WHERE patient_id = p_patient AND funding_bag_public_no = b.public_number AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'BAG_ALREADY_ACTIVE';
  END IF;

  UPDATE org_anonymous.pae_access_codes SET redeemed_on = v_today WHERE id = x.id;
  INSERT INTO clinical_core.care_plans (patient_id, plan_code, status, funding_source, funding_bag_public_no,
    list_price_clp, net_price_clp, installments, sessions_total, started_at, ends_at)
  VALUES (p_patient, CASE b.kind WHEN 'PAE_PASTORAL' THEN 'PAE' ELSE 'INSTITUCIONAL' END, 'ACTIVE',
    CASE b.kind WHEN 'PAE_PASTORAL' THEN 'PAE_BAG'::clinical_core."FundingSource" ELSE 'INSTITUTIONAL_BAG'::clinical_core."FundingSource" END,
    b.public_number, 0, 0, 1, b.composition, now(), (b.valid_until + 1)::timestamp AT TIME ZONE 'America/Santiago')
  RETURNING id INTO v_plan;
  PERFORM audit_core.append('CLINICAL', 'BAG_CODE_REDEEMED', 'care_plans', v_plan::text, NULL, NULL,
    jsonb_build_object('bag', b.public_number));
  RETURN v_plan;
END $$;
REVOKE EXECUTE ON FUNCTION clinical_core.redeem_bag_code(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION clinical_core.redeem_bag_code(uuid, text) TO koinonos_app;

/** Créditos de un plan financiado por bolsa: los de la bolsa compartida. */
CREATE OR REPLACE FUNCTION clinical_core.plan_credits_left(p_plan uuid, p_kind clinical_core."ServiceKind")
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, clinical_core, org_anonymous AS $$
  SELECT CASE
    WHEN cp.funding_source IN ('PAE_BAG','INSTITUTIONAL_BAG') AND cp.funding_bag_public_no IS NOT NULL THEN
      coalesce(org_anonymous.bag_credits_left(cp.funding_bag_public_no, p_kind::text), 0)
    ELSE
      coalesce((cp.sessions_total ->> p_kind::text)::int, 0)
       - coalesce((cp.sessions_used ->> p_kind::text)::int, 0)
       - (SELECT count(*)::int FROM clinical_core.appointments a
           WHERE a.care_plan_id = cp.id AND a.service_kind = p_kind
             AND a.status IN ('SCHEDULED','CONFIRMED','IN_PROGRESS'))
  END
  FROM clinical_core.care_plans cp WHERE cp.id = p_plan
$$;

/**
 * Consumo de crédito: además del contador del plan, un plan financiado por
 * bolsa registra el consumo en org_anonymous con solo la prestación y la fecha.
 */
CREATE OR REPLACE FUNCTION clinical_core.consume_plan_credit(p_plan uuid, p_kind clinical_core."ServiceKind")
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, clinical_core, org_anonymous AS $$
DECLARE cp clinical_core.care_plans%ROWTYPE;
BEGIN
  IF p_plan IS NULL THEN RETURN; END IF;
  UPDATE clinical_core.care_plans
     SET sessions_used = jsonb_set(coalesce(sessions_used, '{}'::jsonb), ARRAY[p_kind::text],
                                   to_jsonb(coalesce((sessions_used ->> p_kind::text)::int, 0) + 1))
   WHERE id = p_plan
  RETURNING * INTO cp;
  IF cp.funding_source IN ('PAE_BAG','INSTITUTIONAL_BAG') AND cp.funding_bag_public_no IS NOT NULL THEN
    INSERT INTO org_anonymous.pae_consumptions (bag_id, service_kind, executed_on)
    SELECT b.id, p_kind::text, (now() AT TIME ZONE 'America/Santiago')::date
    FROM org_anonymous.pae_bags b WHERE b.public_number = cp.funding_bag_public_no;
  END IF;
END $$;
