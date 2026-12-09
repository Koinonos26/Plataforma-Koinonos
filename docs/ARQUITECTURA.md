# Arquitectura KOINONOS

Este documento explica las decisiones de las Fases 1 a 3 para el ingeniero que mantendrá la plataforma. Las reglas que protegen datos sensibles viven en PostgreSQL y no solo en la aplicación: un error en el código de Next.js no basta para exponer una ficha clínica.

## 1. Seis esquemas físicos

| Esquema | Contenido | Quién lee |
|---|---|---|
| `platform` | Usuarios, roles, MFA, refresh tokens, organizaciones, feature flags, parámetros, OTP | Cada usuario lo suyo; ADMIN |
| `clinical_core` | Pacientes, triaje, incidentes, consentimientos, planes, agenda, evoluciones, adendas, diagnósticos, ROM, alertas, recetas, certificados, psicometría, bitácora MEV, ARCOP, ring-fencing, SMA, telemetría | Equipo tratante, director médico, procesos SYSTEM; el paciente ve sus datos administrativos y su ROM |
| `education` | Colegios, tamizaje agregado, casos de protocolo, derivaciones Fast-Track, actas, carpetas SEP | SCHOOL_COORD de ese colegio; ADMIN |
| `org_anonymous` | Campañas IDOK-42, unidades, respuestas, ítems, bolsas PAE, códigos, consumos | Nadie lee respuestas: solo funciones agregadas con k ≥ 5 |
| `billing` | Pagos, reintentos, webhooks, folios CAF, DTE, perfiles y liquidaciones de especialistas, borrador F29 | FINANCE/ADMIN; cada especialista su billetera; cada paciente sus pagos |
| `audit_core` | Bitácora WORM encadenada | AUDITOR y SUPER_ADMIN |

**Aislamiento de `org_anonymous`:** ninguna llave foránea entra ni sale de este esquema (tampoco hacia `platform`). La referencia al cliente es un UUID opaco (`client_ref`). Las respuestas no tienen `user_id`, RUT, email, IP ni hora, solo fecha. Dos funciones de control, `org_anonymous.isolation_violations()` y `org_anonymous.forbidden_columns()`, deben devolver cero filas; las pruebas lo verifican y el Paquete de Auditoría de Privacidad (Fase 5) las incluye.

## 2. Roles de base de datos

| Rol | Uso | Privilegios |
|---|---|---|
| Dueño (`MIGRATION_DATABASE_URL`) | Solo migraciones | Dueño de tablas; no sujeto a RLS. Nunca en runtime |
| `koinonos_app` | Aplicación web | DML sujeto a RLS. Sin DELETE en contenido clínico, DTE ni pagos. Sin lectura de respuestas IDOK |
| `koinonos_jobs` | Procesos programados | Hereda `koinonos_app` y además puede usar el contexto `SYSTEM` |
| `koinonos_survey` | Endpoint QR IDOK-42 | Solo INSERT de respuestas; sin SELECT |

## 3. Cómo funciona RLS

La aplicación abre cada operación con `withRlsContext({ userId, role })` (`src/lib/db/rls.ts`), que fija `app.user_id` y `app.role` con alcance de transacción. En la base:

- `platform.ctx_role()` solo devuelve el rol si está asignado y vigente para ese usuario en `platform.user_roles`. Un rol inventado equivale a no tener rol.
- `SYSTEM` solo se acepta si la conexión pertenece a `koinonos_jobs`.
- `clinical_core.can_read_clinical(patient_id)` es la puerta de la ficha: clínico con relación de cuidado activa en `care_team_members`, director médico o SYSTEM. ADMIN, FINANCE, SCHOOL_COORD, ORG_CLIENT_ADMIN y AUDITOR quedan fuera.

**Límite conocido:** la base confía en que el `user_id` que entrega la aplicación es el del usuario autenticado. Esto protege contra errores de programación (un endpoint que olvida un filtro) y contra inyección SQL, pero no contra un servidor de aplicación comprometido. La Fase 2 agrega la segunda barrera: JWT de corta duración, MFA obligatorio para clínicos y administradores, y registro en `audit_core` de cada acceso a ficha.

## 4. Reglas garantizadas por la base de datos

| Regla | Mecanismo |
|---|---|
| Evolución firmada inmutable (DS 41) | Trigger `note_immutability`: UPDATE/DELETE sobre `SIGNED` falla, incluso para el dueño |
| Autor de la evolución = profesional autenticado | Trigger `note_author` |
| Adendas solo sobre notas firmadas, append-only | Trigger `addendum_rules` |
| Custodia de 15 años desde el último ingreso | Trigger `retention_touch` fija `retention_until`; `patient_retention` impide borrar |
| Consentimiento antes de atender | Trigger `consent_gate` en `appointments` (paso a IN_PROGRESS o COMPLETED). NNA: representante legal y asentimiento |
| Consentimiento firmado solo se revoca | Trigger `consent_immutability`; la firma exige hash OTP e IP |
| Receta solo con RNPI validado | Trigger `prescriber_check`; recetas y certificados inmutables |
| Bitácora WORM | Triggers que rechazan UPDATE, DELETE y TRUNCATE |
| Cadena SHA-256 | `next_chain_seq()` toma un candado y numera; `chain_before_insert` calcula `prev_row_hash` y `current_row_hash`. `audit_core.verify_chain()` devuelve la primera fila alterada. La numeración no tiene huecos salvo por transacciones revertidas |
| Auditoría automática de la ficha | Trigger `audit_change` en notas, adendas, diagnósticos, recetas, certificados, consentimientos, psicometría e incidentes (guarda hashes, nunca contenido) |
| Ring-fencing 40 cupos | `clinical_core.reserve_ring_fence_slot()` con `SELECT ... FOR UPDATE` sobre la fila del mes. La app no puede insertar reservas directamente |
| k-anonimato n ≥ 5 | `org_anonymous.idok_report()`; rechaza k < 5 |
| Inversión de ítems (R) | Trigger `idok_score` calcula `scored_value` y valida la escala |
| HoL-8 solo colaboradores | Trigger `idok_collaborators_only` |
| Tipos de DTE por emisor | CHECK: SpA 33/41/61, Fundación 34/61; NC exige documento de referencia |
| Idempotencia | `idempotency_key` UNIQUE en pagos, DTE y liquidaciones; `(source, event_id)` UNIQUE en webhooks |

