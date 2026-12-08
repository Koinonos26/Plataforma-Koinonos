/**
 * KOINONOS — "Propósito Compartido"
 * Configuración central de negocio.
 *
 * Este archivo es el ÚNICO lugar donde se definen tarifas, repartos, cupos,
 * plazos y reglas paramétricas. La lógica de dominio (src/modules/**) nunca
 * debe contener cifras "mágicas": siempre las lee desde aquí.
 *
 * Jerarquía de resolución (de menor a mayor prioridad):
 *   1. Valores de este archivo (versionados en git, revisados en PR).
 *   2. Tabla `platform.system_feature_flags` / `platform.system_parameters`
 *      (editables por el rol SUPER_ADMIN desde el panel, auditados en audit_core).
 *
 * Regla para el ingeniero: si un valor cambia por decisión comercial
 * (precio, porcentaje, cupo), se cambia en la tabla de parámetros o aquí.
 * Si cambia por norma legal (plazo, retención), se cambia aquí con PR y
 * referencia a la norma en el comentario.
 *
 * Todos los montos están en pesos chilenos (CLP, enteros, sin decimales)
 * salvo que el nombre del campo termine en `Uf`.
 */

import { z } from "zod";

/* -------------------------------------------------------------------------- */
/* 1. Identidad visual                                                        */
/* -------------------------------------------------------------------------- */

export const brand = {
  name: "KOINONOS",
  tagline: "Propósito Compartido",
  /** Logotipo oficial completo (símbolo + KOINONOS + bajada): PDF, consentimientos, recetas, certificados, login. */
  logoPath: "/brand/koinonos-logo.jpeg",
  /** Solo el símbolo (dos personas entrelazadas): barra de navegación e íconos de la PWA. */
  symbolPath: "/brand/koinonos-symbol.png",
  colors: {
    primary: "#0C3352", // Azul Profundo Koinonos: autoridad y confianza
    secondary: "#1C8288", // Turquesa Clínico: salud, calma, acciones principales
    accent: "#DE863A", // Dorado Propósito: destacados y CTA de conversión
    background: "#F4F7FA",
    surface: "#FFFFFF",
    border: "#D0DCE5",
    tintSecondary: "#E8F4F5",
    tintAccent: "#FDF3E7",
  },
  fonts: { sans: "Inter", display: "Plus Jakarta Sans" },
} as const;

/* -------------------------------------------------------------------------- */
/* 2. Feature flags por defecto (la BD puede sobrescribirlos)                 */
/* -------------------------------------------------------------------------- */

export const featureFlagDefaults = {
  // Núcleo
  "core.triage": true,
  "core.patient_portal": true,
  "core.clinical_record": true,
  "core.telemedicine": true,
  "core.rom_automation": true,
  "core.ring_fencing_psychiatry_ij": true,
  "core.sma_group_mev": true,
  // B2B
  "b2b.education_mtss": true,
  "b2b.org_idok42": true,
  "b2b.pastoral_pae_blind_billing": true,
  // Ola 1 (apagados hasta lanzamiento)
  "ola1.craft_families": false, // #5
  "ola1.return_to_work_oms": false, // #4
  "ola1.crisis_grief": false, // #6
  "ola1.institutional_unach_cala": false, // #3
  // Ola 2 (reservado)
  "ola2.enabled": false,
  // Integraciones externas
  "integrations.claveunica": false,
  "integrations.fonasa_mle": false,
  "integrations.imed_medipass": false,
  "integrations.lme_licencias": false,
  "integrations.whatsapp": true,
  "payments.webpay_plus": true,
  "payments.oneclick": true,
  "payments.khipu": true,
  /** Bci Pagos (Mastercard Gateway): se ofrece solo si además hay credenciales BCIPAGOS_*. */
  "payments.bci_pagos": true,
  "billing.sii_dte": true,
  // Especialistas
  "specialists.phantom_equity": false,
} as const satisfies Record<string, boolean>;

export type FeatureFlagKey = keyof typeof featureFlagDefaults;

/* -------------------------------------------------------------------------- */
/* 3. Catálogo de planes (Portal A: "Dos Caminos de Acceso")                  */
/* -------------------------------------------------------------------------- */

/** Tipos de prestación que componen un plan. */
export type ServiceKind =
  | "PSYCHOTHERAPY"
  | "PSYCHIATRY"
  | "PSYCHIATRY_IJ"
  | "MEV_INDIVIDUAL"
  | "MEV_GROUP_SMA"
  | "PSYCHOMETRY"
  | "COUPLE_THERAPY"
  | "EXPLORATORY";

export type HealthInsurance = "FONASA" | "ISAPRE" | "ANY";

/**
 * Valor de lista por sesión (CLP). Confirmado por Rodrigo (catálogo V2,
 * 07-12-2026) y coherente con el Dossier Especialistas V2: a 68 % y con 12,5 %
 * de descuento el especialista recibe $29.750 / $59.500 / $35.700.
 * Psicometría, terapia vincular y SMA se valorizan a lista como su especialidad.
 */
export const sessionListPriceClp = {
  EXPLORATORY: 50_000,
  PSYCHOTHERAPY: 50_000,
  PSYCHOMETRY: 50_000,
  COUPLE_THERAPY: 50_000,
  PSYCHIATRY: 100_000,
  PSYCHIATRY_IJ: 100_000,
  MEV_INDIVIDUAL: 60_000,
  MEV_GROUP_SMA: 60_000,
} as const satisfies Record<ServiceKind, number>;

