/**
 * Ficha visual de cada cuenta del modo presentación: sección del catálogo,
 * recorridos guiados en que aparece, estado clínico o comercial que muestra y
 * funciones clave. Solo contiene textos de interfaz: las cuentas y su lógica
 * siguen en src/modules/identity/application/presentation.ts.
 */

export type SectionId = "pacientes" | "especialistas" | "colegios" | "organizaciones" | "direccion";
export type TourId = "union" | "especialistas" | "directorio";
export type Tone = "clinico" | "dorado" | "azul" | "alerta" | "exito" | "neutro";

export interface CatalogSection {
  id: SectionId;
  title: string;
  description: string;
  /** Franja superior de 3 px de las tarjetas de la sección. */
  stripe: string;
}

export const SECTIONS: CatalogSection[] = [
  { id: "pacientes", title: "Pacientes y casos clínicos", description: "Portal del paciente en distintas etapas: ingreso, pago, tratamiento, alerta y alta.", stripe: "#1C8288" },
  { id: "especialistas", title: "Especialistas", description: "Portal clínico: agenda, ficha DS 41, recetas, alertas y videoconsulta.", stripe: "#1C8288" },
  { id: "colegios", title: "Colegios (MTSS / Ley 21.809)", description: "Convivencia escolar con tamizaje por curso, protocolos y derivación a la clínica.", stripe: "#DE863A" },
  { id: "organizaciones", title: "Organizaciones (IDOK-42 / Pastoral)", description: "Clima organizacional, bolsas de atención y retorno al trabajo.", stripe: "#DE863A" },
  { id: "direccion", title: "Dirección y auditoría", description: "Panel ejecutivo, finanzas, tributación y bitácora inalterable.", stripe: "#0C3352" },
];

export const TOURS: { id: TourId | "todos"; label: string }[] = [
  { id: "todos", label: "Todos" },
  { id: "union", label: "Unión Chilena" },
  { id: "especialistas", label: "Especialistas" },
  { id: "directorio", label: "Directorio / Auditoría" },
];

export interface CatalogEntry {
  section: SectionId;
  tours: TourId[];
  /** Nombre visible, con mayúsculas correctas. */
  name: string;
  /** Rol o contexto breve bajo el nombre. */
  role: string;
  badge: { label: string; tone: Tone };
  /** Descripción orientada a negocio o clínica (máximo dos líneas). */
  summary: string;
  features: string[];
  /** Iniciales o sigla para el avatar. */
  avatar: string;
}