## 5. Ring-fencing de Psiquiatría Infanto-Juvenil

Particiones mensuales: SCHOOL_T3 12, INTERNAL_REF 20, FOLLOWUP 8. INTERNAL_REF exige dos sesiones de psicoterapia completadas y un resumen de derivación firmado.

**Válvula de desborde (confirmada el 07-12-2026):** al llegar a 34 reservas (85 %) se marca `overflow_open` y se registra en auditoría. Desde ese momento, si una partición está llena, la reserva puede usar un cupo libre de otra y queda registrada como `OVERFLOW`. El total nunca supera 40.

## 6. Cifrado

Las columnas `*_enc` (RUT, nombre, notas, diagnósticos, respuestas del triaje, recetas) son `bytea` cifrados con AES-256-GCM en la aplicación, con `key_version` para rotar llaves desde un KMS. Las columnas `*_hash` son HMAC-SHA256 con pepper y permiten buscar por RUT sin descifrar. El servicio está en `src/lib/security/crypto.ts`: cada valor se liga a su tabla, columna y paciente mediante AAD, de modo que un texto cifrado copiado a otra fila no se descifra. En desarrollo las llaves vienen de `LOCAL_DATA_KEY_BASE64` o `DATA_KEYS_JSON`; en producción se reemplaza `EnvKeyProvider` por un proveedor KMS.

## 7. Supuestos y datos por confirmar

Confirmado por Rodrigo el 07-12-2026: la válvula de desborde (sección 5), el asentimiento para todo menor de 18 años y el logotipo oficial (`public/brand/`).

Incorporado desde los archivos: valor de lista por sesión ($50.000 psicología, $100.000 psiquiatría, $60.000 MEV, deducidos del Dossier Especialistas V2), tarifas anuales por colegio en 10 cuotas, tarifas DO N1/N2, comisión de pasarela 2,5 %, provisión de deserción PAT 6 %, PPM 0,125 % e IDPC 12,5 % Pro Pyme (Flujo de Caja Tesorería V2).

Catálogo clínico V2 (tabla maestra enviada por Rodrigo el 07-12-2026): composición, valor lista, descuento, precio, cuotas exactas, vigencia y valor de boleta por especialidad de D0 a S6 y del Plan Fonasa. Está en `plans` de `koinonos.config.ts`; las pruebas verifican al peso que la suma de boletas y la suma de cuotas den el precio de cada plan.

Sigue pendiente:

1. **Códigos FONASA `01 08 001` y `01 08 212`:** cargados con `verified: false` hasta contrastarlos con el arancel MLE vigente.
2. **Referencias normativas** (Ley 21.809, Ley 21.746, Norma Técnica 237, Circular 3873-5): se usaron tal como venían en el encargo, como etiquetas. No se verificó su texto.
3. **Versiones:** Next.js 16.5 (cumple "15+") y Prisma 7.10, las estables a diciembre de 2026.
4. **Textos de consentimiento** (adulto, representante NNA y asentimiento): cargados como versión 1.0 con la marca "REVISIÓN LEGAL PENDIENTE". Deben revisarse con asesoría jurídica antes de producción; cada cambio crea una versión nueva y las firmas quedan ligadas al SHA-256 del texto exacto.
5. **Plazo ARCOP:** 30 días corridos como valor inicial (`ARCOP_RESPONSE_DAYS`). Verificar el plazo y su cómputo según la Ley 21.719 y su reglamento.
6. **OTP por WhatsApp:** requiere una plantilla de autenticación aprobada por Meta (`WHATSAPP_OTP_TEMPLATE`). La versión de la Graph API (`WHATSAPP_GRAPH_VERSION`) debe confirmarse al contratar. En desarrollo el código se muestra en la consola del servidor; ese canal se niega a funcionar en producción.
7. **BAT-12:** los ítems en español deben reemplazarse por el texto oficial autorizado por los autores antes del uso clínico. Se informa el promedio sin puntos de corte, porque no hay normas chilenas cargadas.
8. **ClaveÚnica:** requiere convenio con la División de Gobierno Digital y credenciales propias; los endpoints configurados deben validarse con la documentación vigente al firmar el convenio.

## 8. Fase 3: ficha clínica, agenda, sala de video y billetera

### 8.1 Reglas nuevas garantizadas por la base (migración `20261207000400_clinical_portal`)

