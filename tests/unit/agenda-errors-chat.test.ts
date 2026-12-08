import { describe, expect, it } from "vitest";
import { AgendaError, agendaMessages, fromDbError } from "@/modules/scheduling/application/db-errors";
import { deriveChatKey, openChat, sealChat } from "@/modules/telemedicine/ui/chat-crypto";

describe("errores de agenda desde la base", () => {
  it("rescata el código del mensaje de PostgreSQL", () => {
    const e = fromDbError(new Error('Invalid `prisma.$queryRaw()` invocation: ERROR: BOOK_NO_CREDITS'));
    expect(e).toBeInstanceOf(AgendaError);
    expect((e as AgendaError).code).toBe("BOOK_NO_CREDITS");
    expect((e as AgendaError).userMessage).toBe(agendaMessages.BOOK_NO_CREDITS);
  });

  it("traduce la restricción de exclusión de bloques", () => {
    expect((fromDbError(new Error('conflicting key value violates exclusion constraint "availability_no_overlap"')) as AgendaError).code).toBe("AVAILABILITY_OVERLAP");
  });

  it("deja pasar errores desconocidos", () => {
    const original = new Error("connection reset");
    expect(fromDbError(original)).toBe(original);
  });

  it("todo código tiene mensaje en español", () => {
    for (const [code, msg] of Object.entries(agendaMessages)) {
      expect(code).toMatch(/^[A-Z_]+$/);
      expect(msg.length).toBeGreaterThan(10);
    }
    expect(new AgendaError("DESCONOCIDO").userMessage).toBe("No fue posible completar la acción.");
  });
});

describe("chat cifrado de la sala", () => {
  const roomKey = Buffer.alloc(32, 7).toString("base64");
  const msg = { from: "a", to: "b", text: "¿Cómo dormiste esta semana?", at: 1 };

  it("cifra y descifra con la llave derivada", async () => {
    const key = await deriveChatKey(roomKey);
    const sealed = await sealChat(key, msg);
    expect(Buffer.from(sealed).includes(Buffer.from("dormiste"))).toBe(false);
    expect(await openChat(key, sealed)).toEqual(msg);
  });

  it("rechaza mensajes alterados o con otra llave", async () => {
    const key = await deriveChatKey(roomKey);
    const other = await deriveChatKey(Buffer.alloc(32, 8).toString("base64"));
    const sealed = await sealChat(key, msg);
    expect(await openChat(other, sealed)).toBeNull();
    sealed[20] = sealed[20]! ^ 1;
    expect(await openChat(key, sealed)).toBeNull();
  });

  it("descarta mensajes demasiado largos", async () => {
    const key = await deriveChatKey(roomKey);
    expect(await openChat(key, await sealChat(key, { ...msg, text: "x".repeat(1001) }))).toBeNull();
  });
});
