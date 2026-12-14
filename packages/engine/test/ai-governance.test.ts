import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { ACCOUNTS_PROTOCOL } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  aiGovernanceTick,
  aiInventory,
  aiInventoryOf,
  aiSystemCard,
  CONNECTOR_ALL,
  cancelAccessReview,
  closeAccessReview,
  createAiIncident,
  decideAccessReviewItem,
  decideAccessReviewItems,
  ensureRightHand,
  ForbiddenError,
  fileTwinLoopIncident,
  getAccessReview,
  getAgentAccess,
  grantScopes,
  humanOversight,
  IMPACT_QUESTION_IDS,
  listAccessReviews,
  listAgentScopes,
  listAiIncidents,
  listOperationalIncidents,
  openAccessReview,
  operationalIncidentsOf,
  providerDataFlows,
  RIGHT_HAND,
  refreshAccessReview,
  saveImpactAssessment,
  scoreImpactAssessment,
  setAccessReviewCadence,
  setAgentAccess,
  setAgentBrain,
  setWorkspaceApprovalsLevel,
  updateAgent,
  updateAiIncident,
  ValidationError,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture;
afterEach(() => f?.close());
// Each test makes a whole workspace: the first pays for the cold start.
setDefaultTimeout(30_000);

const deps = () => ({ db: f.db, pubsub: f.pubsub });

/** A catalog connection of the workspace, given to the fixture's agent whole. */
async function connect(connector: string, label = connector) {
  const [row] = await f.db
    .insert(schema.connectorConnections)
    .values({
      orgId: f.org.id,
      connector,
      label,
      serverUrl: `https://${connector}.example/mcp`,
      authType: "none",
      toolPrefix: connector.replace(/-/g, "_"),
    })
    .returning();
  if (!row) throw new Error("no connection");
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: row.id, scope: CONNECTOR_ALL }], f.owner.id);
  return row;
}

const answers = (yes: string[] = []) => Object.fromEntries(IMPACT_QUESTION_IDS.map((id) => [id, yes.includes(id)]));

const noticesOf = async (userId: string) =>
  (
    await f.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.userId, userId), eq(schema.notifications.kind, "ai_governance")))
  ).map((n) => ({ ...n, latest: n.latest as { reason?: string; names?: string[]; title?: string } }));

describe("impact assessment scoring", () => {
  test("the tier is the code's, the same every time", () => {
    expect(scoreImpactAssessment(answers()).riskTier).toBe("low");
    expect(scoreImpactAssessment(answers(["acts_unattended", "publishes_publicly"])).riskTier).toBe("low");
    expect(scoreImpactAssessment(answers(["external_contact", "acts_unattended"])).riskTier).toBe("medium");
    expect(scoreImpactAssessment(answers(["moves_money"])).riskTier).toBe("medium");
    expect(scoreImpactAssessment(answers(["moves_money", "sensitive_data"])).riskTier).toBe("high");
    expect(
      scoreImpactAssessment(answers(["external_contact", "personal_data", "changes_production", "no_human_review"]))
        .riskTier,
    ).toBe("high");
  });
});