| Regla | Mecanismo |
|---|---|
| Reserva solo propia, con crédito y en un bloque publicado | `book_appointment()`: plan activo y vigente, `plan_credits_left()`, bloque que cubre la hora (los privados solo para el propio profesional o la administración), profesional que atiende NNA cuando corresponde y cupo ring-fenced del mes para Psiquiatría IJ |
| Dos atenciones no se cruzan | Restricciones de exclusión (GiST) por profesional y por paciente; las citas de una SMA comparten horario a propósito |
| Cancelación con menos de 24 h = inasistencia | `cancel_appointment()` decide el estado según quién cancela y la anticipación; `CANCELLED_LATE` consume el crédito y se liquida al especialista |
| Inasistencia tras 15 minutos | `mark_no_show()`: solo el profesional de la cita y después de la espera |
| Inicio de la atención | `start_appointment()`: desde 15 minutos antes, y el trigger `consent_gate` exige el consentimiento |
| SMA de 6 a 8 personas | `sma_enroll()` (adultos con crédito grupal), trigger `sma_capacity`, `sma_turn()` y `sma_close()`, que exige asistencia y evolución individual firmada de cada asistente |
| Liquidación al especialista | `billing.record_settlement()` toma el nivel de mérito y el régimen tributario del perfil del profesional; quien llama no los elige. Idempotente por cita |
| Boleta exenta por sesión | `billing.queue_session_boleta()` encola el DTE 41 solo para sesiones realizadas; el envío al SII llega en la Fase 5 |
| Procesos programados | `claim_appointment_reminders()`, `rom_dispatch_due()` y `claim_inactive_patients()`: solo `koinonos_jobs` con contexto SYSTEM; cada aviso se reclama una vez (`notification_log`) |
| Profesionales | RLS en `practitioners`: solo la administración habilita la receta o valida el RNPI. `practitioner_directory()` entrega nombre, profesión y RNPI verificado, sin correo ni teléfono |
| Alertas y ARCOP | Las alertas solo avanzan OPEN → ACKNOWLEDGED → RESOLVED; las solicitudes ARCOP las responde el director médico y la copia FHIR queda cifrada con su SHA-256 |

**Corrección de seguridad en esta fase.** Las pruebas de la Fase 3 encontraron que `platform.ctx_is()` devolvía NULL, y no false, cuando la sesión no tenía un rol válido. En PL/pgSQL, `IF NOT NULL` no se cumple, así que un control escrito como `IF NOT platform.ctx_is(...) THEN RAISE` se saltaba en ese caso (por ejemplo, una persona sin rol de profesional podía reservar a nombre de otra). `ctx_is()` ahora devuelve siempre true o false, y las comparaciones con `ctx_practitioner_id()` usan `IS NOT DISTINCT FROM` o `coalesce`. Hay una prueba de regresión.

### 8.2 Sala de video

- Proveedor LiveKit detrás de un adaptador (`src/modules/telemedicine/infrastructure/livekit.ts`). El token prohíbe grabar (`roomRecord: false`) y el servidor debe tener Egress deshabilitado.
- Cifrado de extremo a extremo de audio y video con el `ExternalE2EEKeyProvider` de LiveKit: el SFU solo ve paquetes cifrados. El chat privado usa una llave distinta derivada con HKDF y AES-GCM, y viaja solo al destinatario.
- **Límite conocido:** la llave de la sala la deriva el servidor de Koinonos (HMAC con pepper del identificador de la sala) y la entrega solo a quien puede entrar a esa cita. Protege frente al proveedor de video y la red, pero no frente a un servidor de Koinonos comprometido. Un intercambio de llaves solo entre navegadores queda como mejora posible.
- Prueba pre-sala (cámara, micrófono, ancho de banda, latencia y lugar privado) y respaldo automático a solo audio tras tres muestras malas seguidas. La telemetría guarda solo métricas de red, nunca contenido.
- El RNPI del profesional se muestra dentro de la sala, tomado del directorio y solo si está verificado.

### 8.3 Decisiones de la Fase 3 (cerradas el 7 de diciembre de 2026)

Rodrigo aprobó las siete reglas de negocio y técnicas que estaban como supuestos. Se aplicaron en la migración `20261207000500_approved_rules` y en el código; quedan cubiertas por `tests/db/approved-rules.test.ts` y por las pruebas unitarias.