export interface PlanDefinition {
  code: string;
  name: string;
  insurance: HealthInsurance;
  /** Sesiones por tipo de prestación (lo que la agenda descuenta del plan). */
  composition: Partial<Record<ServiceKind, number>>;
  /**
   * Valor de la boleta exenta (tipo 41) por sesión de cada tipo. La suma de
   * todas las boletas del plan es exactamente `priceClp` (reembolso Isapre).
   */
  boletaUnitClp: Partial<Record<ServiceKind, number>>;
  /**
   * Composición alternativa que el paciente puede elegir, con sus boletas.
   * También suma exactamente `priceClp`.
   */
  alternative?: {
    label: string;
    composition: Partial<Record<ServiceKind, number>>;
    boletaUnitClp: Partial<Record<ServiceKind, number>>;
  };
  /**
   * Créditos pagados que definen el valor lista, cuando difieren de las
   * sesiones ejecutadas. S1 y S3 pagan 2 créditos MEV que se ejecutan como
   * 1 MEV individual + 2 seguimientos grupales SMA sin costo extra.
   */
  creditComposition?: Partial<Record<ServiceKind, number>>;
  /** Precio final del plan en CLP. */
  priceClp: number;
  /** Número de cuotas PAT (1 = pago único Webpay). Ver installmentAmounts(). */
  installments: 1 | 2 | 3;
  /** Días para usar las sesiones desde la contratación. */
  validityDays: number;
  /** Si true, todo el MEV debe ser individual (nunca grupal). */
  mevIndividualOnly?: boolean;
  /** Pre-requisito: sesiones de psicometría antes de psiquiatría. */
  requiresPsychometrySessionsBeforePsychiatry?: number;
  description: string;
}

/**
 * Catálogo clínico V2 (fuente: tabla maestra enviada por Rodrigo el 07-12-2026).
 * Valor lista, descuento y cuotas se calculan con listPriceClp(),
 * discountPct() e installmentAmounts(); las pruebas verifican que coincidan
 * con la tabla al peso.
 */
export const plans = {
  D0: {
    code: "D0",
    name: "Puerta D0: Primera Sesión Exploratoria",
    insurance: "ANY",
    composition: { EXPLORATORY: 1 },
    boletaUnitClp: { EXPLORATORY: 39_000 },
    priceClp: 39_000,
    installments: 1,
    validityDays: 14,
    description: "Puerta de entrada sin amarre para Fonasa, Isapre, pareja o adicciones. 100% abonable a cualquier plan dentro de 14 días.",
  },
  D1: {
    code: "D1",
    name: "Diagnóstico Integral 360° (Ruta MEV)",
    insurance: "ISAPRE",
    composition: { PSYCHOTHERAPY: 2, MEV_INDIVIDUAL: 1 },
    boletaUnitClp: { PSYCHOTHERAPY: 43_750, MEV_INDIVIDUAL: 52_500 },
    priceClp: 140_000,
    installments: 1,
    validityDays: 45,
    description: "1 evaluación psicológica + 1 consulta MEV individual + 1 devolución de plan.",
  },
  D2: {
    code: "D2",
    name: "Diagnóstico Clínico / Patología Dual (Ruta Psiquiatría)",
    insurance: "ISAPRE",
    composition: { PSYCHOTHERAPY: 2, PSYCHIATRY: 1 },
    boletaUnitClp: { PSYCHOTHERAPY: 45_000, PSYCHIATRY: 90_000 },
    priceClp: 180_000,
    installments: 1,
    validityDays: 45,
    description: "1 evaluación psicológica + 1 consulta psiquiátrica + 1 devolución clínica. Ruta individual protegida en casos VIF.",
  },
  FONASA: {
    code: "FONASA",
    name: "Plan Comunidad Fonasa / Accesible",
    insurance: "FONASA",
    composition: { PSYCHOTHERAPY: 6, MEV_GROUP_SMA: 2 },
    boletaUnitClp: { PSYCHOTHERAPY: 42_500, MEV_GROUP_SMA: 27_500 },
    priceClp: 310_000,
    installments: 3,
    validityDays: 120,
    description: "6 psicoterapias individuales + 2 consultas médicas grupales MEV (SMILES/Sueño).",
  },
  S1: {
    code: "S1",
    name: "Suscripción Salud Integral 360°",
    insurance: "ISAPRE",
    composition: { PSYCHOTHERAPY: 7, PSYCHIATRY: 1, MEV_INDIVIDUAL: 1, MEV_GROUP_SMA: 2 },
    boletaUnitClp: { PSYCHOTHERAPY: 42_500, PSYCHIATRY: 85_000, MEV_INDIVIDUAL: 51_000, MEV_GROUP_SMA: 25_500 },
    alternative: {
      label: "2 consultas MEV individuales en lugar de 1 individual + 2 grupales",
      composition: { PSYCHOTHERAPY: 7, PSYCHIATRY: 1, MEV_INDIVIDUAL: 2 },
      boletaUnitClp: { PSYCHOTHERAPY: 42_500, PSYCHIATRY: 85_000, MEV_INDIVIDUAL: 51_000 },
    },
    creditComposition: { PSYCHOTHERAPY: 7, PSYCHIATRY: 1, MEV_INDIVIDUAL: 2 },
    priceClp: 484_500,
    installments: 3,
    validityDays: 120,
    description: "10 sesiones base: 7 psicoterapias + 1 psiquiatría + 2 créditos MEV (1 MEV individual + 2 seguimientos grupales SMA).",
  },
  S2: {
    code: "S2",
    name: "Suscripción Salud Mental Intensiva",
    insurance: "ISAPRE",
    composition: { PSYCHOTHERAPY: 8, PSYCHIATRY: 2 },
    boletaUnitClp: { PSYCHOTHERAPY: 42_500, PSYCHIATRY: 85_000 },
    priceClp: 510_000,
    installments: 3,
    validityDays: 120,
    description: "2 sesiones de evaluación especializada + 6 psicoterapias + 2 controles psiquiátricos (ingreso y ajuste a los 30–45 días). Ruta individual protegida en casos VIF.",
  },
  S3: {
    code: "S3",
    name: "Suscripción Mente y Estilo de Vida",
    insurance: "ISAPRE",
    composition: { PSYCHOTHERAPY: 8, MEV_INDIVIDUAL: 1, MEV_GROUP_SMA: 2 },
    boletaUnitClp: { PSYCHOTHERAPY: 42_500, MEV_INDIVIDUAL: 51_000, MEV_GROUP_SMA: 25_500 },
    alternative: {
      label: "2 consultas MEV individuales en lugar de 1 individual + 2 grupales",
      composition: { PSYCHOTHERAPY: 8, MEV_INDIVIDUAL: 2 },
      boletaUnitClp: { PSYCHOTHERAPY: 42_500, MEV_INDIVIDUAL: 51_000 },
    },
    creditComposition: { PSYCHOTHERAPY: 8, MEV_INDIVIDUAL: 2 },
    priceClp: 442_000,
    installments: 3,
    validityDays: 120,
    description: "10 sesiones base: 8 psicoterapias + 2 créditos MEV (1 MEV individual + 2 seguimientos grupales SMA).",
  },
  S4: {
    code: "S4",
    name: "Programa Vínculos: Pareja y Familia",
    insurance: "ISAPRE",
    composition: { COUPLE_THERAPY: 7, MEV_INDIVIDUAL: 1 },
    boletaUnitClp: { COUPLE_THERAPY: 44_000, MEV_INDIVIDUAL: 52_800 },
    priceClp: 360_800,
    installments: 2,
    validityDays: 120, // vigencia de 90 a 120 días; duración clínica 2 meses
    description: "2 evaluaciones vinculares + 5 terapias relacionales/sexuales + 1 consulta MEV individual. Bloqueado por el triaje ante VIF activa (q5).",
  },
  S5: {
    code: "S5",
    name: "Pack Psicodiagnóstico y Neurodivergencia (TEA / TDAH)",
    insurance: "ISAPRE",
    composition: { PSYCHOMETRY: 4, PSYCHIATRY: 1 },
    boletaUnitClp: { PSYCHOMETRY: 45_000, PSYCHIATRY: 90_000 },
    priceClp: 270_000,
    installments: 1,
    validityDays: 60,
    requiresPsychometrySessionsBeforePsychiatry: 4,
    description: "Anamnesis + 2 sesiones de pruebas (WISC-V/ADOS-2/WAIS-IV) + informe y devolución + 1 confirmación diagnóstica psiquiátrica.",
  },
  S6: {
    code: "S6",
    name: "Programa Libertad: Adicciones y Patología Dual",
    insurance: "ISAPRE",
    composition: { PSYCHOTHERAPY: 6, PSYCHIATRY: 2, MEV_INDIVIDUAL: 2 },
    boletaUnitClp: { PSYCHOTHERAPY: 42_500, PSYCHIATRY: 85_000, MEV_INDIVIDUAL: 51_000 },
    priceClp: 527_000,
    installments: 3,
    validityDays: 120,
    mevIndividualOnly: true,
    description: "10 sesiones 100% individuales: 6 psicoterapias en adicciones + 2 psiquiatrías en patología dual + 2 MEV individuales. Sin SMA por privacidad.",
  },
} as const satisfies Record<string, PlanDefinition>;