export const CATALOG: Record<string, CatalogEntry> = {
  paciente1: {
    section: "pacientes", tours: ["union"], name: "Paciente adulto", role: "Portal del paciente", avatar: "PA",
    badge: { label: "Fonasa · Plan S1", tone: "clinico" },
    summary: "Paciente con plan activo: cuotas, pagos, citas y mediciones de evolución.",
    features: ["Agenda", "Pagos en cuotas", "ROM"],
  },
  paciente2: {
    section: "pacientes", tours: ["union"], name: "Paciente con Isapre", role: "Portal del paciente", avatar: "PI",
    badge: { label: "Isapre · Plan S2", tone: "azul" },
    summary: "Paciente con previsión Isapre y plan S2, con la segunda cuota rechazada y su reintento de cobro.",
    features: ["Planes", "Pagos Oneclick", "Consentimiento"],
  },
  "caso-nueva": {
    section: "pacientes", tours: ["union"], name: "Antonia Fuentes", role: "Paciente nueva · 27 años", avatar: "AF",
    badge: { label: "Triaje desde cero", tone: "neutro" },
    summary: "Primer ingreso a la plataforma: responde el tamizaje y recibe una propuesta de plan según su resultado.",
    features: ["Tamizaje", "Propuesta de plan"],
  },
  "caso-tamizaje": {
    section: "pacientes", tours: ["union"], name: "Diego Morales", role: "Paciente · Isapre Colmena", avatar: "DM",
    badge: { label: "Pendiente consentimiento y pago", tone: "dorado" },
    summary: "Tamizaje en amarillo con plan S1 elegido. Debe firmar el consentimiento y pagar $161.500 para comenzar.",
    features: ["Consentimiento OTP", "Webpay Plus"],
  },
  "caso-seguridad": {
    section: "pacientes", tours: ["especialistas"], name: "Javiera Núñez", role: "Paciente · 21 años", avatar: "JN",
    badge: { label: "Alerta seguridad vital", tone: "alerta" },
    summary: "ASQ positivo no agudo: la plataforma bloquea el pago hasta que el equipo clínico la contacte.",
    features: ["Protocolo de crisis", "Bloqueo de pago"],
  },
  "caso-mejora": {
    section: "pacientes", tours: ["union", "especialistas"], name: "Ignacio Herrera", role: "Paciente · Isapre Banmédica", avatar: "IH",
    badge: { label: "ROM en mejoría", tone: "exito" },
    summary: "Plan S2 en curso: su PHQ-9 baja de 18 a 9. Derivado por su empleador, con plan de retorno al trabajo.",
    features: ["ROM", "Retorno al trabajo", "Videoconsulta"],
  },
  "caso-deterioro": {
    section: "pacientes", tours: ["especialistas"], name: "Catalina Reyes", role: "Paciente · Fonasa", avatar: "CR",
    badge: { label: "Alerta temprana", tone: "alerta" },
    summary: "PHQ-9 sube de 8 a 13 y registra una inasistencia: la plataforma abre una alerta para su psicólogo.",
    features: ["Alerta ROM", "Inasistencias"],
  },
  "apoderada-castillo": {
    section: "pacientes", tours: ["especialistas"], name: "Paula Ríos", role: "Madre de Martina (15 años)", avatar: "PR",
    badge: { label: "NNA · Consentimiento y asentimiento", tone: "clinico" },
    summary: "Adolescente derivada por su colegio: la madre consiente y Martina da su asentimiento.",
    features: ["Asentimiento NNA", "Derivación escolar"],
  },
  "caso-alta": {
    section: "pacientes", tours: ["especialistas"], name: "Felipe Araya", role: "Paciente · Isapre Cruz Blanca", avatar: "FA",
    badge: { label: "Alta clínica", tone: "exito" },
    summary: "Plan S1 terminado con PHQ-9 de 13 a 4. Autorizó informar su alta al empleador.",
    features: ["Alta", "Retorno de estado"],
  },
  "caso-pago-pendiente": {
    section: "pacientes", tours: ["union"], name: "Sofía Vargas", role: "Paciente · Isapre Vida Tres", avatar: "SV",
    badge: { label: "Cuota rechazada", tone: "dorado" },
    summary: "Segunda cuota de $170.000 rechazada con reintentos automáticos programados.",
    features: ["Oneclick", "Reintentos de cobro"],
  },
  "caso-fonasa": {
    section: "pacientes", tours: ["union"], name: "Cristóbal Espinoza", role: "Paciente · 63 años", avatar: "CE",
    badge: { label: "Fonasa · Plan Comunidad", tone: "clinico" },
    summary: "Adulto mayor en Plan Comunidad Fonasa, con sesiones agendadas y pago en tres cuotas.",
    features: ["Plan Comunidad", "Agenda"],
  },
  psicologa1: {
    section: "especialistas", tours: ["especialistas"], name: "Psicóloga clínica", role: "Portal clínico", avatar: "PS",
    badge: { label: "Agenda activa", tone: "clinico" },
    summary: "Agenda semanal, ficha clínica DS 41, evoluciones, alertas ROM y sala de videoconsulta cifrada.",
    features: ["Ficha DS 41", "Alertas", "Videoconsulta"],
  },
  "psiquiatra-ij": {
    section: "especialistas", tours: ["especialistas"], name: "Psiquiatra infantojuvenil", role: "Portal clínico", avatar: "PQ",
    badge: { label: "Recetas electrónicas", tone: "azul" },
    summary: "Ficha y recetas simple, retenida y cheque, con la atención de Martina derivada desde su colegio.",
    features: ["Recetas", "NNA", "Ficha"],
  },
  "coordinador-colegio": {
    section: "colegios", tours: ["union"], name: "Carolina Muñoz", role: "Coordinadora de convivencia · Colegio Los Aromos", avatar: "CM",
    badge: { label: "MTSS · Ley 21.809", tone: "dorado" },
    summary: "Tamizaje por curso, seguimiento CICO, protocolos y derivación prioritaria a la clínica.",
    features: ["Tamizaje por curso", "CICO", "Derivación Fast-Track"],
  },
  "rrhh-empresa": {
    section: "organizaciones", tours: ["union"], name: "Andrés Soto", role: "Recursos Humanos · Constructora Cordillera", avatar: "AS",
    badge: { label: "IDOK-42 por área", tone: "dorado" },
    summary: "Clima organizacional por área, bolsa de atención para trabajadores y retainer de crisis.",
    features: ["IDOK-42", "Bolsa PAE", "Retorno al trabajo"],
  },
  sostenedor: {
    section: "organizaciones", tours: ["union", "directorio"], name: "Marcela Vidal", role: "Dirección · Fundación Educacional Cordillera", avatar: "MV",
    badge: { label: "Panel dual", tone: "azul" },
    summary: "Vista agregada de sus dos colegios y de sus trabajadores: IDOK-42, bolsa de atención y crisis.",
    features: ["Colegios", "IDOK-42", "Cifras agregadas"],
  },
  finanzas: {
    section: "direccion", tours: ["directorio"], name: "Finanzas", role: "Administración", avatar: "FI",
    badge: { label: "Ciclo de liquidación", tone: "azul" },
    summary: "Liquidaciones a especialistas, boletas y facturas electrónicas, y preparación del F29 para el SII.",
    features: ["Liquidaciones", "DTE", "F29"],
  },
  auditoria: {
    section: "direccion", tours: ["directorio"], name: "Auditoría externa", role: "Solo lectura", avatar: "AU",
    badge: { label: "Bitácora inalterable", tone: "neutro" },
    summary: "Registro de auditoría que no se puede modificar y paquetes descargables para revisión externa.",
    features: ["Bitácora WORM", "Paquetes de auditoría"],
  },
  admin: {
    section: "direccion", tours: ["union", "directorio"], name: "Dirección ejecutiva", role: "Administración", avatar: "DE",
    badge: { label: "Panel ejecutivo", tone: "azul" },
    summary: "Indicadores de operación, avisos, equipo y agente de gestión con propuestas por aprobar.",
    features: ["Panel ejecutivo", "Operaciones", "Agente de gestión"],
  },
};

/** Ficha de respaldo para una cuenta demo nueva que aún no tiene ficha en el catálogo. */
export function catalogEntry(local: string, label: string, area: string, shows: string): CatalogEntry {
  return CATALOG[local] ?? {
    section: "direccion", tours: [], name: label, role: area, avatar: label.slice(0, 2).toUpperCase(),
    badge: { label: area, tone: "neutro" }, summary: shows, features: [],
  };
}