| # | Regla | Dónde se aplica |
|---|---|---|
| 1 | El 65/68/70 % se calcula sobre el valor íntegro de la boleta, sin descontar comisión de pasarela ni IVA. El devengo es proporcional a las cuotas cobradas: si una cuota PAT falla o hay contracargo, la línea queda `HELD` hasta que se recupera | `billing.record_settlement()` compara lo cobrado del plan (`plan_collected_clp()`, pagos `PAID` menos `REVERSED`) con lo ya devengado; `release_held_settlements()` libera en orden FIFO (solo SYSTEM, proceso `release-held`). Los planes no `PRIVATE` devengan de inmediato. La billetera muestra las líneas retenidas aparte |
| 2 | Phantom equity: pool virtual del 5 %. 0 % antes del mes 24, 50 % al mes 24 y 100 % al 36, contados desde la firma del Anexo. Para cobrar la distribución de un año hay que estar activo al cierre del ejercicio. El *bad leaver* (falta ética grave, infracción a la Ley 20.584, desvío de pacientes) pierde todo pago futuro no devengado | Tabla `billing.phantom_equity_grants` con trigger que impide superar el 5 %, cambiar la fecha del anexo o revertir un *bad leaver*, y CHECK que exige la causal. Cálculo en `phantomPosition()` y `phantomDistributionEligible()` |
| 3 | Recetas retenida y cheque: 30 días fijos, aviso al paciente el día 25 y firma electrónica avanzada (FEA) obligatoria. Receta simple: 30 días por defecto, editable a 60/90/180 o tratamiento permanente | CHECK `prescription_validity`, trigger que calcula `valid_until` con la fecha de Chile, `prescription_signatures` (solo inserción, ligada al SHA-256) y `prescription_state()`. El proveedor FEA entra por un adaptador HTTP (`src/lib/fea/provider.ts`) y su webhook firmado con HMAC |
| 4 | `Practitioner.identifier:rnpi` con system `https://rnpi.superdesalud.gob.cl` y use `official`, más el slice RUN. El HL7 FHIR Validator contra `hl7.fhir.cl.clcore` es requisito antes de producción o de enviar a CENS | `fhir` en `koinonos.config.ts`; `npm run fhir:validate` (`scripts/fhir-validate.sh`). La dirección usa los códigos DPA de comuna y región del IG |
| 5 | Cuatro plantillas UTILITY (`recordatorio_48h`, `recordatorio_2h`, `alerta_rom_24h`, `inactividad_12d`) con texto transaccional. Si Meta reclasifica una como MARKETING, el canal principal pasa a correo + in-app y WhatsApp queda solo para cuentas de alto riesgo | `patientRetention.whatsappTemplates` y `primaryChannel()`; textos en [plantillas-whatsapp.md](plantillas-whatsapp.md) |
| 6 | `idempotency_key = hash(appointment_id + trigger_type)`. Máximo 2 reintentos (+5 y +15 min) solo ante 5xx o timeout sin `wamid`. Con `wamid` o error permanente: sin reintento por WhatsApp, correo de respaldo automático e incidencia en el panel de operaciones | `clinical_core.notification_outbox` (clave única por destinatario, CHECK que impide reenviar si hay `wamid`), `decideAfterWhatsApp()`, proceso `outbox` y `platform.ops_incidents` en `/admin/operaciones` |
| 7 | Calidad del bono de permanencia: promedio de `score_specialist_0_10` ≥ 8,5 con al menos 15 encuestas válidas en el año | `clinical_core.specialist_nps_ratings`, `submit_nps_rating()` (solo sesiones realizadas, una por sesión) y `my_rating_summary()`. El profesional ve su resumen, no las respuestas. La interfaz y el envío de la encuesta llegan en la Fase 5 |

**Interpretaciones tomadas al aplicar las reglas** (para revisar con Finanzas si alguna no calza):

- Un contracargo sobre una línea ya devengada no se revierte en la base; se descontará del pago (*clawback*) cuando llegue el módulo de pagos de la Fase 5.
- El *good leaver* conserva el porcentaje consolidado a la fecha de salida.
- El aviso del día 25 de una receta va por correo e in-app, porque no es una de las cuatro plantillas aprobadas.
- Cuenta de alto riesgo: tiene créditos y estos vencen en 30 días o menos, o lleva 24 días o más sin actividad (`patientRetention.highRiskAccount`, configurable).
- La validación FHIR local se hizo con versiones sustitutas de los paquetes de terminología, porque el registro de paquetes FHIR no era accesible desde el entorno de desarrollo. El paso obligatorio debe correrse con acceso real a los paquetes.

**Sigue pendiente:** la duración de cada prestación (`scheduling.sessionMinutes`): 50 min psicoterapia y exploratoria, 60 pareja, 90 psicometría, 40 psiquiatría adultos y MEV, 45 psiquiatría IJ. Además, falta elegir el proveedor de FEA.

**Corrección encontrada por las pruebas de esta etapa.** El CHECK de causal del *bad leaver* aceptaba una causal vacía, porque `NULL IN (...)` da NULL y un CHECK deja pasar NULL. Ahora usa `coalesce(..., false)`.

## 9. Fase 4: colegios, IDOK-42, bolsas PAE y Ola 1

Migraciones: `20261207000600_education_mtss`, `20261207000700_org_idok_pae` y `20261207000800_ola1_programs`. Pruebas: `tests/db/education.test.ts`, `tests/db/idok-pae.test.ts`, `tests/db/ola1.test.ts` y `tests/unit/ola1.test.ts`.

### 9.1 Portal colegios MTSS

El personal del colegio ve tamizaje agregado, el tablero CICO, los 4 protocolos y la carpeta PME/SEP. No tiene acceso a fichas clínicas. Los registros de estudiantes usan una referencia interna; la base rechaza cualquier texto con forma de RUT (`education.looks_like_rut`).

### 9.2 IDOK-42 por QR

- El endpoint público `/e/<token>` se conecta con el rol `koinonos_survey`, que solo puede insertar respuestas mediante funciones. No lee ítems ni respuestas.
- La respuesta guarda la fecha, sin hora. El rate limit guarda un hash de red + token que expira con su ventana; ninguna IP queda ligada a una respuesta.
- El reporte se entrega por bloque con k ≥ 5. Si una unidad no alcanza el mínimo, se fusiona o se suprime. El cliente ve el reporte solo cuando la campaña está cerrada.
- Respuestas WORM; los ítems de una campaña se bloquean en cuanto llega la primera respuesta.

### 9.3 Bolsas PAE pastorales