export type PlanCode = keyof typeof plans;

type Composition = Partial<Record<ServiceKind, number>>;

function sumOver(c: Composition, unit: Partial<Record<ServiceKind, number>>): number {
  return (Object.entries(c) as [ServiceKind, number][]).reduce((acc, [k, n]) => acc + n * (unit[k] ?? 0), 0);
}

/** Valor lista del plan: créditos pagados × valor lista de cada tipo (D0 = 1 psicología a lista). */
export function listPriceClp(plan: PlanCode): number {
  const p: PlanDefinition = plans[plan];
  return sumOver(p.creditComposition ?? p.composition, sessionListPriceClp);
}

/** Créditos pagados del plan (S1 y S3: 10, aunque se ejecutan 11 instancias). */
export function paidCreditCount(plan: PlanCode): number {
  const p: PlanDefinition = plans[plan];
  return Object.values(p.creditComposition ?? p.composition).reduce((a, b) => a + (b ?? 0), 0);
}

/** Descuento sobre lista, en %, redondeado a 1 decimal (como en la tabla maestra). */
export function discountPct(plan: PlanCode): number {
  return Math.round((1 - plans[plan].priceClp / listPriceClp(plan)) * 1000) / 10;
}

/** Suma de las boletas exentas del plan (debe ser igual al precio). */
export function boletasTotalClp(plan: PlanCode, useAlternative = false): number {
  const p: PlanDefinition = plans[plan];
  const src = useAlternative && p.alternative ? p.alternative : p;
  return sumOver(src.composition, src.boletaUnitClp);
}

/** Sesiones totales (instancias clínicas) del plan. */
export function sessionCount(plan: PlanCode): number {
  return Object.values(plans[plan].composition as Composition).reduce((a, b) => a + (b ?? 0), 0);
}

/** Reglas de la Puerta D0 y transición a suscripción. */
export const d0Policy = {
  creditWindowDays: 14, // D0 se abona 100% si se contrata plan dentro de este plazo
  creditAmountClp: plans.D0.priceClp,
  subscriptionTransitionDay: 21, // Día 21: oferta 1 clic D0/D1/D2 → plan trimestral
  transitionEligiblePlans: ["D0", "D1", "D2"] as const,
} as const;

/* -------------------------------------------------------------------------- */
/* 4. Triaje digital determinista v2 (adultos 19 preguntas base, NNA)         */
/* -------------------------------------------------------------------------- */

