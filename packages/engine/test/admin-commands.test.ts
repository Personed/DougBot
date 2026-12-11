import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, schema } from "@talos/db";
import {
  ADMIN_DOOR,
  ADMIN_DOOR_MISSING,
  type AdminTicket,
  adminMachineKey,
  adminTicket,
  adminTicketText,
  drainOutbox,
  postPersonMessage,
  type ToolContext,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { connectedComputer } from "./machine-fixtures";

const MASTER = "a-test-key-that-is-long-enough-for-the-schema-0123";
const WHY = "The person asked to raise the cap and only the trafego user may run its script.";
const DOOR_SOURCE = path.resolve(import.meta.dir, "../../../scripts/host/talos-admin.py");

describe("the administrator door (scripts/host/talos-admin.py)", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  /** The door as installed, but with its key file and state in a folder of the test's own. */
  function door(keyLines: string) {
    dir = mkdtempSync(path.join(tmpdir(), "talos-admin-"));
    const source = readFileSync(DOOR_SOURCE, "utf8")
      .replace('KEY_FILE = "/etc/talos/admin.key"', `KEY_FILE = ${JSON.stringify(path.join(dir, "admin.key"))}`)
      .replace('STATE_DIR = "/var/lib/talos-admin"', `STATE_DIR = ${JSON.stringify(path.join(dir, "state"))}`);
    writeFileSync(path.join(dir, "door.py"), source);
    writeFileSync(path.join(dir, "admin.key"), keyLines);
    return (ticket: unknown) => {
      const file = path.join(dir, `t-${crypto.randomUUID()}.json`);
      writeFileSync(file, JSON.stringify(ticket));
      const r = Bun.spawnSync(["python3", "-I", path.join(dir, "door.py"), file], { stdin: "ignore" });
      return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
    };
  }

  test("runs a signed script once; refuses a changed, foreign, expired or reused ticket", () => {
    const machine = crypto.randomUUID();
    const run = door(`other-machine 00\n${machine} ${adminMachineKey(MASTER, machine)}\n`);
    const ticket = adminTicket({ master: MASTER, machineId: machine, script: "echo hi; exit 3", timeoutSeconds: 30 });
    expect(run(ticket)).toMatchObject({ code: 3, out: "hi\n" });
    expect(run(ticket)).toMatchObject({ code: 126, err: "talos-admin: this approval was already used\n" });

    const fresh = adminTicket({ master: MASTER, machineId: machine, script: "echo ok", timeoutSeconds: 30 });
    const changed: AdminTicket = { ...fresh, script: "echo pwned" };
    expect(run(changed).err).toContain("the signature doesn't match");
    const otherKey = adminTicket({ master: `${MASTER}x`, machineId: machine, script: "echo ok", timeoutSeconds: 30 });
    expect(run(otherKey).err).toContain("the signature doesn't match");
    const foreign = adminTicket({
      master: MASTER,
      machineId: crypto.randomUUID(),
      script: "echo ok",
      timeoutSeconds: 30,
    });
    expect(run(foreign).err).toContain("not set up for this workspace");
    const old = adminTicket({
      master: MASTER,
      machineId: machine,
      script: "echo ok",
      timeoutSeconds: 30,
      now: new Date(Date.now() - 10 * 60_000),
    });
    expect(run(old).err).toContain("the approval expired");
    expect(run({ v: 2 }).err).toContain("unknown ticket");
    // The script runs with no input: a prompt is answered inside it.
    const prompt = adminTicket({
      master: MASTER,
      machineId: machine,
      script: "read -r a || echo no-input; printf 'confirmo\\n' | (read -r b; echo got $b)",
      timeoutSeconds: 30,
    });
    expect(run(prompt)).toMatchObject({ code: 0, out: "no-input\ngot confirmo\n" });
  });

  test("stops a script at its timeout", () => {
    const machine = crypto.randomUUID();
    const run = door(`${machine} ${adminMachineKey(MASTER, machine)}\n`);
    const slow = adminTicket({ master: MASTER, machineId: machine, script: "sleep 30", timeoutSeconds: 1 });
    expect(run(slow)).toMatchObject({ code: 124, err: "talos-admin: stopped after 1 s\n" });
  });
});

