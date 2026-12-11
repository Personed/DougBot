import { afterEach, describe, expect, test } from "bun:test";
import {
  createFakeUpstreamProxy,
  createFakeZimMediaProxy,
  EGRESS_UPSTREAM_PROTOCOL,
  type ServerFrame,
} from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  createEgressFetch,
  createFixedIp,
  createLocalKeyWrapper,
  createMachineHub,
  type EgressRelay,
  type MachineHub,
  usesFixedIp,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";

let f: Fixture;
const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  await f?.close();
});

const keyWrappers = [createLocalKeyWrapper("fixed-ip-test-secret-0123456789abcdef")];

function build(media = createFakeZimMediaProxy(), hub?: () => MachineHub | null) {
  const fixed = createFixedIp({ db: f.db, media, keyWrappers, ...(hub ? { hub } : {}) });
  return { media, fixed };
}

const settings = async () =>
  (await f.db.select().from(schema.organizationSettings).where(eq(schema.organizationSettings.orgId, f.org.id)))[0];

describe("the switch", () => {
  test("an owner turns it on: the first month charged, its credentials sealed, never in the view", async () => {
    f = await setup();
    const { media, fixed } = build();
    const view = await fixed.set(f.owner.id, f.org.id, true);
    expect(view).toMatchObject({ available: true, on: true, status: "on", country: "BR", editable: true });
    expect(view.renewsAt).toBeString();
    expect(media.credits.get(f.org.id)).toBe(500);
    const text = JSON.stringify(view);
    for (const secret of ["secret-1", "zim-1", "br1.proxy.test"]) expect(text).not.toContain(secret);
    // Stored sealed: the password isn't anywhere in the row.
    const row = await settings();
    expect(row?.fixedIp).toBe(true);
    expect(JSON.stringify(row?.fixedIpProxy)).not.toContain("secret-1");
    expect(await fixed.upstream(f.org.id)).toMatchObject({ host: "br1.proxy.test", username: "zim-1" });
    // Audited without a credential.
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "fixed_ip.changed"));
    expect(audit[0]?.details).toEqual({ on: true, status: "on" });
  });

  test("off: the wallet stops it and nothing chains to it any more", async () => {
    f = await setup();
    const { media, fixed } = build();
    await fixed.set(f.owner.id, f.org.id, true);
    const view = await fixed.set(f.owner.id, f.org.id, false);
    expect(view).toMatchObject({ on: false, status: "off", country: null });
    expect(await fixed.upstream(f.org.id)).toBeNull();
    expect((await settings())?.fixedIpProxy).toBeNull();
    expect(media.calls).toContain(`off ${f.org.id}`);
  });

  test("not enough credits or no address free: on, with the reason, and no way out through it", async () => {
    f = await setup();
    const media = createFakeZimMediaProxy({ credits: 100 });
    const { fixed } = build(media);
    expect(await fixed.set(f.owner.id, f.org.id, true)).toMatchObject({ on: true, status: "no_credit" });
    expect(await fixed.upstream(f.org.id)).toBeNull();
    media.failNext(409, "none_available");
    expect(await fixed.set(f.owner.id, f.org.id, true)).toMatchObject({ status: "none_available" });
    // Credits bought: trying again turns it on.
    media.credits.set(f.org.id, 1000);
    expect(await fixed.set(f.owner.id, f.org.id, true)).toMatchObject({ status: "on" });
  });

  test("only owners and administrators change it; every member reads it", async () => {
    f = await setup();
    const { fixed } = build();
    const rui = await addMember(f.db, f.org.id, "member", "rui");
    const sam = await addMember(f.db, f.org.id, "admin", "sam");
    await expect(fixed.set(rui.id, f.org.id, true)).rejects.toMatchObject({ name: "ForbiddenError" });
    expect(await fixed.view(rui.id, f.org.id)).toMatchObject({ editable: false, on: false });
    expect(await fixed.set(sam.id, f.org.id, true)).toMatchObject({ on: true });
  });

  test("a server without the wallet: unavailable, refused", async () => {
    f = await setup();
    const fixed = createFixedIp({ db: f.db, media: null, keyWrappers });
    expect(await fixed.view(f.owner.id, f.org.id)).toMatchObject({ available: false, status: "off" });
    await expect(fixed.set(f.owner.id, f.org.id, true)).rejects.toMatchObject({ code: "fixed_ip.unavailable" });
    expect(await fixed.upstream(f.org.id)).toBeNull();
  });

  test("failing: swapped for free, at most every half hour", async () => {
    f = await setup();
    const { media, fixed } = build();
    await fixed.set(f.owner.id, f.org.id, true);
    expect(await fixed.failing(f.org.id)).toBe(true);
    expect(await fixed.upstream(f.org.id)).toMatchObject({ host: "br2.proxy.test" });
    expect(await fixed.failing(f.org.id)).toBe(false);
    expect(media.calls.filter((c) => c.startsWith("replace"))).toEqual([`replace:unreachable ${f.org.id}`]);
    expect(media.credits.get(f.org.id)).toBe(500);
  });
});