describe("AI inventory", () => {
  test("a card is derived: model, brain, key, connections, data classes, owner, approvals, history", async () => {
    f = await setup();
    await connect("stripe", "Stripe");
    const [card] = (await aiInventory(f.db, f.owner.id, f.org.id)).filter((s) => s.agentId === f.agent.id);
    expect(card).toMatchObject({
      handle: "dev",
      brain: "api",
      credentialSource: "own_key",
      riskTier: "unassessed",
      owner: { userId: f.owner.id },
      approvals: { neverAskReason: null },
    });
    expect(card?.connections.map((c) => [c.connector, c.classes])).toEqual([["stripe", ["finance", "customer_data"]]]);
    expect(card?.dataClasses).toContain("finance");
    // Its built-in Drive and issues reach files and tasks.
    expect(card?.dataClasses).toEqual(expect.arrayContaining(["files", "tasks"]));

    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { role: "Finance" });
    const full = await aiSystemCard(f.db, f.owner.id, f.org.id, f.agent.id);
    expect(full.history[0]?.action).toBe("agent.updated");
  });

  test("a member outside the governance hub reads nothing", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member");
    await expect(aiInventory(f.db, member.id, f.org.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("right hand (Doug) reflects active subscription from right_hand_brains, servingPlanFor, or workspace plan instead of platform key", async () => {
    f = await setup({ rightHand: true });
    const [doug] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!doug) throw new Error("missing right hand");

    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Mac",
      protocol: ACCOUNTS_PROTOCOL,
      exec: true,
    });
    await f.db
      .update(schema.machines)
      .set({
        online: true,
        executors: { claude: { version: "2.1.318", loggedIn: true }, detectedAt: new Date().toISOString() },
      })
      .where(eq(schema.machines.id, machineId));
    const planId = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values({
      id: planId,
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "Claude Max",
      status: "active",
      createdBy: f.owner.id,
      serves: "everyone",
      shared: true,
    });

    // 1. Default model/auto with an active workspace key and no personal brain: reports own_key, not platform.
    const withWorkspaceKey = (await aiInventory(f.db, f.owner.id, f.org.id)).find((s) => s.agentId === doug.id);
    expect(withWorkspaceKey).toMatchObject({
      brain: "api",
      provider: "anthropic",
      credentialSource: "own_key",
      credentialLabel: "main",
    });

    // 2. Personal brain configured in `right_hand_brains` while workspace row stays default model/auto: reports plan.
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, doug.id, {
      scope: "mine",
      brain: "claude_code",
      account: planId,
      model: "sonnet",
    });
    const fromPersonal = (await aiInventory(f.db, f.owner.id, f.org.id)).find((s) => s.agentId === doug.id);
    expect(fromPersonal).toMatchObject({
      brain: "plan",
      brainKind: "claude_code",
      provider: "anthropic",
      model: "sonnet",
      credentialSource: "plan",
      credentialLabel: "Claude Max",
    });
    const cardFromPersonal = await aiSystemCard(f.db, f.owner.id, f.org.id, doug.id);
    expect(cardFromPersonal).toMatchObject({
      brain: "plan",
      provider: "anthropic",
      model: "sonnet",
      credentialSource: "plan",
      credentialLabel: "Claude Max",
    });
    const systemFromPersonal = (await aiInventoryOf(f.db, f.org.id)).find((s) => s.agentId === doug.id);
    expect(systemFromPersonal).toMatchObject({
      brain: "plan",
      provider: "anthropic",
      credentialSource: "plan",
    });

    // 3. Clear personal brain and revoke API keys: `servingPlanFor` resolves the active serving plan.
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, doug.id, { scope: "mine", brain: "model" });
    await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    const fromServing = (await aiInventory(f.db, f.owner.id, f.org.id)).find((s) => s.agentId === doug.id);
    expect(fromServing).toMatchObject({
      brain: "plan",
      brainKind: "claude_code",
      provider: "anthropic",
      credentialSource: "plan",
      credentialLabel: "Claude Max",
    });

    // 4. Explicit workspace plan (`scope: "workspace"`): reports plan cleanly.
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, doug.id, {
      scope: "workspace",
      brain: "claude_code",
      account: planId,
      model: "opus",
    });
    const fromWorkspace = (await aiInventory(f.db, f.owner.id, f.org.id)).find((s) => s.agentId === doug.id);
    expect(fromWorkspace).toMatchObject({
      brain: "plan",
      brainKind: "claude_code",
      provider: "anthropic",
      model: "opus",
      credentialSource: "plan",
      credentialLabel: "Claude Max",
    });

    // 5. Back to model/auto with no plans and no API keys: falls back to platform.
    await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, doug.id, { scope: "workspace", brain: "model" });
    await f.db.delete(schema.machineAccounts).where(eq(schema.machineAccounts.id, planId));
    const onPlatform = (await aiInventory(f.db, f.owner.id, f.org.id)).find((s) => s.agentId === doug.id);
    expect(onPlatform).toMatchObject({
      brain: "api",
      credentialSource: "platform",
      credentialLabel: null,
    });
  });
});