describe("run_as_admin", () => {
  let f: Fixture;
  afterEach(async () => {
    await f?.machineHub?.stop();
    const current = f;
    f = undefined as unknown as Fixture;
    await current?.close();
  });

  async function runCtx(): Promise<ToolContext> {
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi",
    });
    await drainOutbox(f.db, f.handlers);
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, msg.id));
    if (!run) throw new Error("no run");
    return {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: f.general.id,
      threadRootId: run.threadRootId,
      triggerMessageId: msg.id,
    };
  }

  test("offered only with the server's key", async () => {
    f = await setup({ machines: true, reply: () => ({ chunks: ["ok"] }) });
    await connectedComputer(f);
    expect((await f.tools?.list(await runCtx()))?.map((t) => t.name)).not.toContain("run_as_admin");
  });

  test("always one card, even for an agent that never asks; approved by who controls computers, it runs signed", async () => {
    f = await setup({ machines: true, adminCommandKey: MASTER, reply: () => ({ chunks: ["ok"] }) });
    const { runner } = await connectedComputer(f, {
      exec: (req) => ({ exitCode: 0, stdout: `ran ${req.approved === true}`, stderr: "" }),
    });
    await f.db.update(schema.agents).set({ approvalsLevel: "never" }).where(eq(schema.agents.id, f.agent.id));
    const ctx = await runCtx();
    expect((await f.tools?.list(ctx))?.map((t) => t.name)).toContain("run_as_admin");
    const script = "printf 'confirmo\\n' | sudo -u trafego /srv/app/raise-cap 100";
    const asked = await f.tools?.invoke(ctx, {
      toolUseId: crypto.randomUUID(),
      name: "run_as_admin",
      input: { script, why: WHY },
    });
    if (asked?.type !== "approval") throw new Error(`expected an approval, got ${asked?.type}`);
    expect(asked.approval).toMatchObject({ tool: "run_as_admin", why: WHY, params: { script } });
    const execs = () => runner.sent.filter((s) => s.type === "request" && s.op === "exec");
    expect(execs()).toHaveLength(0);

    // Approved by a member who doesn't control computers: nothing reaches the computer.
    const member = await addMember(f.db, f.org.id, "member", "Bia");
    const byMember = await f.tools?.executeApproved(ctx, {
      ...asked.approval,
      status: "approved",
      decidedByUserId: member.id,
    });
    expect(byMember).toMatchObject({ isError: true, data: { code: "admin.approver" } });
    expect(execs()).toHaveLength(0);

    const asked2 = await f.tools?.invoke(ctx, {
      toolUseId: crypto.randomUUID(),
      name: "run_as_admin",
      input: { script, why: WHY },
    });
    if (asked2?.type !== "approval") throw new Error(`expected an approval, got ${asked2?.type}`);
    const ran = await f.tools?.executeApproved(ctx, {
      ...asked2.approval,
      status: "approved",
      decidedByUserId: f.owner.id,
    });
    expect(ran?.content).toContain("ran true");
    const [exec] = execs() as unknown as { command: string; approved?: boolean }[];
    expect(exec?.approved).toBe(true);
    const file = exec?.command.match(/^sudo -n (\S+) (\.agentes\/admin-[0-9a-f]{32}\.json);/);
    expect(file?.[1]).toBe(ADMIN_DOOR);
    const key = [...runner.files.keys()].find((k) => k.endsWith(file?.[2] ?? "?")) as string;
    const ticket = JSON.parse(new TextDecoder().decode(runner.files.get(key))) as AdminTicket;
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(ticket).toMatchObject({ v: 1, machine: agent?.machineId, script, timeout: 300 });
    // Signed with that computer's own key, over the exact script: what the door checks.
    const { sig, v: _v, ...body } = ticket;
    const machineKey = adminMachineKey(MASTER, ticket.machine);
    expect(sig).toBe(createHmac("sha256", machineKey).update(adminTicketText(body)).digest("hex"));
  });

  test("a computer without the door: the agent hears to say so, never the command", async () => {
    f = await setup({ machines: true, adminCommandKey: MASTER, reply: () => ({ chunks: ["ok"] }) });
    await connectedComputer(f, {
      exec: () => ({ exitCode: 1, stdout: "", stderr: "sudo: a password is required\n" }),
    });
    const ctx = await runCtx();
    const asked = await f.tools?.invoke(ctx, {
      toolUseId: crypto.randomUUID(),
      name: "run_as_admin",
      input: { script: "systemctl restart app", why: WHY },
    });
    if (asked?.type !== "approval") throw new Error(`expected an approval, got ${asked?.type}`);
    const ran = await f.tools?.executeApproved(ctx, {
      ...asked.approval,
      status: "approved",
      decidedByUserId: f.owner.id,
    });
    expect(ran).toMatchObject({ isError: true, content: ADMIN_DOOR_MISSING });
  });
});