- Cada bolsa recibe un número público correlativo desde 101. Su total se calcula a partir de la composición por servicio.
- Los códigos `PA-` se muestran una sola vez. La base guarda solo su hash y cada código se canjea una vez, creando un plan PAE para quien lo usa.
- El consumo descuenta créditos sin registrar identidad. La factura ciega dice "Bolsa Institucional Anónima N° X" y solo la emite FINANCE.
- El cliente ve totales, no personas.

### 9.4 Ola 1 (detrás de feature flags, apagadas por defecto)

| Programa | Flag | Reglas en la base |
|---|---|---|
| CRAFT #5 | `ola1.craft_families` | Grupos de 4 a 14 familiares; inscripción por profesional o autoinscripción desde el portal (origen `TRIAJE_S6` si el último triaje fue S6 de adicciones); asistencia por sesión |
| Retorno al Trabajo #4 | `ola1.return_to_work_oms` | 8 semanas (inicio + 55 días), $585.000 por caso, un caso abierto por paciente, 11 hitos en orden; la reunión tripartita y la vista del empleador exigen consentimiento del trabajador |
| Crisis y Duelo #6 | `ola1.crisis_grief` | Retainer 25 UF o 60 UF sin traslapes; SLA de respuesta en menos de 24 horas hábiles (`platform.add_business_hours`); el proceso `crisis-sla` abre una incidencia `CRISIS_SLA_BREACH` |
| UnACh/CALA #3 | `ola1.institutional_unach_cala` | Contratos plan base $10.230.000/año o combo $15.947.031/año (incluye 8 casos RTW), en 12 cuotas |

**Interpretaciones tomadas en la Fase 4** (revisar si alguna no calza):

- Los umbrales de alerta del tamizaje son valores iniciales configurables.
- El plazo de 10 días de los protocolos se cuenta en días corridos.
- El bloque HoL lo responden solo colaboradores.
- La composición de cada bolsa se define por bolsa; no hay tope por código.
- Los créditos de bolsa se consumen con sesiones realizadas, cancelaciones tardías y no-shows.
- Las definiciones de SLA, CRAFT, crisis e IDOK de esta sección fueron reemplazadas por las cerradas el 7 de diciembre de 2026 (sección 10).

**Pendiente:** "Hijos de Pastores (#1)", que según el dossier del directorio va dentro del módulo pastoral.

## 10. Definiciones cerradas y ciclo de liquidación mensual (7 de diciembre de 2026)

Migración: `20261207000900_closed_rules_settlement_cycle`. Pruebas: `tests/db/closed-rules.test.ts` y `tests/unit/monthly-settlement.test.ts`.

### 10.1 Las 6 definiciones

| # | Definición | Dónde vive |
|---|---|---|
| 1 | SLA = 24 horas de reloj sin sábados, domingos ni feriados nacionales (viernes 17:00 → lunes 17:00). Sin feriados regionales | `platform.system_holidays` (editable por ADMIN, alcance `NACIONAL` o `BANCARIO`), `platform.add_business_hours` |
| 2 | CRAFT Familias: 8 sesiones grupales de 90 min. `CRAFT_GENERAL` $160.000 (2 × $80.000); `CRAFT_S6_PREFERENTE` $120.000 (2 × $60.000) con vínculo a un paciente con Plan S6 activo. Boleta exenta por cuota; el facilitador recibe su porcentaje de la Escalera de Mérito sobre lo recaudado | `ola1.craft` en la configuración, `clinical_core.craft_prices`, `craft_price_enrollment`, `billing.record_craft_settlement`, proceso `craft-settle` |
| 3 | Crisis y Duelo: retainer 25 UF con 2 contenciones; desde la 3ª, 12 UF con retainer o 15 UF on-demand; compleja o multisede 60 UF; `POR_COTIZAR` solo para despliegues a medida (varias semanas o traslado con viáticos) | `ola1.crisisGrief`, `clinical_core.crisis_tariffs`, `crisis_pricing` |
| 4 | Textos IDOK: `status = DRAFT_WORKING_COPY`, `instrument_version = v0.9-draft`, congelada en cada campaña | `org_anonymous.idok_item_texts` (inmutable), `idok_campaigns.instrument_version` |
| 5 | Cortes IDOK provisorios: VERDE 1,0–2,2; AMARILLO 2,3–3,3; ROJO ≥ 3,4. Se copian a `idok_campaigns.thresholds_json` con `calibration_status = PROVISIONAL`; la UI muestra "Cortes provisorios sujetos a calibración local (N >= 300)" hasta `CALIBRATED` | `idok42.bands` en la configuración; trigger `idok_campaign_snapshot` |
| 6 | Ciclo de liquidación mensual | Ver 10.2 |

### 10.2 Ciclo mensual (`clinical_core.monthly_settlements`)

Estados: `OPEN → CLOSED → NOTICE_SENT → INVOICE_RECEIVED → PAID_BATCH_1 | PAID_BATCH_2 | ROLLED_OVER`. Un trigger rechaza cualquier otra transición, congela los montos desde el cierre y bloquea las líneas incluidas.