describe("impact assessments", () => {
  test("saved by who manages the agent, audited; a grown reach asks again, once", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member");
    await expect(
      saveImpactAssessment(f.db, member.id, f.org.id, f.agent.id, { answers: answers() }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      saveImpactAssessment(f.db, f.owner.id, f.org.id, f.agent.id, { answers: { moves_money: true } }),
    ).rejects.toBeInstanceOf(ValidationError);

    const admin = await addMember(f.db, f.org.id, "admin");
    // No assessment yet: who manages the agent is asked, once however often the tick runs.
    await aiGovernanceTick(deps());
    await aiGovernanceTick(deps());
    expect((await noticesOf(admin.id)).map((n) => n.latest)).toEqual([
      expect.objectContaining({ reason: "assessment_new" }),
    ]);

    const saved = await saveImpactAssessment(f.db, f.owner.id, f.org.id, f.agent.id, {
      answers: answers(["moves_money"]),
    });
    expect(saved).toMatchObject({ riskTier: "medium", reviewEveryDays: 180 });
    const [audit] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "ai.assessment_saved"));
    expect(audit?.details).toMatchObject({ riskTier: "medium" });

    await connect("gmail-like", "Mail");
    const [card] = (await aiInventory(f.db, f.owner.id, f.org.id)).filter((s) => s.agentId === f.agent.id);
    expect(card?.assessment?.reachGrew).toBe(true);
    await aiGovernanceTick(deps());
    await aiGovernanceTick(deps());
    expect((await noticesOf(admin.id)).map((n) => n.latest.reason).sort()).toEqual([
      "assessment_new",
      "assessment_reach",
    ]);
  });

  test("several agents without one are one notice per person; a later one its own; a closed workspace none", async () => {
    f = await setup();
    const make = (handle: string) =>
      f.db
        .insert(schema.agents)
        .values({
          orgId: f.org.id,
          name: handle,
          handle,
          role: "r",
          instructions: "i",
          model: f.agent.model,
          ownerUserId: f.owner.id,
        })
        .returning();
    await make("ana");
    await make("bia");
    await aiGovernanceTick(deps());
    await aiGovernanceTick(deps());
    const first = (await noticesOf(f.owner.id)).filter((n) => n.latest.reason?.startsWith("assessment_new"));
    expect(first.map((n) => n.latest.reason)).toEqual(["assessment_new_many"]);
    expect(first[0]?.latest.names?.length).toBeGreaterThanOrEqual(3);
    // An agent made later: its own notice, none of the others again.
    const [later] = await make("caio");
    await aiGovernanceTick(deps());
    const after = (await noticesOf(f.owner.id)).filter((n) => n.latest.reason?.startsWith("assessment_new"));
    expect(after.map((n) => n.latest.reason).sort()).toEqual(["assessment_new", "assessment_new_many"]);
    expect(after.find((n) => n.latest.reason === "assessment_new")?.source.agentId).toBe(later?.id);

    // A workspace closed for deletion is asked nothing.
    const told = (await noticesOf(f.owner.id)).length;
    await f.db
      .update(schema.organizations)
      .set({ deletionDueAt: new Date() })
      .where(eq(schema.organizations.id, f.org.id));
    await make("dora");
    await make("edu");
    await aiGovernanceTick(deps());
    expect((await noticesOf(f.owner.id)).length).toBe(told);
  });

  test("a review past its date is a notice to the owners", async () => {
    f = await setup();
    await saveImpactAssessment(f.db, f.owner.id, f.org.id, f.agent.id, { answers: answers(), reviewEveryDays: 30 });
    await aiGovernanceTick(deps(), new Date(Date.now() + 31 * 24 * 3600_000));
    expect((await noticesOf(f.owner.id)).map((n) => n.latest.reason)).toContain("assessment_overdue");
  });
});

