import { afterEach, describe, expect, test } from "bun:test";
import { createHash, sign as edSign, verify as edVerify, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schema } from "@talos/db";
import {
  allowAuditPurge,
  availableSources,
  buildEvidencePack,
  CONTROLS,
  createEvidenceSources,
  EVIDENCE_FILES,
  type EvidenceSources,
  evidenceRangeProblem,
  ForbiddenError,
  NOT_AVAILABLE,
  readZip,
  statementOfApplicability,
  UNSIGNED,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

// docs/adr/doug-0152-auditable-ai-governance.md, part 3.

const RANGE = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-02-01T00:00:00Z") };
const ME = { generatedBy: { id: "user-1", name: "Ana" }, generatedAt: new Date("2026-02-02T10:00:00Z") };

/** Sources from fakes: only what this server reads today, and the rest unavailable. */
function fakeSources(over: Partial<EvidenceSources> = {}): EvidenceSources {
  return {
    ...NOT_AVAILABLE,
    guardrailHistory: async () => [
      {
        id: "g1",
        at: "2026-01-03T00:00:00.000Z",
        action: "guardrails.policies_updated",
        actor: { type: "person", id: "user-1" },
        target: { type: "organization", id: "org" },
        details: {},
      },
    ],
    approvalRulesHistory: async () => [],
    approvals: async () => [
      {
        id: "ap1",
        askedAt: "2026-01-04T00:00:00.000Z",
        decidedAt: "2026-01-04T00:01:00.000Z",
        status: "approved",
        agentId: "agent-1",
        agentName: "Dev",
        tool: "github_merge",
        title: "=Merge PR #4",
        decidedByUserId: "user-1",
        decidedByName: "Ana",
        reason: null,
        origin: null,
        executedAt: null,
      },
    ],
    auditTrail: async () => ({ csv: "﻿id,at\r\nx,2026-01-05\r\n", rows: 1, truncated: false }),
    sign: async () => UNSIGNED,
    ...over,
  };
}

const unzipped = (bytes: Uint8Array) => {
  const files = new Map(readZip(bytes, { maxFiles: 100, maxBytes: 50_000_000 }).map((e) => [e.path, e.data]));
  const text = (p: string) => new TextDecoder().decode(files.get(p));
  return { files, text };
};

describe("the control map", () => {
  test("every evidence key is a file of the pack; a control the product supports has evidence", () => {
    for (const c of CONTROLS) {
      for (const k of c.evidence)
        expect({ id: c.id, file: EVIDENCE_FILES[k] }).toEqual({ id: c.id, file: expect.any(String) });
      if (c.support === "product")
        expect({ id: c.id, evidence: c.evidence.length > 0 }).toEqual({ id: c.id, evidence: true });
      if (c.support === "organization") expect({ id: c.id, evidence: c.evidence }).toEqual({ id: c.id, evidence: [] });
      if (c.support !== "product") expect({ id: c.id, duty: !!c.orgDuty }).toEqual({ id: c.id, duty: true });
    }
  });

  test("ids are unique per standard and every 42001 Annex A group A.2–A.10 is there", () => {
    const keys = CONTROLS.map((c) => `${c.standard} ${c.id}`);
    expect(new Set(keys).size).toBe(keys.length);
    const groups = new Set(
      CONTROLS.filter((c) => c.standard === "ISO/IEC 42001:2023").map((c) => c.id.split(".").slice(0, 2).join(".")),
    );
    for (let n = 2; n <= 10; n++) expect(groups.has(`A.${n}`)).toBe(true);
    for (const id of ["A.8.15", "A.8.16", "A.5.15", "A.8.2", "A.8.3", "A.5.24", "A.5.25", "A.5.26", "A.5.27"]) {
      expect(CONTROLS.some((c) => c.standard === "ISO/IEC 27001:2022" && c.id === id)).toBe(true);
    }
  });

  test("the Statement of Applicability has one row per control and leaves applicability to the organization", () => {
    const soa = statementOfApplicability("pt-BR");
    expect(soa.csv.trim().split("\r\n")).toHaveLength(CONTROLS.length + 1);
    expect(soa.markdown).toContain(
      "| ISO/IEC 42001:2023 | A.2.4 | Review of the AI policy | A confirmar | organização |",
    );
    expect(statementOfApplicability("en").markdown).toContain("To confirm");
  });
});

describe("the evidence pack", () => {
  test("holds every file, hashes each one in the manifest and says what this server lacks", async () => {
    const pack = await buildEvidencePack(fakeSources(), "org-12345678", RANGE, "pt-BR", ME);
    const { files, text } = unzipped(pack.bytes);
    const expected = [
      "README.md",
      "manifest.json",
      "manifest.sig",
      "controls.csv",
      "soa.md",
      "soa.csv",
      ...Object.values(EVIDENCE_FILES),
    ];
    expect([...files.keys()].sort()).toEqual([...new Set(expected)].sort());

    const manifest = JSON.parse(text("manifest.json")) as {
      files: { path: string; sha256: string; bytes: number }[];
      unavailable: string[];
      period: { from: string; to: string };
    };
    expect(manifest.period).toEqual({ from: RANGE.from.toISOString(), to: RANGE.to.toISOString() });
    // Every file but the manifest and its signature, each hash matching its bytes.
    expect(manifest.files.map((f) => f.path).sort()).toEqual(expected.filter((p) => !p.startsWith("manifest")).sort());
    for (const f of manifest.files) {
      const bytes = files.get(f.path) as Uint8Array;
      expect({ path: f.path, sha256: createHash("sha256").update(bytes).digest("hex") }).toEqual({
        path: f.path,
        sha256: f.sha256,
      });
      expect(bytes.length).toBe(f.bytes);
    }
    expect(pack.manifestSha256).toBe(
      createHash("sha256")
        .update(files.get("manifest.json") as Uint8Array)
        .digest("hex"),
    );

    expect([...pack.unavailable].sort() as string[]).toEqual(
      [
        "access-reviews",
        "audit-integrity",
        "impact-assessments",
        "incidents",
        "inventory",
        "oversight",
        "provider-data-flows",
      ].sort(),
    );
    expect(JSON.parse(text("inventory.json"))).toEqual({ available: false, note: "Não disponível neste servidor." });
    expect(text("README.md")).toContain("não tem chave de assinatura");
    expect(text("README.md")).toContain(
      "`inventory.json`: O inventário de IA: um cartão por agente. Não disponível neste servidor.",
    );
    expect(text("README.md")).toContain("Ana (`user-1`)");
    expect(JSON.parse(text("manifest.sig"))).toMatchObject({ signed: false, keyId: null, signature: null });
    expect(pack.signed).toBe(false);
    // A title a spreadsheet would read as a formula is defused.
    expect(text("approvals.csv")).toContain(",'=Merge PR #4,");
    expect(JSON.parse(text("guardrail-history.json")).changes).toHaveLength(1);
  });

  test("a plugged-in source and key: the file holds its data and the manifest's signature verifies", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const sources = fakeSources({
      integrity: async () => ({
        available: true,
        ok: true,
        checked: 3,
        fromSeq: 1,
        headSeq: 3,
        headHash: "ab",
        checkpoints: [],
        unchained: 0,
        publicKey: pem,
      }),
      sign: async (bytes) => ({
        algorithm: "ed25519",
        signature: edSign(null, bytes, privateKey).toString("base64"),
        keyId: "key-1",
        publicKey: pem,
      }),
    });
    expect(availableSources(sources)).toMatchObject({ integrity: true, inventory: false });
    const pack = await buildEvidencePack(sources, "org-1", RANGE, "en", ME);
    const { files, text } = unzipped(pack.bytes);
    const sig = JSON.parse(text("manifest.sig")) as { signature: string; publicKey: string; keyId: string };
    expect(sig.keyId).toBe("key-1");
    expect(
      edVerify(null, files.get("manifest.json") as Uint8Array, sig.publicKey, Buffer.from(sig.signature, "base64")),
    ).toBe(true);
    expect(JSON.parse(text("audit-integrity.json"))).toMatchObject({ available: true, ok: true, checked: 3 });
    expect(pack.unavailable).not.toContain("audit-integrity");
    expect(text("README.md")).toContain("by key `key-1`");
  });

  // Another reader than ours checks every entry's CRC: Python's zipfile (`unzip -t` isn't on every machine).
  test.skipIf(!Bun.which("python3"))("a standard zip reader finds no error", async () => {
    const pack = await buildEvidencePack(fakeSources(), "org-1", RANGE, "en", ME);
    const dir = mkdtempSync(join(tmpdir(), "evidence-"));
    try {
      writeFileSync(join(dir, "pack.zip"), pack.bytes);
      const check = "import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); print(len(z.namelist()), z.testzip())";
      const run = Bun.spawnSync(["python3", "-I", "-c", check, join(dir, "pack.zip")]);
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString().trim()).toBe("17 None");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a period must be forward and at most 397 days", () => {
    expect(evidenceRangeProblem(RANGE)).toBeNull();
    expect(evidenceRangeProblem({ from: RANGE.to, to: RANGE.from })).toBe("invalid");
    expect(evidenceRangeProblem({ from: new Date("2025-01-01"), to: new Date("2026-03-01") })).toBe("too_long");
  });
});

