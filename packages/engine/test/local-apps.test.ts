import { afterEach, describe, expect, test } from "bun:test";
import type { BlockSpec } from "@talos/ui/blocks/spec";
import {
  addChannelMember,
  createArtifact,
  createChannel,
  createOrganization,
  deleteArtifact,
  ForbiddenError,
  getLocalApp,
  getLocalAppDocument,
  LOCAL_APP_VERSIONS,
  listLocalApps,
  NotFoundError,
  removeLocalApp,
  restoreStarterLocalApp,
  STARTER_APPS,
  saveLocalApp,
  updateArtifact,
  updateLocalApp,
  ValidationError,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const cur = f;
  f = undefined as unknown as Fixture;
  await cur?.close();
});

const depsOf = (fx: Fixture) => ({
  db: fx.db,
  pubsub: fx.pubsub,
  artifacts: fx.artifactDeps,
});

const SPEC: BlockSpec = {
  data: { cost: 10 },
  compute: { margin: "price - cost" },
  parts: [{ type: "slider", name: "price", label: "Price", min: 10, max: 50, step: 1, value: 20, format: "brl" }],
};

describe("local apps (workspace mini-apps)", () => {
  test("auto-seeds 4 removable starters per workspace and remembers tombstones", async () => {
    f = await setup();
    const initial = await listLocalApps(depsOf(f), f.owner.id, f.org.id);
    expect(initial).toHaveLength(STARTER_APPS.length);
    expect(initial.every((a) => a.sample)).toBe(true);
    expect(initial.map((a) => a.name).sort()).toEqual(["BigTable", "Cohort Studio", "Fleet Telemetry", "Ledger"]);

    const ledger = initial.find((a) => a.id === "la_starter_ledger__")!;
    await removeLocalApp(depsOf(f), f.owner.id, f.org.id, ledger.id);

    const afterRemove = await listLocalApps(depsOf(f), f.owner.id, f.org.id);
    expect(afterRemove).toHaveLength(STARTER_APPS.length - 1);
    expect(afterRemove.some((a) => a.id === ledger.id)).toBe(false);

    const restored = await restoreStarterLocalApp(depsOf(f), f.owner.id, f.org.id, ledger.id);
    expect(restored.id).toBe(ledger.id);
    expect(restored.sample).toBe(true);
    expect(await listLocalApps(depsOf(f), f.owner.id, f.org.id)).toHaveLength(STARTER_APPS.length);
  });

  test("saves HTML artifacts & HTML live blocks idempotently and rejects non-HTML kinds", async () => {
    f = await setup();
    const actor = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };

    const htmlArt = await createArtifact(f.artifactDeps, actor, f.org.id, {
      title: "Revenue Tracker",
      channelId: f.general.id,
      content: { kind: "html", html: "<!doctype html><h1>Revenue</h1>", uses: ["state", "github:pull_request_read"] },
    });
    const blockArt = await createArtifact(f.artifactDeps, actor, f.org.id, {
      title: "Interactive Calculator",
      channelId: f.general.id,
      content: { kind: "block", subtitle: "Quick", html: "<button>Calc</button>", uses: ["state"] },
    });
    const docArt = await createArtifact(f.artifactDeps, actor, f.org.id, {
      title: "Notes",
      channelId: f.general.id,
      content: { kind: "document", markdown: "# Notes" },
    });
    const specBlock = await createArtifact(f.artifactDeps, actor, f.org.id, {
      title: "Spec Only",
      channelId: f.general.id,
      content: { kind: "block", spec: SPEC },
    });

    await expect(saveLocalApp(depsOf(f), f.owner.id, f.org.id, { artifactId: docArt.id })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(saveLocalApp(depsOf(f), f.owner.id, f.org.id, { artifactId: specBlock.id })).rejects.toBeInstanceOf(
      ValidationError,
    );

    const first = await saveLocalApp(depsOf(f), f.owner.id, f.org.id, { artifactId: htmlArt.id });
    expect(first.created).toBe(true);
    expect(first.app.name).toBe("Revenue Tracker");
    expect(first.app.uses).toEqual(["state", "github:pull_request_read"]);
    expect(first.app.agentId).toBe(f.agent.id);

    const repeat = await saveLocalApp(depsOf(f), f.owner.id, f.org.id, { artifactId: htmlArt.id });
    expect(repeat.created).toBe(false);
    expect(repeat.app.id).toBe(first.app.id);

    const second = await saveLocalApp(depsOf(f), f.owner.id, f.org.id, { artifactId: blockArt.id });
    expect(second.created).toBe(true);
    const doc = await getLocalAppDocument(depsOf(f), f.owner.id, f.org.id, second.app.id);
    expect(doc.html).toContain("<button>Calc</button>");
    expect(doc.can).toEqual({ state: true, connectors: false });
  });

  test("rename, version pinning, artifact auto-sync >20 versions with pin retention, and source deletion survival", async () => {
    f = await setup();
    const actor = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    const art = await createArtifact(f.artifactDeps, actor, f.org.id, {
      title: "Metrics",
      channelId: f.general.id,
      content: { kind: "html", html: "<h1>v1</h1>", uses: ["state"] },
    });

    const { app } = await saveLocalApp(depsOf(f), f.owner.id, f.org.id, { artifactId: art.id });
    const renamed = await updateLocalApp(depsOf(f), f.owner.id, f.org.id, app.id, { name: "  Metrics\n  Pro  " });
    expect(renamed.name).toBe("Metrics Pro");

    await updateLocalApp(depsOf(f), f.owner.id, f.org.id, app.id, { pinnedRev: 1 });

    // Bump source artifact 25 times: newest 20 revisions kept + pinnedRev (1) preserved.
    for (let i = 2; i <= 26; i++) {
      await updateArtifact(f.artifactDeps, actor, f.org.id, art.id, {
        content: { kind: "html", html: `<h1>v${i}</h1>`, uses: ["state"] },
      });
    }

    const updated = await getLocalApp(depsOf(f), f.owner.id, f.org.id, app.id);
    expect(updated.latestRev).toBe(26);
    expect(updated.pinnedRev).toBe(1);
    expect(updated.activeRev).toBe(1);
    expect(updated.versions.some((v) => v.rev === 1)).toBe(true);
    expect(updated.versions.some((v) => v.rev === 2)).toBe(false);
    expect(updated.versions.length).toBeLessThanOrEqual(LOCAL_APP_VERSIONS + 1);

    const pinnedDoc = await getLocalAppDocument(depsOf(f), f.owner.id, f.org.id, app.id);
    expect(pinnedDoc.rev).toBe(1);
    expect(pinnedDoc.html).toContain("<h1>v1</h1>");

    await updateLocalApp(depsOf(f), f.owner.id, f.org.id, app.id, { pinnedRev: null });
    const unpinnedDoc = await getLocalAppDocument(depsOf(f), f.owner.id, f.org.id, app.id);
    expect(unpinnedDoc.rev).toBe(26);
    expect(unpinnedDoc.html).toContain("<h1>v26</h1>");

    // Source deletion leaves the saved mini-app intact.
    await deleteArtifact(f.artifactDeps, f.owner.id, f.org.id, art.id);
    const afterSourceDelete = await getLocalApp(depsOf(f), f.owner.id, f.org.id, app.id);
    expect(afterSourceDelete.sourceExists).toBe(false);
    const survivingDoc = await getLocalAppDocument(depsOf(f), f.owner.id, f.org.id, app.id);
    expect(survivingDoc.html).toContain("<h1>v26</h1>");
  });

  test("enforces multi-tenant isolation and private-channel / owner permissions", async () => {
    f = await setup();
    const bob = await addMember(f.db, f.org.id, "member", "Bob");
    const carol = await addMember(f.db, f.org.id, "member", "Carol");

    const priv = await createChannel(f.db, f.owner.id, f.org.id, { name: "secret-lab", visibility: "private" });
    await addChannelMember(f.db, f.owner.id, f.org.id, priv.id, { userId: bob.id });

    const art = await createArtifact(f.artifactDeps, { type: "person", userId: bob.id }, f.org.id, {
      title: "Secret App",
      channelId: priv.id,
      content: { kind: "html", html: "<h1>Secret</h1>" },
    });

    const { app } = await saveLocalApp(depsOf(f), bob.id, f.org.id, { artifactId: art.id });

    // Carol is not in the private channel and does not own the app.
    const carolList = await listLocalApps(depsOf(f), carol.id, f.org.id);
    expect(carolList.some((a) => a.id === app.id)).toBe(false);
    await expect(getLocalApp(depsOf(f), carol.id, f.org.id, app.id)).rejects.toBeInstanceOf(NotFoundError);

    // Owner is workspace admin: sees and can manage, while Bob (ownerUserId) can rename/remove.
    const ownerView = await getLocalApp(depsOf(f), f.owner.id, f.org.id, app.id);
    expect(ownerView.id).toBe(app.id);

    // A public channel app is visible to Carol, but Carol cannot rename or remove Bob's app.
    const pubArt = await createArtifact(f.artifactDeps, { type: "person", userId: bob.id }, f.org.id, {
      title: "Public App",
      channelId: f.general.id,
      content: { kind: "html", html: "<h1>Pub</h1>" },
    });
    const { app: pubApp } = await saveLocalApp(depsOf(f), bob.id, f.org.id, { artifactId: pubArt.id });
    const carolPub = await getLocalApp(depsOf(f), carol.id, f.org.id, pubApp.id);
    expect(carolPub.canChange).toBe(false);
    await expect(updateLocalApp(depsOf(f), carol.id, f.org.id, pubApp.id, { name: "Hijack" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(removeLocalApp(depsOf(f), carol.id, f.org.id, pubApp.id)).rejects.toBeInstanceOf(ForbiddenError);

    // Cross-org isolation.
    const { organization: otherOrg } = await createOrganization(f.db, bob.id, { name: "Other Org" });
    await expect(getLocalApp(depsOf(f), bob.id, otherOrg.id, pubApp.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});