describe("access reviews", () => {
  test("opens with one item per grant; cut removes the grant; every decision is audited; close needs all", async () => {
    f = await setup();
    const stripe = await connect("stripe");
    const review = await openAccessReview(deps(), f.owner.id, f.org.id);
    await expect(openAccessReview(deps(), f.owner.id, f.org.id)).rejects.toMatchObject({ code: "aiGov.reviewOpen" });
    const detail = await getAccessReview(f.db, f.owner.id, f.org.id, review.id);
    const items = detail.items.filter((i) => i.agentId === f.agent.id);
    expect(items.length).toBe((await listAgentScopes(f.db, f.org.id, f.agent.id)).length);
    const stripeItem = items.find((i) => i.connectionId === stripe.id);
    expect(stripeItem).toMatchObject({ connector: "stripe", cuttable: true, canDecide: true });

    await decideAccessReviewItem(f.db, f.owner.id, f.org.id, stripeItem?.id ?? "", "cut");
    expect((await listAgentScopes(f.db, f.org.id, f.agent.id)).some((g) => g.connectionId === stripe.id)).toBe(false);
    const decided = await f.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "access_review.decided"));
    expect(decided[0]).toMatchObject({ actorType: "person", actorId: f.owner.id, targetId: f.agent.id });

    await expect(closeAccessReview(f.db, f.owner.id, f.org.id, review.id)).rejects.toMatchObject({
      code: "aiGov.reviewUndecided",
    });
    for (const i of (await getAccessReview(f.db, f.owner.id, f.org.id, review.id)).items)
      if (!i.decision) await decideAccessReviewItem(f.db, f.owner.id, f.org.id, i.id, "keep");
    const closed = await closeAccessReview(f.db, f.owner.id, f.org.id, review.id);
    expect(closed).toMatchObject({ status: "done", cut: 1 });
    await expect(
      decideAccessReviewItem(f.db, f.owner.id, f.org.id, stripeItem?.id ?? "", "keep"),
    ).rejects.toMatchObject({ code: "aiGov.reviewClosed" });
  });

  test("cut takes off that grant alone: later grants, who granted the rest and unknown scopes are left as they were", async () => {
    f = await setup();
    const stripe = await connect("stripe");
    // A scope the catalog no longer has, held from before: it never stops a cut of another grant.
    await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "legacy:gone" }], f.owner.id);
    const review = await openAccessReview(deps(), f.owner.id, f.org.id);
    // Granted after the review opened, by someone else: kept untouched by the cut.
    const github = await connect("github");
    const before = await f.db.select().from(schema.agentScopes).where(eq(schema.agentScopes.agentId, f.agent.id));
    const item = (await getAccessReview(f.db, f.owner.id, f.org.id, review.id)).items.find(
      (i) => i.connectionId === stripe.id,
    );
    const admin = await addMember(f.db, f.org.id, "admin");
    await decideAccessReviewItem(f.db, admin.id, f.org.id, item?.id ?? "", "cut");
    const after = await f.db.select().from(schema.agentScopes).where(eq(schema.agentScopes.agentId, f.agent.id));
    expect(after.map((g) => g.id).sort()).toEqual(
      before
        .filter((g) => g.connectionId !== stripe.id)
        .map((g) => g.id)
        .sort(),
    );
    expect(after.some((g) => g.connectionId === github.id)).toBe(true);
    expect(after.find((g) => g.scope === "legacy:gone")?.grantedByUserId).toBe(f.owner.id);
    // Cut again (already gone) is recorded as cut, nothing else changes.
    await decideAccessReviewItem(f.db, admin.id, f.org.id, item?.id ?? "", "cut");
    expect(
      (await f.db.select().from(schema.agentScopes).where(eq(schema.agentScopes.agentId, f.agent.id))).length,
    ).toBe(after.length);
  });

  test("opened on the workspace's cadence by the tick, once per period; 0 opens none", async () => {
    f = await setup();
    const now = new Date("2026-12-08T12:00:00Z");
    await aiGovernanceTick(deps(), now);
    const [first] = await listAccessReviews(f.db, f.owner.id, f.org.id);
    expect(first).toMatchObject({ period: "2026-Q4", status: "open", openedBy: null });
    expect((await noticesOf(f.owner.id)).map((n) => n.latest.reason)).toContain("access_review_open");
    await f.db.update(schema.accessReviews).set({ status: "done" });
    await aiGovernanceTick(deps(), now);
    expect(await listAccessReviews(f.db, f.owner.id, f.org.id)).toHaveLength(1);

    await setAccessReviewCadence(f.db, f.owner.id, f.org.id, 0);
    await aiGovernanceTick(deps(), new Date("2027-02-01T12:00:00Z"));
    expect(await listAccessReviews(f.db, f.owner.id, f.org.id)).toHaveLength(1);
    await expect(setAccessReviewCadence(f.db, f.owner.id, f.org.id, 5)).rejects.toBeInstanceOf(ValidationError);
  });

  test("excludes deny:* rows and denied tool:* allows, and guards legacy deny:* items from cut", async () => {
    f = await setup();
    await grantScopes(
      f.db,
      f.org.id,
      f.agent.id,
      [
        { connectionId: null, scope: "deny:vault_list" },
        { connectionId: null, scope: "deny:run_code" },
        { connectionId: null, scope: "tool:run_code" },
        { connectionId: null, scope: "tool:read_artifact" },
      ],
      f.owner.id,
    );
    const review = await openAccessReview(deps(), f.owner.id, f.org.id);
    const detail = await getAccessReview(f.db, f.owner.id, f.org.id, review.id);
    const scopes = detail.items.filter((i) => i.agentId === f.agent.id).map((i) => i.scope);
    expect(scopes.some((s) => s.startsWith("deny:"))).toBe(false);
    expect(scopes).not.toContain("tool:run_code");
    expect(scopes).toContain("tool:read_artifact");
    // vault:read has only vault_list, which is denied: must not appear as active.
    expect(scopes).not.toContain("vault:read");

    // Simulate a legacy open review containing a raw `deny:vault_list` row: cut must NEVER delete the restriction.
    const [legacyDeny] = await f.db
      .insert(schema.accessReviewItems)
      .values({
        reviewId: review.id,
        orgId: f.org.id,
        agentId: f.agent.id,
        connectionId: null,
        scope: "deny:vault_list",
      })
      .returning();
    if (!legacyDeny) throw new Error("legacy insert failed");
    const withLegacy = await getAccessReview(f.db, f.owner.id, f.org.id, review.id);
    const legacyView = withLegacy.items.find((i) => i.id === legacyDeny.id);
    expect(legacyView).toMatchObject({ cuttable: false, currentlyGranted: false });
    await expect(decideAccessReviewItem(f.db, f.owner.id, f.org.id, legacyDeny.id, "cut")).rejects.toMatchObject({
      code: "aiGov.denyNotCuttable",
    });
    await expect(
      decideAccessReviewItems(f.db, f.owner.id, f.org.id, review.id, { itemIds: [legacyDeny.id], decision: "cut" }),
    ).rejects.toMatchObject({ code: "aiGov.denyNotCuttable" });
    // The restriction row is still intact in agent_scopes.
    expect((await listAgentScopes(f.db, f.org.id, f.agent.id)).some((g) => g.scope === "deny:vault_list")).toBe(true);
  });

  test("right-hand fully denied vault scopes never persist phantom rows and stay out of reviews", async () => {
    f = await setup();
    const dougId =
      (await ensureRightHand(f.db, f.org.id)) ??
      (
        await f.db
          .select({ id: schema.agents.id })
          .from(schema.agents)
          .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, "right_hand")))
      )[0]?.id ??
      "";
    expect(dougId).toBeTruthy();

    // Save with vault:read + vault:write alongside denials of all their tools (as an unrelated cell save might send).
    const tree = await getAgentAccess(f.db, f.owner.id, f.org.id, dougId);
    await setAgentAccess(f.db, f.owner.id, f.org.id, dougId, {
      all: tree.all,
      connectors: {},
      scopes: tree.builtins
        .filter((b) => b.scope !== "" && b.state === "granted")
        .map((b) => ({ connectionId: null, scope: b.scope })),
      tools: {
        allow: [],
        deny: [
          { connectionId: null, name: "vault_list" },
          { connectionId: null, name: "vault_save" },
          { connectionId: null, name: "vault_delete" },
        ],
      },
    });
    const persisted = (await listAgentScopes(f.db, f.org.id, dougId)).map((g) => g.scope);
    expect(persisted).not.toContain("vault:read");
    expect(persisted).not.toContain("vault:write");
    expect(persisted).toEqual(expect.arrayContaining(["deny:vault_list", "deny:vault_save", "deny:vault_delete"]));

    // Even if legacy phantom vault:read / vault:write rows exist alongside denials, openAccessReview excludes them.
    await grantScopes(
      f.db,
      f.org.id,
      dougId,
      [
        { connectionId: null, scope: "vault:read" },
        { connectionId: null, scope: "vault:write" },
      ],
      f.owner.id,
    );
    const review = await openAccessReview(deps(), f.owner.id, f.org.id);
    const detail = await getAccessReview(f.db, f.owner.id, f.org.id, review.id);
    const dougItems = detail.items.filter((i) => i.agentId === dougId);
    expect(dougItems.map((i) => i.scope)).not.toContain("vault:read");
    expect(dougItems.map((i) => i.scope)).not.toContain("vault:write");
    expect(dougItems.some((i) => i.scope === "sandbox:run" && i.currentlyGranted && !i.cuttable)).toBe(true);

    // Legacy review item for Doug's phantom vault:read can be cleanly acknowledged as cut without touching deny:vault_list.
    const [phantomItem] = await f.db
      .insert(schema.accessReviewItems)
      .values({ reviewId: review.id, orgId: f.org.id, agentId: dougId, connectionId: null, scope: "vault:read" })
      .returning();
    if (!phantomItem) throw new Error("phantom insert failed");
    const withPhantom = await getAccessReview(f.db, f.owner.id, f.org.id, review.id);
    expect(withPhantom.items.find((i) => i.id === phantomItem.id)).toMatchObject({
      currentlyGranted: false,
      cuttable: true,
    });
    const cutRes = await decideAccessReviewItem(f.db, f.owner.id, f.org.id, phantomItem.id, "cut");
    expect(cutRes).toMatchObject({ decision: "cut", currentlyGranted: false });
    const afterScopes = (await listAgentScopes(f.db, f.org.id, dougId)).map((g) => g.scope);
    expect(afterScopes).not.toContain("vault:read");
    expect(afterScopes).toContain("deny:vault_list");
  });

  test("live currentlyGranted diff, refresh/sync, batch decide, and cancel + reopen lifecycle", async () => {
    f = await setup();
    const stripe = await connect("stripe");
    const review = await openAccessReview(deps(), f.owner.id, f.org.id);
    const before = await getAccessReview(f.db, f.owner.id, f.org.id, review.id);
    const stripeItem = before.items.find((i) => i.connectionId === stripe.id);
    const driveRead = before.items.find((i) => i.agentId === f.agent.id && i.scope === "drive:read");
    expect(stripeItem?.currentlyGranted).toBe(true);
    expect(driveRead?.currentlyGranted).toBe(true);

    // Decide drive:read as keep, then revoke BOTH drive:read and stripe outside the review, add github, and inject a legacy deny item.
    await decideAccessReviewItem(f.db, f.owner.id, f.org.id, driveRead?.id ?? "", "keep");
    await f.db
      .delete(schema.agentScopes)
      .where(and(eq(schema.agentScopes.orgId, f.org.id), eq(schema.agentScopes.connectionId, stripe.id)));
    await f.db
      .delete(schema.agentScopes)
      .where(
        and(
          eq(schema.agentScopes.orgId, f.org.id),
          eq(schema.agentScopes.agentId, f.agent.id),
          eq(schema.agentScopes.scope, "drive:read"),
        ),
      );
    const github = await connect("github");
    await f.db.insert(schema.accessReviewItems).values({
      reviewId: review.id,
      orgId: f.org.id,
      agentId: f.agent.id,
      connectionId: null,
      scope: "deny:run_code",
    });

    // Live diff reports currentlyGranted: false for revoked scopes before refresh.
    const live = await getAccessReview(f.db, f.owner.id, f.org.id, review.id);
    expect(live.items.find((i) => i.id === stripeItem?.id)?.currentlyGranted).toBe(false);
    expect(live.items.find((i) => i.id === driveRead?.id)?.currentlyGranted).toBe(false);

    // Refresh removes undecided revoked stripe + legacy deny item, keeps decided drive:read, adds new github grant.
    const refreshed = await refreshAccessReview(f.db, f.owner.id, f.org.id, review.id);
    expect(refreshed.added).toBe(1);
    expect(refreshed.removed).toBe(2);
    expect(refreshed.items.some((i) => i.id === stripeItem?.id)).toBe(false);
    expect(refreshed.items.some((i) => i.scope === "deny:run_code")).toBe(false);
    expect(refreshed.items.find((i) => i.id === driveRead?.id)).toMatchObject({
      decision: "keep",
      currentlyGranted: false,
    });
    const githubItem = refreshed.items.find((i) => i.connectionId === github.id);
    expect(githubItem).toMatchObject({ decision: null, currentlyGranted: true });

    // Batch decide cuts multiple items atomically under one audit operation.
    const batchTargetIds = refreshed.items
      .filter((i) => i.agentId === f.agent.id && i.decision === null && i.cuttable)
      .slice(0, 3)
      .map((i) => i.id);
    expect(batchTargetIds.length).toBeGreaterThanOrEqual(2);
    const batch = await decideAccessReviewItems(f.db, f.owner.id, f.org.id, review.id, {
      itemIds: batchTargetIds,
      decision: "cut",
    });
    expect(batch.decided).toBe(batchTargetIds.length);
    for (const id of batchTargetIds) {
      expect(batch.items.find((i) => i.id === id)).toMatchObject({ decision: "cut", currentlyGranted: false });
    }
    const batchAudits = await f.db
      .select({ operationId: schema.auditLog.operationId, action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "access_review.decided"));
    const opIds = new Set(batchAudits.filter((a) => a.operationId !== null).map((a) => a.operationId));
    expect(opIds.size).toBe(1);

    // Cancel discards the open review, audits cancellation, and allows opening a fresh review right away.
    const cancelled = await cancelAccessReview(f.db, f.owner.id, f.org.id, review.id);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.closedBy).toBe(f.owner.id);
    await expect(refreshAccessReview(f.db, f.owner.id, f.org.id, review.id)).rejects.toMatchObject({
      code: "aiGov.reviewClosed",
    });
    await expect(cancelAccessReview(f.db, f.owner.id, f.org.id, review.id)).rejects.toMatchObject({
      code: "aiGov.reviewClosed",
    });
    const [cancelAudit] = await f.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "access_review.cancelled"));
    expect(cancelAudit?.targetId).toBe(review.id);

    const reopened = await openAccessReview(deps(), f.owner.id, f.org.id);
    expect(reopened.status).toBe("open");
    expect(reopened.id).not.toBe(review.id);
  });
});