/**
 * Tamizaje v2 (doc "Tamizaje KOINONOS v2", 08-12-2026). Rodrigo aprobó el
 * largo de 19 preguntas base (hasta 23 con las condicionales). Los puntos de
 * corte son los publicados por cada instrumento; los marcados PROVISIONAL
 * esperan validación local o decisión clínica.
 */
export const triage = {
  itemCount: 19,
  maxItemCount: 23,
  estimatedMinutes: 6,
  /** Orden estricto de evaluación: el primer bloqueo vital corta la ejecución. */
  evaluationOrder: ["A", "B", "B2", "C", "D", "E"] as const,
  phq4: { min: 0, max: 12, bands: { normal: [0, 2], mild: [3, 5], moderate: [6, 8], severe: [9, 12] }, subscalePositive: 3 },
  /** AUDIT-C: se usa 4 o más para todas las personas (corte más sensible; evita preguntar sexo registral). */
  auditC: { positive: 4 },
  /** PSC-17 para padres (Jellinek & Murphy). */
  psc17: { internalizing: 5, attention: 7, externalizing: 7, total: 15, minAge: 4 },
  /** PSC-17-Y: PROVISIONAL, mismos cortes que la versión para padres hasta fijarlos con Piqueras et al. (2021). */
  psc17y: { internalizing: 5, attention: 7, externalizing: 7, total: 15, calibration: "PROVISIONAL" as const },
  /** CRAFFT 2.1: 1 = riesgo medio; 2 o más = riesgo alto (manual 2021). */
  crafft: { medium: 1, high: 2 },
  /** Edades de la parte que responde el niño, niña o adolescente. */
  youth: { asqMinAge: 10, selfReportMinAge: 12 },
  emergencyLines: [
    { label: "Línea de Prevención del Suicidio", dial: "*4141" },
    { label: "Salud Responde", dial: "600 360 7777" },
  ],
  rules: {
    /** ASQ pregunta 5, percepciones inusuales o abstinencia → bloqueo vital. */
    vitalBlockItems: ["asq.acuteNow", "psychosis", "withdrawal"],
    /** ASQ 1–4 con algún sí (o autolesión informada por el cuidador) → revisión de seguridad antes de agendar. */
    safetyReviewItems: ["asq", "selfHarmReport"],
    /** Violencia física o sexual, o medida cautelar → ruta protegida sin S4. */
    vifBlockedPlans: ["S4"] as const,
    vifRecommendedPlans: ["S2", "D2"] as const,
    addictionPlan: "S6" as const,
    psychometryPlan: "S5" as const,
  },
} as const;

/* -------------------------------------------------------------------------- */
/* 5. Monitoreo de resultados (ROM)                                           */
/* -------------------------------------------------------------------------- */

export const rom = {
  instruments: ["PHQ9", "GAD7", "BAT12"] as const,
  /** Sesiones en que se aplica la medición. */
  sessions: [1, 5, 9] as const,
  sendHoursBefore: 24,
  earlyWarning: {
    /** Deterioro: aumento ≥ 4 puntos en PHQ-9 o GAD-7 en la sesión 5. */
    worseningDeltaPoints: 4,
    evaluatedAtSession: 5,
    /** Ítem 9 del PHQ-9 (ideación suicida) ≥ 1 dispara alerta siempre. */
    phq9Item9Threshold: 1,
    notify: ["TREATING_CLINICIAN", "MEDICAL_DIRECTOR"] as const,
  },
} as const;

/* -------------------------------------------------------------------------- */
/* 6. Agenda, Ring-Fencing Psiquiatría IJ y SMA                               */
/* -------------------------------------------------------------------------- */

export const ringFencingPsychiatryIJ = {
  monthlyCapacity: 40,
  partitions: {
    SCHOOL_T3: 12, // Derivación escolar Tramo 3
    INTERNAL_REF: 20, // Derivación interna (exige ≥2 sesiones psicológicas + resumen)
    FOLLOWUP: 8, // Controles
  },
  internalReferralMinPsychSessions: 2,
  internalReferralRequiresSummary: true,
  /**
   * Válvula de desborde (confirmada por Rodrigo, 07-12-2026): al llegar a este %
   * de ocupación total (34 de 40), una partición llena puede usar cupos libres
   * de otra; la reserva queda como OVERFLOW y el total nunca supera la capacidad.
   */
  overflowThresholdPct: 85, // = 34 cupos
  publicVisible: false,
} as const;

export const groupMedicalVisitSMA = {
  minPatients: 6,
  maxPatients: 8,
  durationMinutes: 60,
  minutesPerPatient: 4,
} as const;

export const scheduling = {
  modalities: ["ONLINE", "FLEX_BOX_SANTIAGO", "SMA_GROUP"] as const,
  noShow: {
    lateCancellationHours: 24, // Cancelación con menos de 24 h = inasistencia
    waitMinutesBeforeMarking: 15,
    specialistPaidInFull: true,
  },
  /**
   * Duración de cada atención en minutos, para dividir los bloques de
   * disponibilidad en horas reservables. [SUPUESTO: valores habituales; ajustar con el equipo clínico.]
   */
  sessionMinutes: {
    EXPLORATORY: 50,
    PSYCHOTHERAPY: 50,
    COUPLE_THERAPY: 60,
    PSYCHOMETRY: 90,
    PSYCHIATRY: 40,
    PSYCHIATRY_IJ: 45,
    MEV_INDIVIDUAL: 40,
    MEV_GROUP_SMA: 60,
  } as Record<ServiceKind, number>,
  /** Horas mínimas de anticipación para que el paciente reserve. */
  minLeadHours: 2,
  /** Días hacia adelante que el paciente ve en la agenda. */
  bookingHorizonDays: 30,
  /** El profesional puede iniciar la atención hasta 15 min antes. */
  startEarlyMinutes: 15,
} as const;

