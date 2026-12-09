import { NextResponse } from "next/server";
import { z } from "zod";
import { HttpError, handler, requireSession } from "@/modules/identity/infrastructure/next-session";
import { ProposalError, decideProposal } from "@/modules/agent/application/proposals";

const Body = z.object({ decision: z.enum(["APPROVED", "DISCARDED"]), note: z.string().max(500).nullish() });
const messages: Record<ProposalError["code"], [number, string]> = {
  NOT_FOUND: [404, "La propuesta no existe."],
  ALREADY_DECIDED: [409, "Otra persona ya decidió esta propuesta."],
  EXPIRED: [409, "La propuesta venció y ya no se puede decidir."],
};

/** Aprueba o descarta una propuesta del agente (ADMIN / SUPER_ADMIN). En la etapa 2 no envía nada. */
export const POST = handler<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const claims = await requireSession(req, { permission: "admin.users", strict: true });
  const id = z.uuid().parse((await params).id);
  const body = Body.parse(await req.json());
  try {
    await decideProposal({ userId: claims.sub, role: claims.role }, { proposalId: id, decision: body.decision, note: body.note });
  } catch (e) {
    if (e instanceof ProposalError) {
      const [status, message] = messages[e.code];
      throw new HttpError(status, e.code, { message });
    }
    throw e;
  }
  return NextResponse.json({ ok: true });
});
