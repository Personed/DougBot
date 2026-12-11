import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { attachedLine, postPersonMessage, QA_MODE_NOTE, qaModeLine } from "../src";
import { type Fixture, setup } from "./fixtures";

/** The panel's QA mode (docs/adr/doug-0079-person-browser.md, addendum 2026-12-09). */

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

test("a QA request from the panel is stored as meta.qa and read by the agent as: test, then report", async () => {
  f = await setup();
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "o checkout",
    fromBrowser: true,
    qa: true,
  });
  const [row] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, message.id));
  expect(row?.meta).toMatchObject({ fromBrowser: true, qa: true });
  const line = attachedLine({ meta: row?.meta ?? {} });
  expect(line).toContain(QA_MODE_NOTE);
  // A QA agent's method: plan first, verify every step itself, reproduce before reporting, report honestly.
  for (const part of ["test plan", "Reproduce before you report", "never trust", "create_artifact", "create_issue"])
    expect(QA_MODE_NOTE.toLowerCase()).toContain(part.toLowerCase());
});

test("QA only with the panel's own message: not from elsewhere, not without the flag", async () => {
  f = await setup();
  const alone = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "teste o site",
    qa: true,
  });
  const [row] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, alone.id));
  expect((row?.meta as Record<string, unknown> | null)?.qa).toBeUndefined();
  expect(qaModeLine({ qa: "yes" })).toBe("");
  expect(qaModeLine(null)).toBe("");
  expect(qaModeLine({ qa: true })).toBe(`\n${QA_MODE_NOTE}`);
});