- **Fórmula:** total = suma de boletas efectivamente recaudadas; descuento = total × (1 − tier); bruto = total − descuento; retención = bruto × tasa BHE del año de emisión (configurable por año, 16 % en 2027) o 0 para Sociedad de Profesionales; líquido = bruto − retención.
- **Cierre:** último día del mes a las 23:59 (hora de Chile). Antes del cierre, la liquidación del mes en curso es una vista previa `OPEN` que se recalcula cada 15 minutos.
- **Aviso:** día 2 a las 09:00, por correo y en la billetera, con la glosa obligatoria "Servicios profesionales de [Especialidad] prestados a Koinonos SpA durante [Mes Año] — Liquidación N° [ID]" (numeración desde 1001).
- **Carga del documento:** PDF o XML hasta 5 MB, con antivirus. La base exige receptor 78.432.617-9, monto bruto exacto, tipo de documento acorde al régimen (BHE o factura exenta) y emisor igual al RUT del profesional o de su sociedad. El XML se valida completo; en el PDF se busca el RUT del receptor y el monto en el texto y, si no aparecen, el documento queda en revisión de Finanzas.
- **Lote 1:** día 5 o el siguiente día hábil bancario, con documentos validados recibidos hasta las 18:00 del día 4, más los reprogramados de meses anteriores.
- **Lote 2:** día 10 o el siguiente día hábil bancario, con documentos recibidos del 5 al 9. Lo que quede sin documento validado pasa a `ROLLED_OVER` y se paga en el Lote 1 del mes siguiente.
- **Pantallas:** `/clinico/billetera` (liquidaciones, avisos y cuenta de pago cifrada), `/clinico/billetera/liquidaciones/[id]` (cálculo, glosa, calendario y carga) y `/admin/liquidaciones` (Finanzas: revisión manual, lotes y nómina CSV).
- **Procesos:** `settlement-cycle` cada 15 minutos y `craft-settle` cada hora.

### 10.3 Interpretaciones por validar con Finanzas

- Día hábil bancario: lunes a viernes sin feriados nacionales ni el feriado bancario del 31 de diciembre.
- "Multisede" = 2 o más sedes; una contención breve en 2 sedes se cobra como intervención compleja (60 UF).
- El tier es el nivel de mérito del profesional al momento del cierre.
- Las prestaciones retenidas (HELD) entran al mes en que se liberan.
- La tarifa preferente CRAFT se aplica cuando el profesional registra el vínculo con el paciente S6; la autoinscripción desde el portal usa la tarifa general. La tarifa queda fija tras la primera cuota pagada.
- El lote marca las liquidaciones como pagadas al generar la nómina. La nómina es un CSV genérico (separador `;`); falta el formato de carga del banco que se contrate.

## 11. Fase 5: pagos, facturación electrónica, panel ejecutivo y auditoría (8 de diciembre de 2026)

Migraciones `20261208000950_bci_pagos_gateway` y `20261208001000_payments_dte_audit`.

### 11.1 Pagos

| Medio | Uso | Confirmación |
|---|---|---|
| Webpay Plus | Planes de pago único y cuotas pagadas a mano | `commit` en el retorno; si falla, `status` |
| Oneclick Mall | Planes en cuotas (PAT): la tarjeta se inscribe una vez y el proceso `pat-charge` cobra cada cuota | Detalle de la tienda hija; un cargo con respuesta incierta se consulta antes de reintentar |
| Bci Pagos | Alternativa a Webpay para pago único (contrato BCI) | Hosted Checkout de Mastercard Gateway; el pago vale solo con `RETRIEVE ORDER` en `SUCCESS` y `CAPTURED` |
| Khipu | Transferencia simplificada, cualquier plan | Webhook con firma HMAC-SHA256 y ventana de 5 minutos, más lectura del pago en la API |

- La base decide: `billing.checkout_plan` valida montos (lista − descuento − abono D0 = neto = suma de cuotas), rechaza Webpay o Bci Pagos con más de una cuota y cancela el checkout anterior sin pagar del mismo paciente.
- `billing.payment_settle` exige el monto exacto. Si la pasarela informa otro monto, abre `PAYMENT_AMOUNT_MISMATCH` y no marca el pago. Con la primera cuota pagada, el plan pasa a `ACTIVE` con su vigencia.
- Cuota PAT rechazada: reintentos el día 1, 3 y 7 después del vencimiento (10:00 Chile). Cada cargo consume un reintento. Agotados, `PAT_RETRIES_EXHAUSTED` (una sola incidencia por cuota).
- `billing.payment_claim` reserva el cargo 10 minutos para que el portal y el proceso programado no cobren dos veces la misma cuota.
- Devolución (Finanzas): primero en la pasarela, después `billing.payment_refund`, que encola una nota de crédito 61 proporcional por cada documento del pago (CodRef 1 si es total, 3 si es parcial). Khipu no tiene devolución por API: se transfiere fuera de la plataforma.
- Los retornos de las pasarelas responden con una página intermedia que lleva al portal, porque la cookie de sesión es `SameSite=Strict` y el navegador no la envía en una redirección iniciada por otro sitio.

### 11.2 Nómina BCI

`/api/admin/liquidaciones/lotes/[id]/nomina` entrega el Excel de "Pago de Nóminas en Línea" con 13 columnas (cuenta de cargo, cuenta y banco de destino con código CMF, RUT y dígito, nombre, monto, folio del documento validado, número de liquidación como orden de compra, tipo de pago `OTR`, glosa, correo y nombre de inscripción). `?formato=csv` mantiene el CSV genérico. El banco del profesional se elige de la lista de bancos con código CMF. La plantilla viene de una fuente secundaria: se valida con el ejecutivo BCI antes del primer lote real.

### 11.3 Facturación electrónica

