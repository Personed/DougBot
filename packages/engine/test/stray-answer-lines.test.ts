import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import { drainOutbox, listMessages, postPersonMessage, readableBody } from "../src";
import { type Fixture, setup } from "./fixtures";

/*
 * An agent shows a block and writes a line naming it, which no app draws (docs/adr/doug-0054-rich-answers.md): the
 * line never reaches a person, in the reply, in a message written before, in a preview, nor does the block's own
 * answer ask for one.
 */

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

let toolResult = "";
const BLOCK_ID = /block(?:_id)? ([0-9a-f]{8}-[0-9a-f-]{27})/;

function agent(req: ModelRequest) {
  const text = JSON.stringify(req.messages.at(-1)?.content);
  if (text.includes("tool_result")) {
    toolResult = text;
    return { chunks: [`Objetivo: atrair compradores.\n\n::block[${BLOCK_ID.exec(text)?.[1]}]\n\nResponda: aprovo 1`] };
  }
  return {
    chunks: [],
    toolUses: [
      {
        name: "show_block",
        input: { title: "3 ideias", spec: { parts: [{ type: "text", text: "Ideia 1" }] } },
      },
    ],
  };
}

const CLEAN = "Objetivo: atrair compradores.\n\nResponda: aprovo 1";

describe("a block's line an agent writes", () => {
  test("never reaches the people reading, and the block's answer asks for no marker", async () => {
    f = await setup({ blockTools: true, reply: agent });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev 3 ideias de campanha",
    });
    await drainOutbox(f.db, f.handlers);
    expect(toolResult).toMatch(BLOCK_ID);
    expect(toolResult).not.toContain("in your reply as block");
    expect(toolResult).toContain("needs no marker, tag or id");
    const reply = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).at(-1);
    expect(reply?.meta.artifacts).toHaveLength(1);
    expect(reply?.body).toBe(CLEAN);
    // Kept clean too: the next turn doesn't read the line back and write it again.
    const [row] = await f.db
      .select({ body: schema.messages.body })
      .from(schema.messages)
      .where(eq(schema.messages.id, reply?.id ?? ""));
    expect(row?.body).toBe(CLEAN);
  });

  test("a reply written before is read without it; a person's own words are never touched", async () => {
    f = await setup();
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi\n::block[meu]",
    });
    await drainOutbox(f.db, f.handlers);
    const before = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    const answer = before.find((m) => m.author.type === "agent");
    if (!answer) throw new Error("no reply");
    const old = "Feito.\n\n::block[01a2429e-2db1-7442-9689-0e0fce13ae73]";
    await f.db.update(schema.messages).set({ body: old }).where(eq(schema.messages.id, answer.id));
    const read = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(read.find((m) => m.id === answer.id)?.body).toBe("Feito.");
    expect(read.find((m) => m.author.type === "person")?.body).toBe("@dev oi\n::block[meu]");
    expect(readableBody(old, {})).toBe("Feito.");
  });
});
