/**
 * Migración 1300 (ficha unificada, etapa 1): episodio, formulación, plan y
 * objetivos, probados a través del servicio y directamente contra la base.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { ADMIN_URL, asUser, createHarness, type Harness } from "./harness";

const run = ADMIN_URL ? describe : describe.skip;

run("Ficha unificada: episodios (migración 1300)", () => {
  let h: Harness;
  let app: pg.Client;
  let svc: typeof import("../../src/modules/clinical/application/episode-service");
  let chart: typeof import("../../src/modules/clinical/application/chart-service");
  let psyUser: string, otherUser: string, outsiderUser: string, adminUser: string;
  let psy: string, other: string;
  let patient: string;

  const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows[0] as T;
  const ctx = (userId: string) => ({ userId, role: "PSYCHOLOGIST" as const });

  async function newUser(email: string, role: string) {
    const u = await one<{ id: string }>("INSERT INTO platform.users (email, display_name, updated_at) VALUES ($1, $2, now()) RETURNING id", [email, email]);
    await h.admin.query("INSERT INTO platform.user_roles (user_id, role) VALUES ($1, $2)", [u.id, role]);
    return u.id;
  }
  const newPractitioner = async (userId: string) =>
    (await one<{ id: string }>("INSERT INTO clinical_core.practitioners (user_id, profession, specialties) VALUES ($1, 'Psicología', '{}') RETURNING id", [userId])).id;

  const formulation = {
    presenting: "Ánimo bajo desde hace tres meses", predisposing: "", precipitating: "Despido", perpetuating: "Aislamiento y rumiación nocturna",
    protective: "Red de iglesia", hypothesis: "La pérdida laboral activó una creencia de fracaso que el aislamiento mantiene",
  };
  const plan = { interventions: "Activación conductual y reestructuración cognitiva", frequency: "WEEKLY", estimatedSessions: 12, measures: ["PHQ9"], otherMeasures: "", agreedWithPatient: true };

  beforeAll(async () => {
    h = await createHarness();
    process.env.DATABASE_URL = h.appUrl;
    process.env.LOCAL_DATA_KEY_BASE64 = randomBytes(32).toString("base64");
    svc = await import("../../src/modules/clinical/application/episode-service");
    chart = await import("../../src/modules/clinical/application/chart-service");
    app = await h.connect("app");
    await h.admin.query("SELECT set_config('app.role', 'SYSTEM', false)");
    psyUser = await newUser("psi@k.cl", "PSYCHOLOGIST");
    otherUser = await newUser("psi2@k.cl", "PSYCHOLOGIST");
    outsiderUser = await newUser("psi3@k.cl", "PSYCHOLOGIST");
    adminUser = await newUser("adm@k.cl", "ADMIN");
    psy = await newPractitioner(psyUser);
    other = await newPractitioner(otherUser);
    await newPractitioner(outsiderUser);
    patient = (await one<{ id: string }>(
      `INSERT INTO clinical_core.patients (rut_enc, rut_hash, full_name_enc, birth_date, insurance, updated_at)
       VALUES ('\\x00', repeat('7', 64), '\\x00', '1985-02-02', 'FONASA', now()) RETURNING id`)).id;
    await h.admin.query("INSERT INTO clinical_core.care_team_members (patient_id, practitioner_id, is_lead) VALUES ($1, $2, true), ($1, $3, false)", [patient, psy, other]);
  });

  afterAll(async () => {
    const { prisma } = await import("../../src/lib/db/prisma");
    await prisma.$disconnect();
    await h?.teardown();
  });

  let episodeId: string;

  it("abre un episodio y no permite un segundo abierto", async () => {
    episodeId = await svc.openEpisode(ctx(psyUser), patient, { reason: "Me siento sin ganas de nada desde que me despidieron" });
    await expect(svc.openEpisode(ctx(otherUser), patient, { reason: "Otro motivo" })).rejects.toMatchObject({ code: "EPISODE_ALREADY_OPEN" });
    const v = await svc.getEpisodeView(ctx(otherUser), patient);
    expect(v.episode?.reason).toBe("Me siento sin ganas de nada desde que me despidieron");
    expect(v.episode?.openedByName).toBeTruthy();
  });

  it("un profesional fuera del equipo y ADMIN no ven el episodio", async () => {
    await expect(svc.openEpisode(ctx(outsiderUser), patient, { reason: "Intento externo" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const seen = await asUser(app, { userId: adminUser, role: "ADMIN" }, async (c) => (await c.query("SELECT count(*)::int n FROM clinical_core.care_episodes")).rows[0].n);
    expect(seen).toBe(0);
  });

  it("formulación: borrador, firma con mínimos y nueva versión", async () => {
    await expect(svc.saveFormulation(ctx(psyUser), episodeId, { content: { ...formulation, hypothesis: "" }, sign: true }))
      .rejects.toMatchObject({ code: "FORMULATION_INCOMPLETE" });
    const d = await svc.saveFormulation(ctx(psyUser), episodeId, { content: { ...formulation, hypothesis: "" } });
    expect(d).toMatchObject({ version: 1, status: "DRAFT" });
    await expect(svc.saveFormulation(ctx(otherUser), episodeId, { content: formulation })).rejects.toMatchObject({ code: "DRAFT_BY_OTHER" });
    const s = await svc.saveFormulation(ctx(psyUser), episodeId, { content: formulation, sign: true });
    expect(s).toMatchObject({ id: d.id, version: 1, status: "SIGNED" });
    const v2 = await svc.saveFormulation(ctx(otherUser), episodeId, { content: { ...formulation, protective: "Red de iglesia y hermana" }, sign: true });
    expect(v2).toMatchObject({ version: 2, status: "SIGNED" });
    const v = await svc.getEpisodeView(ctx(psyUser), patient);
    expect(v.episode?.formulation).toMatchObject({ version: 2, integrityOk: true, isMine: false });
    expect(v.episode?.formulationVersions).toBe(2);
  });

  it("la base impide modificar una versión firmada", async () => {
    await expect(asUser(app, { userId: psyUser, role: "PSYCHOLOGIST" }, (c) =>
      c.query("UPDATE clinical_core.case_formulations SET content_sha256 = repeat('0', 64) WHERE episode_id = $1 AND version = 1", [episodeId])))
      .rejects.toThrow(/firmado/);
  });

  it("plan: exige objetivo y acuerdo; objetivos con tope de 3", async () => {
    await expect(svc.savePlan(ctx(psyUser), episodeId, { content: plan, sign: true })).rejects.toMatchObject({ code: "PLAN_GOALS" });
    const g1 = await svc.addGoal(ctx(psyUser), episodeId, { title: "Volver a dormir de corrido", criterion: "6 horas, 5 noches por semana" });
    await svc.addGoal(ctx(psyUser), episodeId, { title: "Retomar contacto con amigos", criterion: "Una salida por semana" });
    await svc.addGoal(ctx(psyUser), episodeId, { title: "Buscar trabajo", criterion: "Postular a 3 ofertas" });
    await expect(svc.addGoal(ctx(psyUser), episodeId, { title: "Cuarto objetivo", criterion: "No debería entrar" })).rejects.toMatchObject({ code: "GOAL_LIMIT" });
    await expect(svc.savePlan(ctx(psyUser), episodeId, { content: { ...plan, agreedWithPatient: false }, sign: true })).rejects.toMatchObject({ code: "PLAN_AGREEMENT" });
    expect(await svc.savePlan(ctx(psyUser), episodeId, { content: plan, sign: true })).toMatchObject({ version: 1, status: "SIGNED" });

    await svc.setGoalStatus(ctx(psyUser), g1, { status: "ACHIEVED" });
    await expect(svc.setGoalStatus(ctx(psyUser), g1, { status: "DROPPED" })).rejects.toMatchObject({ code: "GOAL_CLOSED" });
    await svc.addGoal(ctx(psyUser), episodeId, { title: "Nuevo objetivo", criterion: "Cupo liberado" });
    const v = await svc.getEpisodeView(ctx(psyUser), patient);
    expect(v.episode?.goals.filter((g) => g.status === "ACTIVE")).toHaveLength(3);
    expect(v.episode?.goals.find((g) => g.id === g1)).toMatchObject({ status: "ACHIEVED", title: "Volver a dormir de corrido" });
  });

  it("la base impide el cuarto objetivo activo y cambiar el texto de un objetivo", async () => {
    await expect(asUser(app, { userId: psyUser, role: "PSYCHOLOGIST" }, (c) =>
      c.query(`INSERT INTO clinical_core.treatment_goals (episode_id, patient_id, created_by, title_enc, criterion_enc)
               VALUES ($1, $2, $3, '\\x01', '\\x01')`, [episodeId, patient, psy]))).rejects.toThrow(/GOAL_LIMIT/);
    await expect(asUser(app, { userId: psyUser, role: "PSYCHOLOGIST" }, (c) =>
      c.query("UPDATE clinical_core.treatment_goals SET title_enc = '\\x02' WHERE episode_id = $1", [episodeId]))).rejects.toThrow(/no se modifica/);
  });

  it("no se puede escribir a nombre de otro profesional", async () => {
    await expect(asUser(app, { userId: psyUser, role: "PSYCHOLOGIST" }, (c) =>
      c.query(`INSERT INTO clinical_core.treatment_plans (episode_id, patient_id, version, author_id, content_enc, content_sha256)
               VALUES ($1, $2, 9, $3, '\\x01', repeat('a', 64))`, [episodeId, patient, other]))).rejects.toThrow(/row-level security/);
  });

  it("las evoluciones nuevas quedan dentro del episodio abierto", async () => {
    const n = await chart.createNote(ctx(psyUser), patient, { format: "SOAP", content: { subjective: "Duerme mejor", objective: "", assessment: "", plan: "" } });
    const row = await one<{ episode_id: string }>("SELECT episode_id FROM clinical_core.clinical_notes WHERE id = $1", [n.id]);
    expect(row.episode_id).toBe(episodeId);
  });

  it("un episodio cerrado no admite más escritura ni se reabre", async () => {
    await h.admin.query("UPDATE clinical_core.care_episodes SET status = 'CLOSED', closed_at = now(), close_reason = 'prueba' WHERE id = $1", [episodeId]);
    await expect(svc.addGoal(ctx(psyUser), episodeId, { title: "Tarde", criterion: "No entra" })).rejects.toMatchObject({ code: "EPISODE_CLOSED" });
    await expect(h.admin.query("UPDATE clinical_core.care_episodes SET status = 'OPEN', closed_at = NULL WHERE id = $1", [episodeId])).rejects.toThrow(/cerrado/);
    const v = await svc.getEpisodeView(ctx(psyUser), patient);
    expect(v.episode).toBeNull();
    expect(v.closedEpisodes).toHaveLength(1);
    const audit = await one<{ n: number }>("SELECT count(*)::int n FROM audit_core.audit_logs WHERE entity_type IN ('care_episodes','case_formulations','treatment_plans','treatment_goals')");
    expect(audit.n).toBeGreaterThan(5);
    const ret = await one<{ retention_until: Date | null }>("SELECT retention_until FROM clinical_core.patients WHERE id = $1", [patient]);
    expect(ret.retention_until).not.toBeNull();
  });
});