- Emisores: Koinonos SpA (boleta exenta 41, factura afecta 33, nota de crédito 61) y la Fundación (factura exenta 34, nota de crédito 61). La base rechaza un CAF de un tipo que el emisor no emite y rangos que se solapan.
- El CAF se guarda cifrado (AES-256-GCM, contexto ligado a emisor y tipo). `dte-dispatch` asigna el folio con candado, firma el TED con la llave del CAF (RSA-SHA1 sobre ISO-8859-1), arma el XML y lo guarda una vez con su SHA-256. El proveedor DTE agrega la firma XMLDSig con el certificado de la empresa y lo envía al SII.
- Contingencia: si el proveedor o el SII no responden, el documento queda en `CONTINGENCY` y se reintenta a los 5, 10, 20, 40 minutos y así hasta 6 horas; al octavo intento se abre `DTE_CONTINGENCY`. Un rechazo abre `DTE_REJECTED`. Un documento aceptado no cambia de estado.
- Sin folios: `CAF_EXHAUSTED` (una incidencia por emisor y tipo) y el documento sigue en cola. Bajo el 15 %: `CAF_LOW_STOCK`.
- Factura B2B desde `/admin/tributario`: en la 33 el total se desglosa en neto y 19 % de IVA; en la 34 todo es exento. La factura ciega pastoral toma su glosa de la bolsa PAE ("Bolsa Institucional Anónima N° …") y no lleva nombres.
- F29 en borrador por emisor: débito IVA, crédito de compras (íntegro si es de uso afecto, proporcional según ventas afectas y exentas del año si es de uso común, Art. 23 N° 3 DL 825), remanente, retenciones de honorarios y PPM 0,125 %. Se presenta en el sitio del SII.

### 11.4 Panel ejecutivo (`/admin/panel`)

Finanzas y Administración. MRR de planes en cuotas, recaudación del mes por medio de pago, churn PAT (planes que agotaron reintentos sobre los activos), ocupación por especialidad, cupos de Psiquiatría IJ con alerta al 85 %, NPS por segmento y sesiones por estado. Flujo de caja a 6 meses: cuotas por cobrar, pago a profesionales con la participación efectiva del último mes liquidado, retención BHE del año, PPM, F29 en borrador, liquidaciones pendientes y reserva IDPC 12,5 % sobre el margen bruto (cota superior, sin gastos de operación).

### 11.5 Centro de auditoría (`/admin/auditoria`)

Auditor y Super Admin. Verifica la cadena WORM al abrir la página y descarga 4 paquetes ZIP (Sanitaria, Educacional, Tributaria, Privacidad). Cada paquete trae un CSV por conjunto de datos, la verificación de la cadena y un `manifest.json` con el SHA-256 de cada archivo. Los conjuntos salen de `audit_core.export_dataset` y no contienen notas clínicas, nombres ni RUT. Cada descarga queda en la bitácora con el hash del ZIP.

### 11.6 Correcciones encontradas por las pruebas de Fase 5

- `checkout_plan` devolvía el monto en lugar del id del primer pago.
- Un cargo PAT rechazado consumía todos los reintentos vencidos de una vez y repetía la incidencia.
- El panel filtraba el financiamiento institucional con valores que no existen en el enum.
- `craft_update_enrollment` (Fase 4) comparaba la fecha de inscripción en UTC: entre las 21:00 y las 24:00 de Chile rechazaba cualquier fecha de ingreso a tratamiento.

### 11.7 Por confirmar

- Credenciales de producción de Transbank (Webpay Plus y Oneclick Mall con tienda hija), Khipu y Bci Pagos (host, comercio y clave de API).
- Cuenta corriente BCI de cargo y validación de la plantilla de nómina con el ejecutivo.
- RUT, giro, código de actividad, dirección y comuna de la Fundación; proveedor DTE y su certificado; CAF de cada tipo.
- Tasa de PPM y vigencia de la tasa transitoria de IDPC Pro Pyme para 2027, con el contador.

## 12. Integración de los ecosistemas educación y laboral (desde el 9 de diciembre de 2026)

Plan en 5 pasos aprobado por Rodrigo: (1) escenario de prueba, (2) puerta de entrada por institución y origen visible en la ficha, (3) retorno de estado al colegio y al empleador con consentimiento, (4) panel de institución dual (estudiantes y trabajadores) y (5) de IDOK-42 a la acción.

### 12.1 Paso 1: escenario de prueba

`scripts/seed-demo-instituciones.mjs` corre en cada publicación del entorno de pruebas, después de `seed-demo-casos.mjs`, y es idempotente por institución (busca su `access_slug`). Crea:

- **Colegio Los Aromos (demo)** (`colegio-los-aromos-demo`, RBD 99901-1, 420 estudiantes, SEP) con la cuenta `coordinador-colegio@demo` (SCHOOL_COORD): tamizaje de 8 cursos (uno de 3 estudiantes, que el reporte suprime), 2 estudiantes en CICO, 2 protocolos (uno abierto, uno cerrado), 2 códigos Fast-Track (uno usado por la familia de Martina Castillo, caso de práctica), una capacitación y la carpeta SEP del mes anterior.
- **Constructora Cordillera (demo)** (`constructora-cordillera-demo`) con la cuenta `rrhh-empresa@demo` (ORG_CLIENT_ADMIN): IDOK-42 cerrada con 24 respuestas en 4 unidades (Bodega, con 3, se fusiona en Obra y terreno) y otra en curso; bolsa institucional N° 101 (46 créditos, 13 usados); Retorno al Trabajo de Ignacio Herrera (caso de práctica) con consentimiento para informar al empleador; retainer de crisis 25 UF con una contención cerrada.
- Enciende las 4 flags de Ola 1 en la base de pruebas (`platform.system_feature_flags`). La configuración por defecto sigue apagada para producción.

