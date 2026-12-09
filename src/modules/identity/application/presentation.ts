/**
 * Modo presentación (solo APP_ENV=staging).
 *
 * Un administrador que ya ingresó con su segundo factor puede recorrer la
 * plataforma como cada cuenta de demostración (@demo.koinonos.cl) sin cerrar
 * sesión. Su propia identidad queda firmada en la cookie k_vc (8 h) para volver
 * con un clic. Nunca permite entrar como una cuenta real.
 */
import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import { Amr } from "@/lib/security/jwt";
import { UserRole } from "@/generated/prisma/enums";

export const DEMO_DOMAIN = "demo.koinonos.cl";
export const VIEW_AS_TTL = 8 * 60 * 60;

export interface DemoAccount {
  local: string;
  label: string;
  area: string;
  shows: string;
}

/** Cuentas que crean scripts/seed-demo*.mjs, en el orden sugerido para presentar. */
export const DEMO_ACCOUNTS: DemoAccount[] = [
  { local: "paciente1", label: "Paciente (adulto)", area: "Portal del paciente", shows: "Planes y cuotas, pagos, consentimiento, citas y mediciones." },
  { local: "paciente2", label: "Paciente (Isapre)", area: "Portal del paciente", shows: "Mismo portal con previsión Isapre y otro plan." },
  { local: "caso-nueva", label: "Antonia Fuentes (nueva)", area: "Casos de práctica", shows: "Recién creó su cuenta: tamizaje y elección de plan desde cero." },
  { local: "caso-tamizaje", label: "Diego Morales (por pagar)", area: "Casos de práctica", shows: "Tamizaje amarillo; le falta firmar el consentimiento y pagar." },
  { local: "caso-seguridad", label: "Javiera Núñez (revisión de seguridad)", area: "Casos de práctica", shows: "ASQ positivo no agudo: pago bloqueado hasta que el equipo la contacte." },
  { local: "caso-mejora", label: "Ignacio Herrera (mejorando)", area: "Casos de práctica", shows: "Plan S2 en curso; PHQ-9 baja de 18 a 9." },
  { local: "caso-deterioro", label: "Catalina Reyes (alerta)", area: "Casos de práctica", shows: "PHQ-9 sube de 8 a 13: alerta temprana abierta y una inasistencia." },
  { local: "apoderada-castillo", label: "Paula Ríos, madre de Martina (15)", area: "Casos de práctica", shows: "Apoderada de una adolescente: consentimiento y asentimiento." },
  { local: "caso-alta", label: "Felipe Araya (alta)", area: "Casos de práctica", shows: "Plan terminado con buena evolución." },
  { local: "caso-pago-pendiente", label: "Sofía Vargas (cuota fallida)", area: "Casos de práctica", shows: "Segunda cuota rechazada con reintentos programados." },
  { local: "caso-fonasa", label: "Cristóbal Espinoza (Fonasa)", area: "Casos de práctica", shows: "Plan Comunidad Fonasa, adulto mayor." },
  { local: "coordinador-colegio", label: "Coordinadora de convivencia escolar", area: "Instituciones: colegio", shows: "Colegio Los Aromos (demo): tamizaje por curso, CICO, protocolos y derivaciones Fast-Track (una ya usada por la familia de Martina)." },
  { local: "rrhh-empresa", label: "Recursos Humanos de una empresa", area: "Instituciones: empresa", shows: "Constructora Cordillera (demo): IDOK-42 por área, bolsa de atención, Retorno al Trabajo de Ignacio y retainer de crisis." },
  { local: "sostenedor", label: "Dirección de un sostenedor", area: "Instituciones: sostenedor", shows: "Fundación Educacional Cordillera (demo): panel dual con sus 2 colegios (cifras agregadas) y sus trabajadores (IDOK-42, bolsa y crisis)." },
  { local: "psicologa1", label: "Psicóloga", area: "Portal clínico", shows: "Agenda, ficha clínica DS 41, evoluciones, alertas y sala de video." },
  { local: "psiquiatra-ij", label: "Psiquiatra infantojuvenil", area: "Portal clínico", shows: "Ficha y recetas (simple, retenida y cheque)." },
  { local: "finanzas", label: "Finanzas", area: "Administración", shows: "Liquidaciones a especialistas, boletas y facturas, F29." },
  { local: "auditoria", label: "Auditoría externa", area: "Administración", shows: "Bitácora inalterable y paquetes de auditoría." },
  { local: "admin", label: "Administración (demo)", area: "Administración", shows: "Operaciones, avisos, panel ejecutivo." },
];

/** Pareja de la videollamada de prueba: Ignacio Herrera (caso de práctica) y la psicóloga demo. */
export const DEMO_VIDEO = { patient: "caso-mejora", practitioner: "psicologa1" } as const;

export const presentationEnabled = (env: NodeJS.ProcessEnv = process.env) => env.APP_ENV === "staging";

export const ViewAsToken = z.object({
  uid: z.string().uuid(),
  roles: z.array(z.enum(UserRole)).min(1),
  name: z.string(),
  amr: z.array(Amr),
});
export type ViewAsToken = z.infer<typeof ViewAsToken>;

export interface DemoUser {
  userId: string;
  roles: UserRole[];
  name: string;
}

/** Busca una cuenta de demostración activa; null si no existe o no es de demostración. */
export async function findDemoUser(local: string): Promise<DemoUser | null> {
  if (!DEMO_ACCOUNTS.some((a) => a.local === local)) return null;
  const rows = await prisma.$queryRaw<{ user_id: string; is_active: boolean; display_name: string; roles: string[] }[]>`
    SELECT user_id, is_active, display_name, roles FROM platform.auth_lookup(${`${local}@${DEMO_DOMAIN}`}::citext)`;
  const u = rows[0];
  if (!u || !u.is_active || u.roles.length === 0) return null;
  return { userId: u.user_id, roles: u.roles as UserRole[], name: u.display_name };
}