/* -------------------------------------------------------------------------- */
/* 6b. Telemedicina (Norma Técnica 237 / Sello CENS)                           */
/* -------------------------------------------------------------------------- */

export const telemedicine = {
  /** Ventana para entrar a la sala: desde 10 min antes hasta 15 min después del término. */
  joinOpensMinutesBefore: 10,
  joinClosesMinutesAfter: 15,
  tokenTtlMinutes: 90,
  /** Grabación desactivada; solo se habilitaría con consentimiento explícito y flag. */
  recordingEnabled: false,
  /** Prueba pre-sala: umbrales para recomendar video o solo audio (zonas rurales). */
  preflight: {
    minVideoDownKbps: 600,
    minAudioDownKbps: 64,
    maxRttMs: 600,
    testPayloadBytes: 400_000,
  },
  /** Respaldo automático a solo audio: muestras consecutivas de mala calidad. */
  audioFallback: {
    maxPacketLossPct: 8,
    minBitrateKbps: 250,
    maxRttMs: 800,
    consecutiveBadSamples: 3,
    sampleEverySeconds: 10,
  },
} as const;

/* -------------------------------------------------------------------------- */
/* 6c. Ficha clínica: recetas y certificados                                   */
/* -------------------------------------------------------------------------- */

export const clinicalRecord = {
  /**
   * Vigencia de recetas (regla aprobada por la dirección, 07-12-2026).
   * RETAINED (receta retenida) y CHEQUE (receta cheque): 30 días fijos, aviso
   * automático al paciente el día 25 y firma electrónica avanzada (FEA) obligatoria.
   * SIMPLE: 30 días por defecto; el médico puede elegir 60, 90 o 180 días, o marcar
   * tratamiento permanente (sin fecha de término).
   */
  prescriptionValidity: {
    fixedDays: { RETAINED: 30, CHEQUE: 30 },
    simpleDefaultDays: 30,
    simpleOptionsDays: [30, 60, 90, 180] as const,
    simpleAllowsPermanent: true,
    expiryAlertDay: 25,
    feaRequiredFor: ["RETAINED", "CHEQUE"] as const,
  },
  prescriptionMaxItems: 6,
  noteMaxChars: 20_000,
  certificateKinds: ["ASISTENCIA", "REPOSO_INFORMATIVO", "INFORME_TRATAMIENTO"] as const,
  psychometricInstruments: ["ADOS-2", "WISC-V", "WAIS-IV", "PAI", "OTRO"] as const,
} as const;

/* -------------------------------------------------------------------------- */
/* 6d. Interoperabilidad FHIR (HL7 Chile Core-CL)                              */
/* -------------------------------------------------------------------------- */

/**
 * Identificadores y perfiles de la Guía de Implementación Core-CL (hl7.fhir.cl.clcore).
 * La validación con el HL7 FHIR Validator CLI contra ese paquete es compuerta
 * obligatoria antes de producción y de la certificación CENS (npm run fhir:validate).
 */
export const fhir = {
  coreClBase: "https://hl7chile.cl/fhir/ig/clcore",
  igPackage: "hl7.fhir.cl.clcore",
  /** Versión de la guía contra la que se valida (scripts/fhir-validate.sh). */
  igVersion: "1.9.4",
  /** Practitioner.identifier:rnpi (use official): número de Registro Nacional de Prestadores Individuales. */
  rnpiSystem: "https://rnpi.superdesalud.gob.cl",
  /** RUN nacional (slice run de Core-CL). */
  runSystem: "http://regcivil.cl/Validacion/RUN",
  identifierTypeSystem: "https://hl7chile.cl/fhir/ig/clcore/CodeSystem/CSTipoIdentificador",
  dniTypeSystem: "https://hl7chile.cl/fhir/ig/clcore/CodeSystem/CSCodigoDNI",
  countryCodeSystem: "urn:iso:std:iso:3166",
} as const;

/* -------------------------------------------------------------------------- */
/* 7. Retención del usuario (automatizaciones)                                */
/* -------------------------------------------------------------------------- */

export const patientRetention = {
  reminderHoursBefore: [48, 2] as const,
  inactivityAlertDays: 12,
  channels: ["WHATSAPP", "EMAIL"] as const,
  /**
   * Plantillas WhatsApp aprobadas (todas categoría UTILITY, texto transaccional).
   * Los textos exactos están en docs/plantillas-whatsapp.md. Si Meta reclasifica
   * una plantilla a MARKETING, se cambia aquí su categoría: el canal primario pasa
   * a correo + aviso in-app y WhatsApp queda solo para cuentas de alto riesgo.
   */
  whatsappTemplates: {
    recordatorio_48h: { category: "UTILITY", language: "es" },
    recordatorio_2h: { category: "UTILITY", language: "es" },
    alerta_rom_24h: { category: "UTILITY", language: "es" },
    inactividad_12d: { category: "UTILITY", language: "es" },
  } as Record<"recordatorio_48h" | "recordatorio_2h" | "alerta_rom_24h" | "inactividad_12d", { category: "UTILITY" | "MARKETING"; language: string }>,
  /**
   * Cuenta de alto riesgo (solo se usa si inactividad_12d pasa a MARKETING):
   * créditos pagados sin usar que vencen dentro de N días, o inactividad prolongada.
   */
  highRiskAccount: { creditsExpiringWithinDays: 30, inactiveDaysAtLeast: 24 },
  /** Reintentos de WhatsApp: máximo 2 (+5 y +15 min), solo 5xx o timeout sin wamid. */
  whatsappRetryDelaysMinutes: [5, 15] as const,
  dailyHabitCheckinSeconds: 15,
} as const;

/* -------------------------------------------------------------------------- */
/* 8. Especialistas: Escalera de Mérito y compensación                        */
/* -------------------------------------------------------------------------- */