describe("human oversight and never ask", () => {
  test("the share of sensitive actions a person decided, by agent and month", async () => {
    f = await setup();
    const at = new Date("2026-12-03T10:00:00Z");
    const action = (source: "tool" | "approval") => ({
      orgId: f.org.id,
      agentId: f.agent.id,
      source,
      tool: "send_email",
      createdAt: at,
    });
    await f.db.insert(schema.teamActions).values([action("tool"), action("tool"), action("approval")]);
    const out = await humanOversight(f.db, f.owner.id, f.org.id, { months: 2 }, new Date("2026-12-20T00:00:00Z"));
    expect(out.months).toEqual(["2026-11", "2026-12"]);
    expect(out.rows).toEqual([
      { agentId: f.agent.id, month: "2026-12", sensitive: 3, decidedByPerson: 1, share: 1 / 3 },
    ]);
  });

  test('"Nunca perguntar" needs a reason, kept for Desfazer; agents without one are exceptions', async () => {
    f = await setup();
    await expect(
      updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "never" }),
    ).rejects.toMatchObject({ code: "aiGov.neverAskReasonRequired" });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
      approvalsLevel: "never",
      neverAskReason: "  Only posts to our own test channel  ",
    });
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "risky" });
    // Desfazer: the reason stayed.
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "never" });
    let out = await humanOversight(f.db, f.owner.id, f.org.id);
    expect(out.neverAsk).toEqual([
      expect.objectContaining({ agentId: f.agent.id, reason: "Only posts to our own test channel", exception: false }),
    ]);

    // An agent put on "never" before the rule, with no reason, is listed as an exception.
    await f.db.update(schema.agents).set({ neverAskReason: null }).where(eq(schema.agents.id, f.agent.id));
    out = await humanOversight(f.db, f.owner.id, f.org.id);
    expect(out.neverAsk[0]).toMatchObject({ exception: true, reason: null });
    // Resent unchanged (a form saving the whole agent): no new choice, not refused.
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "never", name: "Renamed" });
    // A reason it has can't be wiped while it never asks.
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { neverAskReason: "Sandbox only" });
    await expect(
      updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "never", neverAskReason: "  " }),
    ).rejects.toMatchObject({ code: "aiGov.neverAskReasonRequired" });
    await f.db.update(schema.agents).set({ neverAskReason: null }).where(eq(schema.agents.id, f.agent.id));

    // The workspace's level: a reason reaches the agents it lands on with none.
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: null });
    await expect(setWorkspaceApprovalsLevel(f.db, f.owner.id, f.org.id, "never")).rejects.toMatchObject({
      code: "aiGov.neverAskReasonRequired",
    });
    await setWorkspaceApprovalsLevel(f.db, f.owner.id, f.org.id, "never", { neverAskReason: "Sandbox workspace" });
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(agent?.neverAskReason).toBe("Sandbox workspace");
  });
});

