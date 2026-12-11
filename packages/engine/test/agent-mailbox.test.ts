import { afterEach, expect, test } from "bun:test";
import {
  AGENT_MAIL_HEADERS,
  AgentMailSignatureError,
  createFakeEmailSender,
  createMemoryBlobStore,
  signAgentMail,
} from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  agentMailAgentPart,
  agentMailboxView,
  agentMailNameFrom,
  ConflictError,
  createAgentMailAdapter,
  createAgentMailbox,
  createOrganization,
  listAgentMail,
  readAgentMail,
  receiveAgentMail,
  removeAgentMailbox,
  restoreAgentMailRoutine,
} from "../src";
import { addUser } from "./fixtures";
import { type MailFixture, mailSetup, runContext } from "./mail-fixtures";

const SECRET = "k".repeat(40);
const DOMAIN = "agents.example.com";

let m: MailFixture;
afterEach(async () => {
  await m?.f.close();
  m = undefined as never;
});

async function setupAgentMail() {
  m = await mailSetup();
  const email = createFakeEmailSender();
  const blobs = createMemoryBlobStore();
  m.mail.agentMail = createAgentMailAdapter({ db: m.f.db, blobs, email, domain: DOMAIN, secret: SECRET });
  const deps = { ...m.deps, routines: { db: m.f.db, pubsub: m.f.pubsub, mail: m.mail } };
  return { email, blobs, deps };
}

const enc = (s: string) => new TextEncoder().encode(s);

function delivery(to: string, mime: string, id = crypto.randomUUID()) {
  const body = enc(mime);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = new Headers({
    [AGENT_MAIL_HEADERS.timestamp]: timestamp,
    [AGENT_MAIL_HEADERS.delivery]: id,
    [AGENT_MAIL_HEADERS.to]: to,
    [AGENT_MAIL_HEADERS.from]: "ana@acme.com",
    [AGENT_MAIL_HEADERS.signature]: signAgentMail(SECRET, timestamp, id, to, body),
  });
  return { headers, body };
}

const mime = (subject: string, text = "Can you send the quote?") =>
  [
    'From: "Ana" <ana@acme.com>',
    `To: x@${DOMAIN}`,
    `Subject: ${subject}`,
    "Message-ID: <q1@acme.com>",
    "Date: Thu, 03 Dec 2026 10:00:00 +0000",
    "",
    text,
  ].join("\r\n");