export const specialistCompensation = {
  /**
   * Escalera de Mérito (Dossier Especialistas V2, Pilar 1).
   * El porcentaje se aplica sobre el valor íntegro de la boleta de la prestación
   * efectivamente cobrada (regla aprobada 07-12-2026): no se descuenta la comisión
   * de la pasarela ni su IVA, que absorbe Koinonos. El devengo es proporcional a las
   * cuotas recaudadas: una cuota PAT fallida o un contracargo retiene la liquidación
   * (estado HELD) hasta que se recupere.
   */
  meritLadder: [
    { level: "BASE", sharePct: 65, criteria: "Meses 1 a 3 (onboarding)" },
    { level: "SENIOR", sharePct: 68, criteria: "Desde el mes 4, con ≥85% de cierre de ciclos y revisión oportuna de ROM" },
    { level: "LEADER", sharePct: 70, criteria: "Lidera CRAFT (#5), Retorno al Trabajo (#4), Crisis y Duelo (#6) o ateneos de supervisión" },
  ] as const,
  baseLevelMonths: 3,
  seniorCycleClosureMinPct: 85,
  /** Retención de Boleta de Honorarios (Ley 21.133, calendario gradual). */
  bheRetentionPctByYear: { 2026: 15.25, 2027: 16, 2028: 17 } as Record<number, number>,
  /**
   * Ciclo mensual de liquidación (regla aprobada 07-12-2026). Horas de Chile.
   *  - Cierre: último día del mes, 23:59.
   *  - Aviso con desglose y glosa: día 2, 09:00.
   *  - Recepción de BHE/factura exenta para la Nómina 1: días 3 y 4, hasta las 18:00 del día 4.
   *  - Nómina 1: día 5 (o día hábil bancario siguiente).
   *  - Nómina 2 (rezagados, recibidos hasta el día 9): día 10 (o día hábil bancario siguiente).
   *  - Recibidos desde el día 10: Nómina 1 del mes siguiente.
   */
  monthlyCycle: {
    noticeDay: 2, noticeHour: 9,
    window1EndDay: 4, window1EndHour: 18,
    batch1Day: 5,
    window2LastDay: 9,
    batch2Day: 10,
    glosaTemplate: "Servicios profesionales de {especialidad} prestados a Koinonos SpA durante {mes} — Liquidación N° {id}",
  },
  /** Sociedad de Profesionales: sin retención; PPM aproximado informado en el dossier. */
  professionalSocietyRetentionPct: 0,
  professionalSocietyApproxPpmPct: 1,
  /** Pilar 3: fondo anual de permanencia. */
  retentionBonus: {
    ebitdaPct: 6,
    minContinuousMonths: 12,
    /** Calidad (regla aprobada): promedio score_specialist_0_10 ≥ 8,5 con ≥ 15 encuestas válidas en el año. */
    minSpecialistScoreAvg: 8.5,
    minValidRatingsPerYear: 15,
    /** Encuestas automáticas tras las sesiones 3 y 9 (envío y UI en Fase 5). */
    surveyAfterSessions: [3, 9] as const,
    payoutMonth: 12,
    amountClpByProfession: { PSYCHOLOGIST: 450_000, PSYCHIATRIST: 600_000, MEV_PHYSICIAN: 600_000 },
  },
  /** Pilar 4: escudo profesional. */
  trainingScholarshipClpPerYear: 250_000,
  malpracticeSubsidyClpPerYear: 180_000,
  /**
   * Phantom Equity (regla aprobada): pool virtual del 5 %. Cliff estricto: 0 % antes
   * del mes 24, 50 % en el mes 24 y 100 % en el mes 36, contados desde la firma del
   * Anexo de Participación Virtual. Para cobrar la distribución de un año hay que
   * estar activo al cierre del ejercicio. BAD_LEAVER pierde todo pago futuro no devengado.
   */
  phantomEquity: {
    poolPct: 5,
    vestingMonths: [24, 36] as const,
    vestingPctAtMilestones: [50, 100] as const,
    fiscalYearCloseMonth: 12,
    badLeaverReasons: ["FALTA_ETICA_GRAVE", "INFRACCION_LEY_20584", "DESVIO_PACIENTES"] as const,
    enabledByFlag: "specialists.phantom_equity" as FeatureFlagKey,
  },
} as const;

/* -------------------------------------------------------------------------- */
/* 9. Tributario (Chile)                                                      */
/* -------------------------------------------------------------------------- */

export const tax = {
  ivaPct: 19,
  /** PPM Régimen Pro Pyme. Verificar tasa vigente con contador cada año. */
  ppmPct: 0.125,
  /** IDPC Pro Pyme (tasa transitoria, Ley 21.755). Verificar vigencia anual. */
  idpcProPymePct: 12.5,
  /** Art. 23 N° 3 DL 825: crédito fiscal proporcional en ventas mixtas. */
  proportionalVatEnabled: true,
} as const;

export const dte = {
  types: {
    FACTURA_AFECTA: 33,
    FACTURA_EXENTA: 34,
    BOLETA_EXENTA: 41,
    NOTA_CREDITO: 61,
  },
  cafLowStockAlertPct: 15,
  issuers: {
    SPA: {
      key: "SPA",
      legalName: "Koinonos SpA",
      /** Receptor de las BHE y facturas exentas de los profesionales (regla aprobada 07-12-2026). */
      rut: "78.432.617-9",
      allowedDteTypes: [41, 33, 61] as const,
    },
    FOUNDATION: {
      key: "FOUNDATION",
      legalName: "Fundación Koinonos Educación y Bienestar",
      allowedDteTypes: [34, 61] as const,
    },
  },
  blindPastoralInvoiceTemplate: "Bolsa Institucional Anónima N° {bagNumber} — {credits} créditos ejecutados",
} as const;