describe("data to providers", () => {
  test("which provider served which agents each month, with what those agents can reach", async () => {
    f = await setup();
    await connect("stripe");
    const usage = (provider: string, createdAt: Date) => ({
      orgId: f.org.id,
      agentId: f.agent.id,
      provider,
      model: "m",
      requestedModel: "m",
      inputTokens: 1,
      outputTokens: 1,
      costNanoUsd: 1,
      createdAt,
    });
    await f.db
      .insert(schema.usageRecords)
      .values([
        usage("anthropic", new Date("2026-12-02T00:00:00Z")),
        usage("anthropic", new Date("2026-12-05T00:00:00Z")),
        usage("openai", new Date("2026-11-05T00:00:00Z")),
      ]);
    const out = await providerDataFlows(f.db, f.owner.id, f.org.id, { months: 2 }, new Date("2026-12-20T00:00:00Z"));
    expect(out.flows.map((x) => [x.month, x.provider, x.calls, x.agentIds])).toEqual([
      ["2026-11", "openai", 1, [f.agent.id]],
      ["2026-12", "anthropic", 2, [f.agent.id]],
    ]);
    expect(out.flows[1]?.reachableClasses).toContain("finance");
  });
});

describe("incident register", () => {
  test("owners and administrators file and change it; every change is audited", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member");
    await expect(createAiIncident(f.db, member.id, f.org.id, { title: "x", severity: "low" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    const made = await createAiIncident(f.db, f.owner.id, f.org.id, {
      title: "Agent emailed the wrong client",
      severity: "high",
      cause: "Ambiguous contact name",
      links: [{ auditId: "0193a000-0000-7000-8000-000000000001", operationId: null }],
    });
    expect(made).toMatchObject({ status: "open", system: false, links: [expect.objectContaining({})] });
    const closed = await updateAiIncident(f.db, f.owner.id, f.org.id, made.id, {
      status: "closed",
      fix: "Recipient confirmed",
      prevention: "Outbound allowlist",
    });
    expect(closed).toMatchObject({ status: "closed", closedBy: f.owner.id, fix: "Recipient confirmed" });
    const audits = await f.db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.targetId, made.id));
    expect(audits.map((a) => a.action).sort()).toEqual(["ai.incident_filed", "ai.incident_updated"]);
  });

  test("the twin loop is filed once per workspace, by the system", async () => {
    f = await setup();
    const incident = {
      title: "Twin sync loop",
      severity: "high" as const,
      cause: "c",
      fix: "x",
      prevention: "p",
      operation: "0193a000-0000-7000-8000-0000000000aa",
    };
    expect(await fileTwinLoopIncident(f.db, f.org.id, incident)).toEqual(expect.any(String));
    expect(await fileTwinLoopIncident(f.db, f.org.id, incident)).toBeNull();
    const list = await listAiIncidents(f.db, f.owner.id, f.org.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ system: true, status: "closed", openedBy: null });
    expect(list[0]?.links).toEqual([{ auditId: null, operationId: incident.operation }]);
  });

  test("operational incidents match Data Foundation counts, list open first and enforce governance access", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member");
    await expect(listOperationalIncidents(f.db, member.id, f.org.id)).rejects.toBeInstanceOf(ForbiddenError);

    const now = new Date("2026-12-12T12:00:00Z");
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
    await f.db.insert(schema.teamIncidents).values([
      {
        orgId: f.org.id,
        targetAgentId: f.agent.id,
        channelId: f.general.id,
        kind: "failed",
        errorCode: "run.timeout",
        detail: "Timed out waiting for tool",
        status: "reported",
        retryCount: 1,
        createdAt: daysAgo(2),
        updatedAt: daysAgo(2),
      },
      {
        orgId: f.org.id,
        targetAgentId: f.agent.id,
        channelId: f.general.id,
        kind: "routine_failed",
        errorCode: "run.no_ai",
        detail: "Routine could not reach model",
        status: "escalated",
        retryCount: 2,
        createdAt: daysAgo(40),
        updatedAt: daysAgo(40),
      },
      {
        orgId: f.org.id,
        targetAgentId: f.agent.id,
        channelId: f.general.id,
        kind: "stalled",
        errorCode: null,
        detail: "Recovered after retry",
        status: "resolved",
        retryCount: 1,
        createdAt: daysAgo(1),
        updatedAt: daysAgo(0.5),
      },
      {
        orgId: f.org.id,
        targetAgentId: f.agent.id,
        channelId: f.general.id,
        kind: "could_not_start",
        errorCode: "run.budget_exceeded",
        detail: "Muted burst",
        status: "muted",
        retryCount: 0,
        createdAt: daysAgo(3),
        updatedAt: daysAgo(3),
      },
    ]);

    const res = await listOperationalIncidents(f.db, f.owner.id, f.org.id, now);
    // 3 operational incidents in the last 30 days (40-day-old one excluded from recentTotal, included in openCount).
    expect(res.operationalSummary).toEqual({ recentTotal: 3, openCount: 2, windowDays: 30 });
    expect(res.operationalIncidents).toHaveLength(4);
    // Open incidents come first (newest open first), then resolved/muted (newest first).
    expect(res.operationalIncidents.map((i) => i.status)).toEqual(["reported", "escalated", "resolved", "muted"]);
    expect(res.operationalIncidents[0]).toMatchObject({
      agentId: f.agent.id,
      agentName: f.agent.name,
      kind: "failed",
      errorCode: "run.timeout",
      summary: "Timed out waiting for tool",
      retryCount: 1,
      resolvedAt: null,
    });
    expect(res.operationalIncidents[2]?.resolvedAt).toBe(daysAgo(0.5).toISOString());
    expect(res.operationalIncidents[3]?.resolvedAt).toBeNull();

    const direct = await operationalIncidentsOf(f.db, f.org.id, now);
    expect(direct.operationalSummary).toEqual(res.operationalSummary);
  });
});