test("an agent gets its own address, and each message that arrives wakes it through its routine", async () => {
  const { deps, blobs } = await setupAgentMail();
  const owner = m.f.owner.id;
  const org = m.f.org.id;
  const agent = m.f.agent.id;
  const before = await agentMailboxView(deps, owner, org, agent);
  // Every address carries the workspace's part, from its name ("Acme"): the agent's handle before it.
  expect(before).toMatchObject({ available: true, domain: DOMAIN, sends: true, mailbox: null, workspacePart: "acme" });
  expect(before.suggested).toBe(`dev.acme@${DOMAIN}`);

  const view = await createAgentMailbox(deps, owner, org, agent, { local: "Vendas", routine: { name: "Novo e-mail" } });
  const address = `vendas.acme@${DOMAIN}`;
  expect(view.mailbox).toMatchObject({ address, unread: 0, routine: { active: true } });
  // One address per server and one mailbox per agent.
  await expect(createAgentMailbox(deps, owner, org, agent)).rejects.toBeInstanceOf(ConflictError);
  const [routine] = await m.f.db
    .select()
    .from(schema.routines)
    .where(eq(schema.routines.id, view.mailbox?.routine?.id ?? ""));
  expect(routine?.name).toBe("Novo e-mail");

  // A message to the address: kept, and handed to the routine (one queued run).
  const first = delivery(address, mime("Quote"));
  const got = await receiveAgentMail({ db: m.f.db, mail: m.mail }, first.headers, first.body);
  expect(got).toMatchObject({ outcome: "stored", fired: 1 });
  // The Worker retrying the same delivery: kept once, nothing fired again.
  expect(await receiveAgentMail({ db: m.f.db, mail: m.mail }, first.headers, first.body)).toMatchObject({
    outcome: "duplicate",
  });
  // A second message while the run waits joins it.
  const second = delivery(address, mime("Quote, again"));
  expect(await receiveAgentMail({ db: m.f.db, mail: m.mail }, second.headers, second.body)).toMatchObject({
    outcome: "stored",
    fired: 0,
  });
  const runs = await m.f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routine?.id ?? ""));
  expect(runs).toHaveLength(1);
  const event = runs[0]?.event as { type: string; messages: { subject: string }[]; summary: string };
  expect(event.type).toBe("email.received");
  expect(event.messages.map((x) => x.subject)).toEqual(["Quote", "Quote, again"]);
  expect(event.summary).toContain(`2 new emails in ${address}`);
  expect(event.summary).toContain("mail_vendasacme_read");

  // An address nobody has: the Worker bounces it. A bad signature: refused.
  const stranger = delivery(`nobody.acme@${DOMAIN}`, mime("Hi"));
  expect(await receiveAgentMail({ db: m.f.db, mail: m.mail }, stranger.headers, stranger.body)).toEqual({
    outcome: "unknown",
    fired: 0,
  });
  const forged = delivery(address, mime("Hi"));
  forged.headers.set(AGENT_MAIL_HEADERS.signature, "v1=00");
  await expect(receiveAgentMail({ db: m.f.db, mail: m.mail }, forged.headers, forged.body)).rejects.toBeInstanceOf(
    AgentMailSignatureError,
  );

  // Who manages the agent sees what arrived; opening one marks it read.
  const listed = await listAgentMail(deps, owner, org, agent);
  expect(listed.map((x) => x.subject)).toEqual(["Quote, again", "Quote"]);
  expect((await agentMailboxView(deps, owner, org, agent)).mailbox?.unread).toBe(2);
  const opened = await readAgentMail(deps, owner, org, agent, listed[1]?.id ?? "");
  expect(opened.text).toBe("Can you send the quote?");
  expect((await agentMailboxView(deps, owner, org, agent)).mailbox?.unread).toBe(1);
  expect(blobs.objects.size).toBe(2);

  // Taken away: messages, routine and access go, and the address is free again.
  await removeAgentMailbox(deps, owner, org, agent);
  expect((await agentMailboxView(deps, owner, org, agent)).mailbox).toBeNull();
  expect(await m.f.db.select().from(schema.agentMailMessages)).toHaveLength(0);
  expect(blobs.objects.size).toBe(0);
  const [gone] = await m.f.db
    .select()
    .from(schema.routines)
    .where(eq(schema.routines.id, routine?.id ?? ""));
  expect(gone?.deletedAt).not.toBeNull();
  expect(
    await m.f.db
      .select()
      .from(schema.agentScopes)
      .where(
        and(eq(schema.agentScopes.agentId, agent), eq(schema.agentScopes.connectionId, view.mailbox?.accountId ?? "")),
      ),
  ).toHaveLength(0);
  expect((await createAgentMailbox(deps, owner, org, agent, { local: "vendas" })).mailbox?.address).toBe(address);
});

test("the agent reads its mailbox with the mail tools and its reply goes out as its address, in the thread", async () => {
  const { deps, email } = await setupAgentMail();
  const view = await createAgentMailbox(deps, m.f.owner.id, m.f.org.id, m.f.agent.id, { local: "doug" });
  const address = view.mailbox?.address ?? "";
  const d = delivery(address, mime("Orçamento", "Olá, pode mandar o orçamento?"));
  const got = await receiveAgentMail({ db: m.f.db, mail: m.mail }, d.headers, d.body);
  if (got.outcome !== "stored") throw new Error("not stored");

  const ctx = await runContext(m.f);
  const call = (name: string, input: Record<string, unknown>) =>
    m.tools.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name, input });
  const found = await call("mail_dougacme_search", {});
  if (found.type !== "result") throw new Error("expected a result");
  expect(found.output.content).toContain(`id: ${got.messageId}`);
  const read = await call("mail_dougacme_read", { message_id: got.messageId });
  if (read.type !== "result") throw new Error("expected a result");
  expect(read.output.content).toContain("Olá, pode mandar o orçamento?");

  // The provider behind the tools: a reply keeps the thread and goes out as the agent's address.
  const { openMailProvider } = await import("../src");
  const box = await openMailProvider(m.deps, m.f.org.id, view.mailbox?.accountId ?? "");
  await box.send({ to: ["ana@acme.com"], cc: [], bcc: [], subject: "", text: "Segue!", inReplyTo: got.messageId });
  expect(email.sent).toHaveLength(1);
  expect(email.sent[0]).toMatchObject({
    to: ["ana@acme.com"],
    subject: "Re: Orçamento",
    text: "Segue!",
    headers: { "In-Reply-To": "<q1@acme.com>", References: "<q1@acme.com>" },
  });
  expect(email.sent[0]?.from).toContain(`<${address}>`);
  expect((await box.search({ folder: "sent" })).map((x) => x.subject)).toEqual(["Re: Orçamento"]);
  // INBOX, as routines name it, is the inbox.
  expect(await box.search({ folder: "INBOX" })).toHaveLength(1);
});