/* -------------------------------------------------------------------------- */
/* 10. Pagos                                                                  */
/* -------------------------------------------------------------------------- */

export const payments = {
  gateways: ["WEBPAY_PLUS", "ONECLICK", "KHIPU", "BCI_PAGOS", "BANK_TRANSFER"] as const,
  /**
   * Comisión de pasarela B2C (neta, más IVA). Solo para proyecciones de tesorería:
   * la absorbe Koinonos y no se descuenta de la base de honorarios del especialista.
   */
  gatewayFeePct: 2.5,
  /** Provisión de deserción/morosidad PAT B2C. */
  patChurnProvisionPct: 6,
  singlePaymentPlans: ["D0", "D1", "D2", "S5"] as const,
  recurringRetryDays: [1, 3, 7] as const,
} as const;

/* -------------------------------------------------------------------------- */
/* 11. Privacidad, anonimato y conservación                                   */
/* -------------------------------------------------------------------------- */

export const privacy = {
  /** k-anonimato: ninguna unidad organizacional se reporta con n < k. */
  kAnonymityMin: 5,
  /** Ficha clínica: 15 años desde el último ingreso (Ley 20.584 / DS 41). */
  clinicalRecordRetentionYears: 15,
  /**
   * Asentimiento del menor: se exige a todo paciente menor de 18 años, además
   * de la firma del representante legal (confirmado por Rodrigo, 07-12-2026).
   */
  minorAssentRequiredUnderAge: 18,
  otpTtlSeconds: 300,
  otpMaxAttempts: 5,
} as const;

/* -------------------------------------------------------------------------- */
/* 12. Módulo Educacional (MTSS)                                              */
/* -------------------------------------------------------------------------- */

export const education = {
  targetSchools: 45,
  /**
   * Tarifas anuales por colegio (Flujo de Caja Tesorería V2). Se facturan en
   * 10 cuotas mensuales. El componente especialistas/ATE es exento (Fundación,
   * factura 34); la licencia SaaS es afecta 19 % (SpA, factura 33).
   * El 65 % de honorarios aplica solo al componente especialistas, nunca al SaaS.
   */
  annualPricingClp: {
    T2_SMALL: { specialistsExempt: 2_412_000, saasAffect: 1_350_000 },
    T2_STANDARD: { specialistsExempt: 3_870_000, saasAffect: 2_160_000 },
    T3_STANDARD: { specialistsExempt: 6_336_000, saasAffect: 2_112_000 },
  },
  billingInstallmentsPerYear: 10,
  b2bCollectionDays: 30,
  segmentThresholdStudents: 300, // < 300 = Pequeño; ≥ 300 = Estándar
  universalScreeningsPerYear: 2,
  protocols: [
    { code: "DEC_TEA", name: "Desregulación Emocional y Conductual / Ley TEA" },
    { code: "SUICIDAL_BEHAVIOR", name: "Conducta Suicida" },
    { code: "DIGITAL_VIOLENCE", name: "Violencia Digital" },
    { code: "ALCOHOL_DRUGS", name: "Alcohol y Drogas" },
  ] as const,
  /** Plazos legales que el gestor de protocolos vigila (en horas, corridas). */
  protocolDeadlinesHours: [24, 48, 240] as const,
  /** k-anonimato de los reportes al colegio: un grupo con menos respuestas no se muestra. */
  reportMinGroupSize: 5,
  /**
   * Alertas del tamizaje Dual-Factor por curso (porcentaje sobre respondentes).
   * Valores iniciales para validar con el equipo clínico.
   */
  screeningAlerts: {
    high: { troubledPct: 15, troubledPlusVulnerablePct: 30 },
    medium: { troubledPct: 10, internalizingPct: 15 },
  },
  /**
   * CICO: meta diaria (porcentaje de puntos de la tarjeta), proporción de días
   * que deben cumplirla y revisión a las ~6 semanas (30 días hábiles).
   */
  cico: { defaultGoalPct: 80, successDaysPct: 80, reviewAfterSchoolDays: 30, minDaysForDecision: 10 },
  /** Vigencia del código Fast-Track Tramo 3 para que la familia haga el triaje. */
  fastTrackCodeDays: 30,
} as const;

/* -------------------------------------------------------------------------- */
/* 13. Desarrollo Organizacional IDOK-42 y Pastoral                           */
/* -------------------------------------------------------------------------- */

/** Proyectos de Desarrollo Organizacional (afectos 19 % IVA). */
export const organizationalDevelopment = {
  tiers: {
    N1: { netPriceClp: 3_150_000, referenceUf: 75.9, specialistHoursBaseClp: 1_980_000 },
    N2: { netPriceClp: 6_160_000, referenceUf: 148.5, specialistHoursBaseClp: 4_576_000 },
  },
  /** Honorarios: 65 % sobre la base de horas de especialistas del proyecto. */
  specialistSharePct: 65,
} as const;

export const idok42 = {
  itemCount: 42,
  blocks: [
    { code: "BAT12", items: 12 },
    { code: "AWS12", items: 12 },
    { code: "HOL8", items: 8, collaboratorsOnly: true },
    { code: "RUMOR_KARIN", items: 5 },
    { code: "PASTORAL", items: 5, branched: true },
  ] as const,
  pastoralFields: 7,
  mandatoryPsychiatricScreening: false, // Directriz OMS 2022
  /**
   * Versión de los textos vigentes. Cada campaña congela la versión al crearse,
   * para que la carga de los textos oficiales no mezcle resultados históricos.
   */
  instrumentVersion: "v0.9-draft",
  textStatus: "DRAFT_WORKING_COPY" as "DRAFT_WORKING_COPY" | "OFFICIAL",
  /**
   * Cortes de lectura del promedio de riesgo (escala 1–5, ya orientado: más alto =
   * más riesgo). Se guardan como snapshot en cada campaña (thresholds_json).
   * PROVISIONAL hasta calibrarlos localmente con N ≥ 300.
   */
  bands: {
    calibrationStatus: "PROVISIONAL" as "PROVISIONAL" | "CALIBRATED",
    calibrationMinN: 300,
    cuts: [
      { band: "VERDE", min: 1.0, max: 2.2 },
      { band: "AMARILLO", min: 2.3, max: 3.3 },
      { band: "ROJO", min: 3.4, max: 5.0 },
    ],
    /** El promedio se redondea a un decimal antes de compararlo con los cortes. */
    decimals: 1,
  },
} as const;

