import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { verify } from "node:crypto";
import { and, eq, schema } from "@talos/db";
import { aiIncidentsOf, readZip } from "@talos/engine";
import { createLogger } from "../src/logger";
import { prepareAuditTrail } from "../src/start";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

// docs/adr/doug-0152-auditable-ai-governance.md, part 3, fed by parts 1 and 2.

setDefaultTimeout(60_000);
let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
});
afterEach(() => t.close());

const today = () => new Date().toISOString().slice(0, 10);
const unzip = async (res: Response) => {
  const files = readZip(new Uint8Array(await res.arrayBuffer()), { maxFiles: 100, maxBytes: 50_000_000 });
  const byPath = new Map(files.map((f) => [f.path, f.data]));
  const text = (path: string) => new TextDecoder().decode(byPath.get(path));
  return { byPath, text, names: files.map((f) => f.path) };
};

test("the evidence pack: auditors download a ZIP and the download is on the trail; members get 403", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}/audit`;

  const overview = await owner(`${base}/evidence?locale=pt-BR`);
  expect(overview.status).toBe(200);
  const body = (await overview.json()) as {
    controls: { id: string; support: string; how: string; evidenced: boolean }[];
    integrity: { available: boolean; ok: boolean; publicKey: string | null };
    unavailable: string[];
    maxDays: number;
  };
  expect(body.integrity).toMatchObject({ available: true, ok: true });
  expect(body.integrity.publicKey).toContain("BEGIN PUBLIC KEY");
  expect(body.unavailable).toEqual([]);
  expect(body.controls.find((c) => c.id === "A.6.2.6")?.how).toContain("registrado");
  expect(body.controls.find((c) => c.id === "A.4.2")?.evidenced).toBe(true);

  const res = await owner(`${base}/evidence-pack?from=2026-01-01&to=${today()}&locale=en`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/zip");
  expect(res.headers.get("content-disposition")).toContain(".zip");
  const { names } = await unzip(res);
  expect(names).toContain("manifest.json");
  expect(names).toContain("audit-trail.csv");
  expect(names).toContain("soa.md");

  const [row] = await t.db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, orgId), eq(schema.auditLog.action, "audit.evidence_pack")));
  expect(row?.details).toMatchObject({ signed: true, manifestSha256: expect.stringMatching(/^[0-9a-f]{64}$/) });

  expect((await owner(`${base}/evidence-pack?from=2024-01-01&to=2026-01-01`)).status).toBe(400);
  expect((await owner(`${base}/evidence-pack?from=2026-02-01&to=2026-01-01`)).status).toBe(400);

  const member = browser(t);
  await signUp(member, "ana@example.com");
  const { url } = (await (
    await owner(`/api/app/organizations/${orgId}/invitations`, { json: { email: "ana@example.com", role: "member" } })
  ).json()) as { url: string };
  await member(`/api/app/invitations/${url.split("/invite/")[1]}/accept`, { json: {} });
  expect((await member(`${base}/evidence`)).status).toBe(403);
  expect((await member(`${base}/evidence-pack?from=2026-01-01&to=2026-01-31`)).status).toBe(403);
});

test("a workspace with a chained trail, an assessment, a review and an incident: every file filled, signed by the server", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const org = `/api/app/organizations/${orgId}`;
  const gov = `${org}/ai-governance`;
  const ada = (await (await owner(`${org}/agents`, { json: { name: "Ada", handle: "ada" } })).json()) as { id: string };
  const questionnaire = (await (await owner(`${gov}/questionnaire`)).json()) as { questions: { id: string }[] };
  const answers = Object.fromEntries(questionnaire.questions.map((q) => [q.id, q.id === "moves_money"]));
  expect((await owner(`${gov}/agents/${ada.id}/assessments`, { json: { answers } })).status).toBe(201);
  const review = (await (await owner(`${gov}/access-reviews`, { json: {} })).json()) as { id: string };
  const incident = await owner(`${gov}/incidents`, {
    json: { title: "Wrong reply", severity: "low", cause: "Bad brief", fix: "Brief rewritten", prevention: "Review" },
  });
  expect(incident.status).toBe(201);

  const res = await owner(`${org}/audit/evidence-pack?from=2026-01-01&to=${today()}&locale=en`);
  expect(res.status).toBe(200);
  const { byPath, text } = await unzip(res);

  const manifest = JSON.parse(text("manifest.json")) as { unavailable: string[]; files: { path: string }[] };
  expect(manifest.unavailable).toEqual([]);
  for (const f of manifest.files.filter((f) => f.path.endsWith(".json"))) {
    expect(JSON.parse(text(f.path)).available, f.path).not.toBe(false);
  }
  expect(text("README.md")).not.toContain("Not available");
  expect(text("README.md")).toContain("signed with this server's audit key");

  const integrity = JSON.parse(text("audit-integrity.json")) as { ok: boolean; checked: number; publicKey: string };
  expect(integrity.ok).toBe(true);
  expect(integrity.checked).toBeGreaterThan(3);

  const inventory = JSON.parse(text("inventory.json")) as { agents: { agentId: string; riskTier: string }[] };
  expect(inventory.agents.find((a) => a.agentId === ada.id)?.riskTier).toBe("medium");
  const assessments = JSON.parse(text("impact-assessments.json")) as { assessments: { agentId: string }[] };
  expect(assessments.assessments.map((a) => a.agentId)).toEqual([ada.id]);
  const reviews = JSON.parse(text("access-reviews.json")) as { reviews: { review: { id: string } }[] };
  expect(reviews.reviews.map((r) => r.review.id)).toEqual([review.id]);
  const incidents = JSON.parse(text("incidents.json")) as { incidents: { title: string }[] };
  expect(incidents.incidents.map((i) => i.title)).toEqual(["Wrong reply"]);
  const oversight = JSON.parse(text("oversight.json")) as { months: string[] };
  expect(oversight.months.at(-1)).toBe(today().slice(0, 7));
  const flows = JSON.parse(text("provider-data-flows.json")) as { note: string; flows: unknown[] };
  expect(flows.note).toContain("not a reading of what their calls held");

  const sig = JSON.parse(text("manifest.sig")) as {
    signed: boolean;
    algorithm: string;
    signature: string;
    keyId: string;
    publicKey: string;
  };
  expect(sig).toMatchObject({ signed: true, algorithm: "ed25519" });
  expect(sig.publicKey).toBe(integrity.publicKey);
  const manifestBytes = byPath.get("manifest.json") as Uint8Array;
  expect(verify(null, manifestBytes, sig.publicKey, Buffer.from(sig.signature, "base64"))).toBe(true);
  const tampered = new Uint8Array(manifestBytes);
  tampered[10] = (tampered[10] ?? 0) ^ 1;
  expect(verify(null, tampered, sig.publicKey, Buffer.from(sig.signature, "base64"))).toBe(false);
});

test("boot: the 2026-11-17 twin loop is annotated, then filed once in the register, linked to the annotation", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const [me] = await t.db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, "owner@example.com"));
  await t.db.insert(schema.auditLog).values({
    orgId,
    actorType: "person",
    actorId: me?.id ?? null,
    action: "connector.carried",
    targetType: "connector",
    targetId: "x",
    createdAt: new Date("2026-11-14T10:00:00Z"),
  });
  // Behind the listening server since doug-0152's review: the trail's one-time work, run twice, does it once.
  await prepareAuditTrail(t.db, createLogger("error"));
  await prepareAuditTrail(t.db, createLogger("error"));

  const annotations = await t.db
    .select({ id: schema.auditLog.id })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, orgId), eq(schema.auditLog.action, "audit.annotated")));
  expect(annotations).toHaveLength(1);
  const register = await aiIncidentsOf(t.db, orgId);
  expect(register).toHaveLength(1);
  expect(register[0]).toMatchObject({ severity: "high", status: "closed", system: true });
  expect(register[0]?.links).toEqual([{ auditId: annotations[0]?.id ?? "", operationId: null }]);

  const res = await owner(`/api/app/organizations/${orgId}/audit/evidence-pack?from=2026-11-01&to=${today()}`);
  const { text } = await unzip(res);
  const incidents = JSON.parse(text("incidents.json")) as { incidents: { title: string }[] };
  expect(incidents.incidents.map((i) => i.title)).toEqual([register[0]?.title ?? ""]);
});
