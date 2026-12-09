import { NextResponse, type NextRequest } from "next/server";
import { safeEqual } from "@/lib/security/crypto";
import { jobs as retentionJobs } from "@/modules/retention/application/jobs";
import { educationJobs } from "@/modules/education/application/jobs";
import { ola1Jobs } from "@/modules/ola1/application/jobs";
import { monthlyJobs } from "@/modules/retention/application/monthly-jobs";
import { paymentJobs } from "@/modules/payments/application/jobs";
import { billingJobs } from "@/modules/billing-sii/application/jobs";
import { agentJobs } from "@/modules/agent/application/daily-report";

const jobs = { ...retentionJobs, ...educationJobs, ...ola1Jobs, ...monthlyJobs, ...paymentJobs, ...billingJobs, ...agentJobs } as const;
type JobName = keyof typeof jobs;

/**
 * Disparador de procesos programados (Vercel Schedules, cron del servidor o
 * Cloud Scheduler). Autenticación: `Authorization: Bearer <JOBS_SECRET>`.
 *   POST /api/jobs/reminders     cada 15 min   (deja avisos 48 h y 2 h en la bandeja)
 *   POST /api/jobs/rom           cada hora     (aviso de cuestionario 24 h antes)
 *   POST /api/jobs/inactivity    diario, 10:00 Chile (créditos pagados sin usar)
 *   POST /api/jobs/rx-expiry     diario, 09:00 Chile (receta retenida/cheque, día 25)
 *   POST /api/jobs/outbox        cada minuto   (envía la bandeja: WhatsApp, reintentos +5/+15, correo)
 *   POST /api/jobs/late-cancel   cada hora
 *   POST /api/jobs/release-held  cada hora     (libera liquidaciones HELD cuando la cuota se recupera)
 *   POST /api/jobs/protocols-overdue  cada hora     (marca casos de protocolo con plazo vencido)
 *   POST /api/jobs/referrals-expire   diario        (vence códigos Fast-Track no canjeados)
 *   POST /api/jobs/sep-folders        día 1, 06:00 Chile (carpeta PME/SEP del mes anterior)
 *   POST /api/jobs/crisis-sla         cada 15 min   (incidente si una activación de crisis vence sin contacto)
 *   POST /api/jobs/settlement-cycle   cada 15 min   (cierre mensual 23:59 CLT, aviso día 2 09:00, lotes 1 y 2)
 *   POST /api/jobs/craft-settle       cada hora     (liquida cuotas CRAFT recaudadas y emite boleta exenta)
 *   POST /api/jobs/pat-charge         cada hora     (cuotas Oneclick vencidas y reintentos d+1/d+3/d+7 a las 10:00)
 *   POST /api/jobs/dte-dispatch       cada 5 min    (folio CAF, timbre, envío al proveedor DTE y contingencia)
 *   POST /api/jobs/caf-alert          diario, 08:00 Chile (folios bajo el 15 %)
 *   POST /api/jobs/f29-draft          diario, 07:00 Chile (borrador F29 del mes anterior)
 *   POST /api/jobs/agent-daily        diario, 08:00 Chile (informe del agente de gestión, solo lectura)
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ job: string }> }) {
  const secret = process.env.JOBS_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  if (!secret || secret.length < 32 || !safeEqual(auth, `Bearer ${secret}`)) {
    return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  }
  const { job } = await params;
  if (!(job in jobs)) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  try {
    const result = await jobs[job as JobName]();
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    console.error(`[jobs] ${job} falló`, e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "INTERNAL" }, { status: 500 });
  }
}
