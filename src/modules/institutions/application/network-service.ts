/**
 * Paso 4: panel de institución dual. Un sostenedor ve sus colegios (cifras
 * agregadas) y sus trabajadores (IDOK-42, bolsas, crisis y retorno de estado).
 */
import { z } from "zod";
import { withRlsContext, type RlsContext } from "@/lib/db/rls";
import { alertLevel, type AlertLevel } from "@/modules/education/domain/screening";
import { listCampaigns, type CampaignSummary } from "@/modules/org-idok/application/idok-service";
import { bagSummary, type BagSummary } from "@/modules/pastoral-pae/application/bag-service";
import { listCrisis } from "@/modules/ola1/application/programs-service";
import { institutionStatusView } from "./institution-service";

type Ctx = RlsContext & { userId: string };

export interface Network { id: string; name: string; schools: number }

export async function myNetworks(ctx: RlsContext): Promise<Network[]> {
  return withRlsContext(ctx, (tx) => tx.$queryRaw<Network[]>`SELECT * FROM platform.my_networks()`);
}

export interface NetworkSchool {
  schoolId: string; name: string; rbd: string; studentCount: number; sepFunded: boolean;
  screening: { year: number; cut: number; respondents: number; troubledPct: number; alert: AlertLevel } | null;
  /** Hay corte de tamizaje, pero con menos de 5 respuestas: no se informa. */
  screeningHidden: boolean;
  protocolsOpen: number; protocolsOverdue: number; cicoActive: number; referralsIssued: number; referralsRedeemed: number;
}

interface Row {
  school_id: string; name: string; rbd: string; student_count: number; sep_funded: boolean;
  screening_year: number | null; screening_cut: number | null; respondents: number | null; complete_mental_health: number | null;
  vulnerable: number | null; symptomatic_but_content: number | null; troubled: number | null; internalizing_flags: number | null;
  protocols_open: number; protocols_overdue: number; cico_active: number; referrals_issued: number; referrals_redeemed: number;
}

export function toNetworkSchool(r: Row): NetworkSchool {
  const has = r.respondents !== null && r.screening_year !== null && r.screening_cut !== null;
  const g = {
    groupLabel: r.name, cycle: "BASICA_2" as const, mergedCourses: 0, respondents: r.respondents ?? 0,
    completeMentalHealth: r.complete_mental_health ?? 0, vulnerable: r.vulnerable ?? 0,
    symptomaticButContent: r.symptomatic_but_content ?? 0, troubled: r.troubled ?? 0, internalizingFlags: r.internalizing_flags ?? 0,
  };
  return {
    schoolId: r.school_id, name: r.name, rbd: r.rbd, studentCount: r.student_count, sepFunded: r.sep_funded,
    screening: has ? {
      year: r.screening_year!, cut: r.screening_cut!, respondents: g.respondents,
      troubledPct: g.respondents ? Math.round((100 * g.troubled) / g.respondents) : 0, alert: alertLevel(g),
    } : null,
    screeningHidden: !has && r.screening_year !== null,
    protocolsOpen: r.protocols_open, protocolsOverdue: r.protocols_overdue, cicoActive: r.cico_active,
    referralsIssued: r.referrals_issued, referralsRedeemed: r.referrals_redeemed,
  };
}

export async function networkSchools(ctx: RlsContext, orgId: string): Promise<NetworkSchool[]> {
  const id = z.uuid().parse(orgId);
  const rows = await withRlsContext(ctx, (tx) => tx.$queryRaw<Row[]>`SELECT * FROM education.network_schools(${id}::uuid)`);
  return rows.map(toNetworkSchool);
}

export interface NetworkWorkers {
  campaigns: CampaignSummary[];
  bags: BagSummary[];
  crisisThisYear: number;
  crisisOpen: number;
  statusShared: number;
}

/** Lado laboral: lo mismo que el sostenedor ya ve como cliente, resumido. */
export async function networkWorkers(ctx: Ctx, orgId: string): Promise<NetworkWorkers> {
  const id = z.uuid().parse(orgId);
  const year = new Date().getFullYear();
  const [campaigns, bags, crisis, shared] = await Promise.all([
    listCampaigns(ctx).then((c) => c.filter((x) => x.clientId === id)),
    bagSummary(ctx, id),
    listCrisis(ctx, id),
    institutionStatusView(ctx, id),
  ]);
  return {
    campaigns,
    bags,
    crisisThisYear: crisis.filter((c) => c.requestedAt.getFullYear() === year).length,
    crisisOpen: crisis.filter((c) => !c.closedAt).length,
    statusShared: shared.length,
  };
}