test("which computers chain to it: the workspace's own, never a person's own", () => {
  expect(usesFixedIp({ kind: "managed", belongsToWorkspace: false, egressShare: false })).toBe(true);
  expect(usesFixedIp({ kind: "host", belongsToWorkspace: false, egressShare: false })).toBe(true);
  expect(usesFixedIp({ kind: "connected", belongsToWorkspace: true, egressShare: false })).toBe(true);
  expect(usesFixedIp({ kind: "connected", belongsToWorkspace: true, egressShare: true })).toBe(false);
  expect(usesFixedIp({ kind: "connected", belongsToWorkspace: false, egressShare: false })).toBe(false);
});

describe("the computers", () => {
  test("a workspace computer gets it in its welcome and when it changes, an older or a person's one never", async () => {
    f = await setup();
    let fixedRef: ReturnType<typeof createFixedIp> | null = null;
    const hub = createMachineHub({
      db: f.db,
      pubsub: f.pubsub,
      replicaId: "replica-ip",
      egressUpstream: (orgId) => fixedRef?.upstream(orgId) ?? Promise.resolve(null),
    });
    const { fixed } = build(undefined, () => hub);
    fixedRef = fixed;
    const deps = { db: f.db, pubsub: f.pubsub };
    const vps = await pairMachine(deps, f.owner.id, f.org.id, { name: "VPS", ...RUNNER });
    const laptop = await pairMachine(deps, f.owner.id, f.org.id, { name: "Laptop", ...RUNNER });
    await f.db
      .update(schema.machines)
      .set({ belongsToWorkspace: true, egressShare: false })
      .where(eq(schema.machines.id, vps.machineId));
    await fixed.set(f.owner.id, f.org.id, true);

    const welcome = (r: { sent: ServerFrame[] }) => r.sent.find((frame) => frame.type === "welcome");
    const runner = fakeRunner(hub);
    await runner.hello(vps.token);
    expect(welcome(runner)).toMatchObject({ egressUpstream: { host: "br1.proxy.test", password: "secret-1" } });
    const own = fakeRunner(hub);
    await own.hello(laptop.token);
    expect(welcome(own)).not.toHaveProperty("egressUpstream");

    // Turned off: told at once, with nothing; and no `machine_rpc` row ever holds the credentials.
    await fixed.set(f.owner.id, f.org.id, false);
    const pushes = runner.sent.flatMap((frame) =>
      frame.type === "request" && frame.op === "egress.upstream" ? [frame.upstream] : [],
    );
    expect(pushes.at(-1)).toBeNull();
    const rows = await f.db.select().from(schema.machineRpc);
    expect(JSON.stringify(rows)).not.toContain("secret-1");
    // An app older than the fixed IP never gets it.
    await fixed.set(f.owner.id, f.org.id, true);
    const old = fakeRunner(hub);
    await old.hello(vps.token, { protocol: EGRESS_UPSTREAM_PROTOCOL - 1 });
    expect(welcome(old)).not.toHaveProperty("egressUpstream");
    // Its failures make the server ask for another address.
    let asked = 0;
    const hub2 = createMachineHub({
      db: f.db,
      pubsub: f.pubsub,
      replicaId: "replica-ip2",
      egressUpstreamFailed: () => asked++,
    });
    const r2 = fakeRunner(hub2);
    await r2.hello(vps.token);
    await hub2.message(r2.conn, JSON.stringify({ type: "egress.upstream_failed" }));
    expect(asked).toBe(1);
  });
});

describe("the server's own reads", () => {
  test("the way out: a lent computer first, then the fixed IP, null with neither", async () => {
    f = await setup();
    const { fixed } = build();
    const up = createFakeUpstreamProxy("http", { username: "zim-1", password: "secret-1" });
    closers.push(up.close);
    const port = await up.ready;
    const noLender: Pick<EgressRelay, "connect" | "lending"> = {
      lending: async () => false,
      connect: () => {
        throw new Error("not lent");
      },
    };
    const egress = createEgressFetch(noLender, {
      upstream: async (orgId) => {
        const u = await fixed.upstream(orgId);
        return u ? { ...u, host: "127.0.0.1", port } : null;
      },
      resolveHost: async () => ["93.184.216.34"],
    });
    expect(await egress.wayOut(f.org.id)).toBeNull();
    await fixed.set(f.owner.id, f.org.id, true);
    const open = await egress.wayOut(f.org.id);
    expect(open).not.toBeNull();
    // The request reaches the fake proxy as a CONNECT to the site, with its credentials.
    await open?.("https://example.com.br/").catch(() => null);
    expect(up.seen).toEqual([{ host: "example.com.br", port: 443 }]);
  });

  test("a private address never goes through the fixed IP", async () => {
    f = await setup();
    const { fixed } = build();
    await fixed.set(f.owner.id, f.org.id, true);
    const up = createFakeUpstreamProxy("socks5", { username: "zim-1", password: "secret-1" });
    closers.push(up.close);
    const port = await up.ready;
    const egress = createEgressFetch(
      { lending: async () => false, connect: () => ({}) as never },
      {
        upstream: async (orgId) => {
          const u = await fixed.upstream(orgId);
          return u ? { ...u, protocol: "socks5", host: "127.0.0.1", port } : null;
        },
        resolveHost: async () => ["10.0.0.5"],
      },
    );
    const open = await egress.fixedFetch(f.org.id);
    await open?.("https://intranet.example/").catch(() => null);
    expect(up.seen).toEqual([]);
  });
});