test("a deleted routine can be made again, and a bad address is refused", async () => {
  const { deps } = await setupAgentMail();
  const { owner, org, agent } = { owner: m.f.owner.id, org: m.f.org.id, agent: m.f.agent.id };
  // A dot would let the agent's part pass for another workspace's: refused.
  await expect(createAgentMailbox(deps, owner, org, agent, { local: "rosa.globex" })).rejects.toMatchObject({
    code: "agent_mail.invalid_address",
  });
  const view = await createAgentMailbox(deps, owner, org, agent, { local: "ops" });
  await m.f.db
    .update(schema.routines)
    .set({ deletedAt: new Date() })
    .where(eq(schema.routines.id, view.mailbox?.routine?.id ?? ""));
  expect((await agentMailboxView(deps, owner, org, agent)).mailbox?.routine).toBeNull();
  expect((await restoreAgentMailRoutine(deps, owner, org, agent)).mailbox?.routine?.active).toBe(true);
});

test("the agent's part: letters, digits, hyphens, underscores, no dot; the workspace's from its name", () => {
  expect(agentMailAgentPart("Rosa")).toBe("rosa");
  expect(agentMailAgentPart("rosa_2-b")).toBe("rosa_2-b");
  expect(agentMailAgentPart("a")).toBe("a");
  expect(agentMailAgentPart("rosa.acme")).toBeNull();
  expect(agentMailAgentPart("-a")).toBeNull();
  expect(agentMailAgentPart("a b")).toBeNull();
  expect(agentMailAgentPart("x".repeat(33))).toBeNull();
  expect(agentMailNameFrom("Zim Content")).toBe("zimcontent");
  expect(agentMailNameFrom("Padaria São João")).toBe("padariasaojoao");
  expect(agentMailNameFrom("株式会社")).toBeNull();
});

test("two workspaces with the same name both have their Dev: the second's part is numbered, and kept", async () => {
  const { deps } = await setupAgentMail();
  const first = await createAgentMailbox(deps, m.f.owner.id, m.f.org.id, m.f.agent.id, { local: "dev" });
  expect(first.mailbox?.address).toBe(`dev.acme@${DOMAIN}`);
  // Another account's workspace, also called Acme, with its own Doug.
  const bia = await addUser(m.f.db, "bia");
  const { organization: other } = await createOrganization(m.f.db, bia.id, { name: "Acme" });
  const [doug] = await m.f.db.select().from(schema.agents).where(eq(schema.agents.orgId, other.id));
  if (!doug) throw new Error("no right hand");
  const view = await agentMailboxView(deps, bia.id, other.id, doug.id);
  expect(view.workspacePart).toBe("acme2");
  const second = await createAgentMailbox(deps, bia.id, other.id, doug.id, { local: "dev" });
  expect(second.mailbox?.address).toBe(`dev.acme2@${DOMAIN}`);
  // Renamed later, the workspace keeps its part: the addresses don't move.
  await m.f.db.update(schema.organizations).set({ name: "Globex" }).where(eq(schema.organizations.id, other.id));
  await removeAgentMailbox(deps, bia.id, other.id, doug.id);
  expect((await agentMailboxView(deps, bia.id, other.id, doug.id)).workspacePart).toBe("acme2");
});

test("the news that a message arrived carries the message: its text and its attachments' names", async () => {
  const { deps } = await setupAgentMail();
  const view = await createAgentMailbox(deps, m.f.owner.id, m.f.org.id, m.f.agent.id, { local: "contas" });
  const address = view.mailbox?.address ?? "";
  const body = `Olá! ${"Segue o detalhe do pedido. ".repeat(40)}Fim do pedido.`;
  const raw = [
    'From: "Ana" <ana@acme.com>',
    `To: ${address}`,
    "Subject: Pedido",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
    "--b",
    'Content-Type: application/pdf; name="pedido.pdf"',
    'Content-Disposition: attachment; filename="pedido.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from("%PDF").toString("base64"),
    "--b--",
    "",
  ].join("\r\n");
  const d = delivery(address, raw);
  expect(await receiveAgentMail({ db: m.f.db, mail: m.mail }, d.headers, d.body)).toMatchObject({ fired: 1 });
  const [run] = await m.f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, view.mailbox?.routine?.id ?? ""));
  const summary = (run?.event as { summary: string } | undefined)?.summary ?? "";
  expect(body.length).toBeGreaterThan(1000);
  expect(summary).toContain("Fim do pedido.");
  expect(summary).toContain("Attachments: pedido.pdf");
});
