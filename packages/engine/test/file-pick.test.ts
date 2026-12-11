import { afterEach, expect, test } from "bun:test";
import type { ModelRequest } from "@talos/providers";
import {
  createFilePickToolSource,
  drainOutbox,
  grantScopes,
  listMessages,
  pickOnReply,
  postPersonMessage,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const DRIVE = ["drive:read", "drive:write"].map((scope) => ({ connectionId: null, scope }));
const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

test("an agent offers two files and marks the one it would use: its reply carries the pick", async () => {
  let call = 0;
  f = await setup({
    artifactTools: true,
    toolSources: [createFilePickToolSource()],
    reply: (req: ModelRequest) => {
      call++;
      if (call === 1)
        return {
          chunks: [],
          toolUses: [
            { name: "create_artifact", input: { title: "Capa A", kind: "html", html: "<h1>A</h1>" } },
            { name: "create_artifact", input: { title: "Capa B", kind: "html", html: "<h1>B</h1>" } },
          ],
        };
      if (call === 2) {
        // The second file's id, from the tool results it just read.
        const ids = [...new Set(lastText(req).match(UUID) ?? [])];
        return { chunks: [], toolUses: [{ name: "suggest_file", input: { file_id: ids.at(-1) ?? "" } }] };
      }
      return { chunks: ["Prontas. Eu usaria a segunda."] };
    },
  });
  await grantScopes(f.db, f.org.id, f.agent.id, DRIVE);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: `@${f.agent.handle} faz duas capas`,
  });
  await drainOutbox(f.db, f.handlers);

  const reply = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).find(
    (m) => m.author.type === "agent" && m.body.includes("segunda"),
  );
  const files = (reply?.meta?.artifacts ?? []) as { id: string; title: string }[];
  expect(files.map((a) => a.title)).toEqual(["Capa A", "Capa B"]);
  expect(reply?.meta?.pick).toEqual({ artifactId: files[1]?.id });
});

test("a pick rides only on the reply that carries its file", () => {
  const files = [{ id: "a" }, { id: "b" }];
  expect(pickOnReply("b", files)).toEqual({ artifactId: "b" });
  expect(pickOnReply("z", files)).toBeUndefined();
  expect(pickOnReply(undefined, files)).toBeUndefined();
});