/* -------------------------------------------------------------------------- */
/* 14. Ola 1                                                                  */
/* -------------------------------------------------------------------------- */

export const ola1 = {
  /** Valor UF de referencia usado en las propuestas (dic. 2026). El sistema usa el valor diario al facturar. */
  ufReferenceClp: 41_481.24,
  returnToWorkOms: {
    weeks: 8,
    priceClpPerCase: 585_000,
    components: { readinessAssessment: 1, psychotherapy: 6, tripartiteSessions: 2 },
    followUpDays: [30, 60] as const,
  },
  crisisGrief: {
    retainerUfPerYear: 25, // incluye hasta 2 contenciones acotadas por período anual
    retainerIncludedInterventions: 2,
    /** Desde la 3ª contención acotada del período, con retainer vigente. */
    extraBriefWithRetainerUf: 12,
    /** Contención acotada on-demand, sin retainer. */
    briefOnDemandUf: 15,
    /** Intervención compleja o multisede (dos o más sedes). */
    complexDeploymentUfPerEvent: 60,
    /** POR_COTIZAR solo para despliegues a medida de varias semanas o traslados con viáticos. */
    slaBusinessHours: 24,
    followUpDays: 30,
  },
  institutionalBag: {
    discountPct: 15,
    defaultComposition: { PSYCHOTHERAPY: 120, PSYCHIATRY: 12, MEV_INDIVIDUAL: 10 },
  },
  /** Propuesta UnACh/CALA (dic. 2026): Plan Base = plataforma + bolsa de 142 atenciones con 15 % de descuento. */
  institutionalContracts: {
    planBaseAnnualClp: 10_230_000,
    comboAnnualClp: 15_947_031, // Plan Base + 8 casos RTW + retainer 25 UF
    comboRtwCases: 8,
    installments: 12,
  },
  craft: {
    /** CRAFT Familias: 8 sesiones grupales de 90 minutos. */
    sessionsPlanned: 8,
    sessionMinutes: 90,
    defaultCapacity: 10,
    maxCapacity: 14,
    /**
     * Inscripción por familia, en 2 cuotas. Boleta exenta individual por cuota y
     * reparto al facilitador con la Escalera de Mérito sobre lo cobrado.
     * Preferente: el familiar tiene vínculo activo con un paciente del Plan S6 Libertad.
     */
    prices: {
      CRAFT_GENERAL: { totalClp: 160_000, installments: 2, installmentClp: 80_000, perSessionClp: 20_000 },
      CRAFT_S6_PREFERENTE: { totalClp: 120_000, installments: 2, installmentClp: 60_000, perSessionClp: 15_000 },
    },
  },
} as const;

/* -------------------------------------------------------------------------- */
/* 15. Catálogo FONASA MLE (por confirmar contra arancel vigente)            */
/* -------------------------------------------------------------------------- */

export const fonasaCatalog = [
  { code: "0108001", label: "Teleconsulta Medicina General / MEV", verified: false },
  { code: "0108212", label: "Teleconsulta Psiquiatría Adultos", verified: false },
] as const;

/* -------------------------------------------------------------------------- */
/* Validación de invariantes al cargar                                        */
/* -------------------------------------------------------------------------- */

const invariants = z
  .object({
    partitionsSum: z.number(),
    capacity: z.number(),
    ladder: z.array(z.number()),
  })
  .refine((v) => v.partitionsSum === v.capacity, {
    message: "Las particiones del ring-fencing deben sumar la capacidad mensual",
  })
  .refine((v) => v.ladder.every((p, i, a) => i === 0 || p > (a[i - 1] ?? 0)), {
    message: "La Escalera de Mérito debe ser estrictamente creciente",
  });

invariants.parse({
  partitionsSum: Object.values(ringFencingPsychiatryIJ.partitions).reduce((a, b) => a + b, 0),
  capacity: ringFencingPsychiatryIJ.monthlyCapacity,
  ladder: specialistCompensation.meritLadder.map((l) => l.sharePct),
});

/** Cupos que activan la válvula de desborde (85% de 40 = 34). */
export const ringFencingOverflowSlots = Math.floor(
  (ringFencingPsychiatryIJ.monthlyCapacity * ringFencingPsychiatryIJ.overflowThresholdPct) / 100,
);

/** Valor de cada cuota de un plan, redondeado hacia abajo (la última absorbe el resto). */
export function installmentAmounts(plan: PlanCode): number[] {
  const p = plans[plan];
  const base = Math.floor(p.priceClp / p.installments);
  const out = Array.from({ length: p.installments }, () => base);
  out[out.length - 1] = p.priceClp - base * (p.installments - 1);
  return out;
}

const koinonosConfig = {
  brand,
  featureFlagDefaults,
  plans,
  d0Policy,
  triage,
  rom,
  ringFencingPsychiatryIJ,
  groupMedicalVisitSMA,
  scheduling,
  clinicalRecord,
  fhir,
  patientRetention,
  specialistCompensation,
  tax,
  dte,
  payments,
  privacy,
  education,
  idok42,
  ola1,
  fonasaCatalog,
  sessionListPriceClp,
  organizationalDevelopment,
} as const;

export default koinonosConfig;
