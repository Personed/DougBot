import { afterEach, expect, test } from "bun:test";
import { userTopic } from "@talos/adapters";
import { answerTabCall, createPersonBrowserToolSource, setTabLink } from "../src";
import type { Judge } from "../src/judge";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const SNAPSHOT = [
  '- grid "Lista de conversas":',
  "  - row: +34 666 89 85 57 13:24 Hola buenos días",
  "- banner: +34 666 89 85 57 [ref=e20]",
  "- row: Hola, que tal? Necesito una visita a domicilio. La cisterna del inodoro no descarga.",
  "- row: Gracias por comunicarte con Tu Manitas. 13:12",
].join("\n");

/** A judge that points at the banner only, as the one that narrowed a whole conversation away. */
function bannerJudge(asked: string[]): Judge {
  return {
    name: "test",
    ask: async (request) => {
      asked.push(request.kind);
      return {
        answers: { noul: 0.9 },
        where: { probabilities: { L3: 0.9 } },
      } as unknown as Awaited<ReturnType<Judge["ask"]>>;
    },
  };
}

async function readTool(judge: Judge) {
  f = await setup();
  const ctx = await runContext(f);
  await setTabLink(f.db, {
    orgId: f.org.id,
    userId: f.owner.id,
    link: { linkId: "panel-123456", allowed: true, mode: "auto" },
  });
  f.pubsub.subscribe(userTopic(f.org.id, f.owner.id), (event) => {
    if (event.type !== "tab.call") return;
    void answerTabCall(
      { db: f.db, pubsub: f.pubsub },
      {
        orgId: f.org.id,
        userId: f.owner.id,
        id: event.id as string,
        reply: { ok: true, look: { snapshot: SNAPSHOT, url: "https://web.whatsapp.com/", title: "WhatsApp" } },
      },
    );
  });
  const source = createPersonBrowserToolSource({ pubsub: f.pubsub, judge });
  const read = (await source.tools(ctx)).find((t) => t.name === "person_browser_read");
  if (!read) throw new Error("no person_browser_read");
  return { read, ctx };
}

test("`full` reads the whole page even beside a `find` (doug-0079)", async () => {
  const asked: string[] = [];
  const { read, ctx } = await readTool(bannerJudge(asked));
  const out = await read.execute({ find: "the open chat's messages", full: true }, ctx);
  expect(asked).toEqual([]);
  expect(out.content).toContain("La cisterna del inodoro no descarga");
  expect(out.content).toContain("Gracias por comunicarte");
});

test("`find` alone still narrows the page to what answers it", async () => {
  const asked: string[] = [];
  const { read, ctx } = await readTool(bannerJudge(asked));
  const out = await read.execute({ find: "the contact's number" }, ctx);
  expect(asked.length).toBeGreaterThan(0);
  expect(out.content).toContain("+34 666 89 85 57");
});
