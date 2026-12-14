import { describe, expect, test } from "bun:test";
import type { WorkItem } from "@talos/client/lib/working";
import { actionWord, rowStatus, stoppedByLimit } from "../../src/features/chats/row-status";

const work = (plan: WorkItem["plan"]): WorkItem =>
  ({
    key: "w",
    agentId: "a",
    kind: "run",
    what: "Cortando o vídeo",
    channelId: "c",
    threadId: null,
    where: { kind: "dm", name: null },
    missionId: null,
    plan,
  }) as WorkItem;
const idle = { state: undefined, limited: false, line: null, working: false } as const;

describe("what an agent's row says at its right (the owner's reference of 4 December 2026)", () => {
  test("a run parked on a spent quota is paused by the limit, never by a provider that is down", () => {
    const line = { by: "wait", kind: "provider_down", text: null } as const;
    expect(rowStatus({ ...idle, line })).toEqual({ kind: "paused", reason: "provider" });
    expect(rowStatus({ ...idle, line: { ...line, quota: {} } })).toEqual({ kind: "paused", reason: "limit" });
  });

  test("waiting on you comes first, as the pending action's own word, else its kind's", () => {
    const href = "/approval/x" as never;
    expect(
      rowStatus({ ...idle, state: { kind: "waiting", wait: "approval", title: "Publicar instagram", href } }),
    ).toEqual({ kind: "action", label: "Publicar", wait: "approval", href });
    // Not a word to press: the button says "Aprovar" (the kind's word, `label` null).
    expect(rowStatus({ ...idle, state: { kind: "waiting", wait: "approval", title: "R$ 40 em anúncio" } })).toEqual({
      kind: "action",
      label: null,
      wait: "approval",
      href: null,
    });
    // A question's or a mission's title isn't a verb: always the kind's word.
    expect(rowStatus({ ...idle, state: { kind: "waiting", wait: "question", title: "Qual capa?" } })).toMatchObject({
      label: null,
      wait: "question",
    });
    // It waits on you even while it is stopped.
    expect(
      rowStatus({ ...idle, limited: true, state: { kind: "waiting", wait: "approval", title: "Enviar e-mail" } }),
    ).toMatchObject({ kind: "action", label: "Enviar" });
  });

  test("then what stopped it: its account's limit, its status line's out of office, its computer", () => {
    expect(rowStatus({ ...idle, limited: true })).toEqual({ kind: "paused", reason: "limit" });
    expect(rowStatus({ ...idle, line: { by: "auto", kind: "provider_down", text: null } })).toEqual({
      kind: "paused",
      reason: "provider",
    });
    expect(rowStatus({ ...idle, line: { by: "auto", kind: "out_of_budget", text: null } })).toEqual({
      kind: "paused",
      reason: "budget",
    });
    expect(rowStatus({ ...idle, state: { kind: "computer", computer: "MacBook Air" } })).toEqual({
      kind: "paused",
      reason: "computer",
      computer: "MacBook Air",
    });
    // Stopped wins over its work under way.
    expect(
      rowStatus({ ...idle, limited: true, state: { kind: "working", work: work({ done: 1, total: 2 }) } }),
    ).toEqual({ kind: "paused", reason: "limit" });
  });

  test("a percentage only where a plan counts its steps, never made up", () => {
    expect(
      rowStatus({ ...idle, working: true, state: { kind: "working", work: work({ done: 24, total: 25 }) } }),
    ).toEqual({ kind: "progress", percent: 96 });
    expect(rowStatus({ ...idle, working: true, state: { kind: "working", work: work(null) } })).toBeNull();
    expect(
      rowStatus({ ...idle, working: true, state: { kind: "working", work: work({ done: 0, total: 0 }) } }),
    ).toBeNull();
  });

  test('"OK" for an agent at rest that says in its own words what it watches over, and nothing else', () => {
    const watching = { by: "self", kind: null, text: "Monitorando site e automações" } as const;
    expect(rowStatus({ ...idle, line: watching })).toEqual({ kind: "ok" });
    expect(rowStatus({ ...idle, line: watching, working: true })).toBeNull();
    expect(rowStatus({ ...idle, line: { by: "auto", kind: "routine", text: null } })).toBeNull();
    expect(rowStatus(idle)).toBeNull();
  });

  test("helpers: the action's word and who an alert stopped", () => {
    expect(actionWord("  enviar o relatório")).toBe("Enviar");
    expect(actionWord("Reprogramaçõesxyz longas")).toBeNull();
    expect(actionWord("#42 publicar")).toBeNull();
    expect([...stoppedByLimit([{ agents: [{ id: "a-rosa", name: "Rosa" }] }])]).toEqual(["a-rosa"]);
    expect(stoppedByLimit(undefined).size).toBe(0);
  });
});