Ambas cuentas aparecen en `/presentacion`. Se verificó con el rol `koinonos_app` que la coordinadora y RR.HH. ven solo agregados de su institución y ningún paciente.

### 12.2 Paso 2: puerta de entrada por institución y origen en la ficha

Migración `20261209001500_institution_entry`. Pruebas: `tests/db/institutions.test.ts` y `tests/unit/institutions.test.ts`.

- **Enlace de convenio** `/c/<access_slug>` (página pública): `platform.public_org_by_slug()` entrega solo nombre y tipo de una institución activa. El botón lleva a `/triaje?institucion=<slug>`; el servidor vuelve a validar la institución al guardar el triaje y fija el canal según su tipo (colegio → `COLEGIO_ADVENTISTA`, Unión Chilena → `CONVENIO_UNION`, el resto → `CONVENIO_INSTITUCION`). Un enlace desconocido se guarda como acceso libre.
- **Origen del triaje**: columna `clinical_core.triage_sessions.origin_org_id`. El trigger `triage_set_origin` descarta instituciones inactivas y, si se canjeó un código Fast-Track, pone como origen al colegio emisor. La migración completa el origen de los triajes anteriores con código canjeado.
- **"Cómo llegó" en la ficha**: `clinical_core.patient_origins()` (solo quien puede leer la ficha) reúne enlace de convenio, Fast-Track, bolsa (solo su número, sin la institución que la financia) y Retorno al Trabajo con su estado de consentimiento.
- **Enlaces para compartir**: `platform.my_org_links()` devuelve a cada coordinador o administrador de cliente solo el enlace de su institución (todos para la administración). Se muestran en `/institucional` y en el resumen del colegio.
- La institución no recibe nada de esto: ninguna función le devuelve triajes, pacientes ni orígenes.

### 12.3 Retorno de estado a la institución (paso 3, migración 1600)

- El paciente adulto, o el representante legal del menor, autoriza desde el portal ("Avisar a tu institución") que el colegio o el empleador por el que llegó vea su estado. Se autoriza por institución y se retira cuando quiera (`clinical_core.institution_status_shares`, `set_status_share`). Solo se ofrecen instituciones vinculadas a la ficha: origen del triaje, convenio de la ficha o empleador de Retorno al Trabajo.
- La institución ve nombre y uno de tres estados (`patient_share_status`): **Alta** (sin episodio abierto ni hora futura, con episodio cerrado o último plan terminado), **En atención** (al menos una sesión realizada) u **Hora agendada** (hora futura). Nunca fechas, profesional ni contenido clínico. Sin autorización vigente no ve a nadie, ni siquiera un conteo.
- Coordinación del colegio la ve en la portada del colegio; RR.HH., en Organizaciones (`institution_status_view`, solo su institución). El equipo tratante ve en "Cómo llegó" a quién se informa.
- Autorizar, retirar y cada consulta de la institución quedan en la bitácora de auditoría.

### 12.4 Panel de institución dual (paso 4, migración 1700)

- `platform.organizations.parent_org_id`: un colegio puede depender de un sostenedor (por ejemplo, una fundación educacional). Un solo nivel (trigger `org_parent_one_level`).
- La administración del sostenedor (ORG_CLIENT_ADMIN de esa organización) o ADMIN abre `/institucional/red/<id>`:
  - **Estudiantes**: por colegio, `education.network_schools` entrega solo cifras: último corte de tamizaje sumado sobre todo el colegio (se omite con menos de 5 respuestas), protocolos en curso y vencidos, estudiantes en CICO y códigos Fast-Track del año. La alerta usa la misma regla que el portal del colegio. Sin cursos, estudiantes ni textos.
  - **Trabajadores**: lo que el sostenedor ya ve como cliente (IDOK-42, bolsas, crisis y cantidad de estados de atención autorizados), resumido con enlaces al detalle.
- El sostenedor no ve el estado de atención de estudiantes: ese retorno es solo para el colegio que la familia autorizó (§12.3).
- Seed de staging: Fundación Educacional Cordillera (demo), con Colegio Los Aromos y Colegio Valle Verde, cuenta `sostenedor@demo`.

### 12.5 IDOK-42 sugiere acciones del catálogo (paso 5)

- `src/modules/org-idok/domain/suggestions.ts`: reglas puras y provisorias. Bloque en rojo → acción principal: Agotamiento → difundir la bolsa vigente (o contratarla) y Retorno al Trabajo; AWS-12 → taller de carga y diseño del trabajo; HoL-8 → taller de liderazgo humilde; Rumor/Ley Karin → revisión de clima y protocolo, y Crisis y Duelo solo si hubo un evento crítico; rama pastoral → bolsa PAE pastoral. Solo amarillo → una charla preventiva y repetir la encuesta en 6 meses.
- Usa solo los grupos que el reporte ya muestra (k ≥ 5) y no sugiere programas con su interruptor apagado. Precios desde `ola1` del config; los talleres quedan "a cotizar".
- Se muestra en la página de la encuesta (`Acciones sugeridas`), para RR.HH., el sostenedor y ADMIN.