describe("the sources this server reads", () => {
  let f: Fixture;
  afterEach(() => f?.close());

  test("guardrail and approval-rule history, decided approvals and the trail, within the period", async () => {
    f = await setup();
    // The fixture's own rows out of the way: the trail is append-only but for a purge (docs/adr/doug-0152-auditable-ai-governance.md).
    await f.db.transaction(async (tx) => {
      await allowAuditPurge(tx, "test");
      await tx.delete(schema.auditLog);
    });
    const at = new Date("2026-01-10T12:00:00Z");
    const row = (action: string, details: Record<string, unknown> = {}, when = at) =>
      f.db.insert(schema.auditLog).values({
        orgId: f.org.id,
        actorType: "person",
        actorId: f.owner.id,
        action,
        targetType: "organization",
        targetId: f.org.id,
        details,
        createdAt: when,
      });
    await row("guardrails.policies_updated");
    await row("guardrails.pause_changed");
    await row("guardrails.dlp_detected");
    await row("guardrails.policies_updated", {}, new Date("2026-03-01T00:00:00Z"));
    await row("agent.approval_rule_removed");
    await row("approval.approved", { always: { tool: "x" } });
    await row("approval.approved", {});
    await row("agent.updated", { changed: ["approvalsLevel"] });
    await row("agent.updated", { changed: ["name"] });
    await row("organization.approvals_level", { approvalsLevel: "never" });

    const approval = (status: "approved" | "pending", decidedAt: Date | null) =>
      f.db.insert(schema.approvals).values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: f.general.id,
        toolUseId: "tu",
        tool: "github_merge",
        scope: "repo:write",
        params: {},
        actionHash: "h",
        title: "Merge PR #4",
        status,
        decidedByUserId: decidedAt ? f.owner.id : null,
        decidedAt,
        createdAt: at,
        expiresAt: new Date("2026-01-11T00:00:00Z"),
      });
    await approval("approved", at);
    await approval("pending", null);

    const sources = createEvidenceSources(f.db, { actorId: f.owner.id });
    expect((await sources.guardrailHistory(f.org.id, RANGE)).map((r) => r.action)).toEqual([
      "guardrails.policies_updated",
      "guardrails.pause_changed",
    ]);
    expect((await sources.approvalRulesHistory(f.org.id, RANGE)).map((r) => r.action)).toEqual([
      "agent.approval_rule_removed",
      "approval.approved",
      "agent.updated",
      "organization.approvals_level",
    ]);
    const decided = await sources.approvals(f.org.id, RANGE);
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ status: "approved", agentName: f.agent.name, title: "Merge PR #4" });
    const trail = await sources.auditTrail(f.org.id, RANGE);
    expect(trail).toMatchObject({ rows: 9, truncated: false });
    expect(trail.csv).toContain("guardrails.pause_changed");
    expect(trail.csv).not.toContain("2026-03-01");
    expect(await sources.integrity(f.org.id)).toEqual({ available: false });
    expect(Object.values(availableSources(sources)).every((v) => !v)).toBe(true);

    const pack = await buildEvidencePack(sources, f.org.id, RANGE, "en", ME);
    expect(unzipped(pack.bytes).files.has("audit-trail.csv")).toBe(true);

    // A member without `view_audit` reads none of it.
    const member = await addMember(f.db, f.org.id, "member", "plain");
    const theirs = createEvidenceSources(f.db, { actorId: member.id });
    await expect(theirs.approvals(f.org.id, RANGE)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(theirs.auditTrail(f.org.id, RANGE)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
