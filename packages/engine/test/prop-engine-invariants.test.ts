import { afterAll, describe, expect, test } from "bun:test";
import { parseMessageLink } from "@talos/tokens/message-links";
import {
  type Arb,
  array,
  bool,
  constant,
  elements,
  forAll,
  frequency,
  int,
  map,
  oneOf,
  record,
  string,
  tuple,
  unicodeString,
  uuid,
} from "../../ui/testing/prop";
import { type AgentAudience, canTalkTo, type Speaker, widensAudience } from "../src/audience";
import { messageLink, namedMessageLink, namesOwnApp, setMessageLinkBase } from "../src/message-links";
import { scrubSignIns } from "../src/tool-detail";
import { actionHash, highRisk } from "../src/tools/gateway";
import { canonicalJson } from "../src/tools/json-schema";

/*
 * The engine's pure rules that bugs went through, as properties (no database: each runs in milliseconds):
 *
 * - An approval is bound to the exact call (`actionHash`): the same call always hashes the same whatever its keys'
 *   order, and any change of tool, scope, connection or a parameter anywhere gives another hash, so an approval never
 *   covers a call nobody approved.
 * - `highRisk`: merges, deploys, rollbacks, sends and deletes are high risk under any spelling; a mailbox's quiet
 *   scopes never are.
 * - A failure's notice linked the server's own address, a self-host's loopback only that machine reaches
 *   (`namedMessageLink` now writes a path of the app); and the own-app guard (`namesOwnApp`) must see through a
 *   `user@` and width forms of the dot, never read an email as the app, never take a loopback for it.
 * - The right hand's reply hid sign-ins, and scrubbing twice once mangled the note it had left (`scrubSignIns`).
 * - Who may talk to an agent (`canTalkTo`): its owner always, nobody whose roles forbid it, and a change that lets
 *   someone new in is always seen as one (`widensAudience`), so it is asked about and audited.
 */

afterAll(() => setMessageLinkBase("http://localhost:3000"));

// ---------------------------------------------------------------------------------------------------------------
// actionHash

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const scalar: Arb<Json> = oneOf<Json>(
  constant(null),
  bool,
  int(-1000, 1000),
  string({ max: 8 }),
  unicodeString({ max: 4 }),
);
const json = (depth: number): Arb<Json> =>
  depth <= 0
    ? scalar
    : frequency<Json>(
        [3, scalar],
        [1, array(json(depth - 1), { max: 4 })],
        [
          1,
          map(
            array(tuple(elements(["a", "b", "to", "body", "id", "x y", "Ä"]), json(depth - 1)), { max: 4 }),
            Object.fromEntries,
          ),
        ],
      );
const params = map(
  array(tuple(elements(["repo", "branch", "to", "body", "ids", "n", "nested"]), json(2)), { max: 6 }),
  (pairs) => Object.fromEntries(pairs) as Record<string, Json>,
);
const action = record({
  tool: elements(["github_merge_pull_request", "send_email", "deploy", "read_file", "a", "ab"]),
  scope: elements(["github:pr.merge", "mail:send", "", "b", "deploy:prod"]),
  connectionId: oneOf<string | null>(constant(null), uuid),
  params,
});

/** The same object with its keys in another order at every level. */
function shuffled(v: Json, seed: number): Json {
  if (Array.isArray(v)) return v.map((x, i) => shuffled(x, seed + i));
  if (v && typeof v === "object") {
    const keys = Object.keys(v);
    const order = keys.map((k, i) => [k, (seed * 31 + i * 17) % 7] as const).sort((a, b) => a[1] - b[1]);
    return Object.fromEntries(order.map(([k], i) => [k, shuffled((v as Record<string, Json>)[k] as Json, seed + i)]));
  }
  return v;
}

/** One leaf changed somewhere (or a key added): the call is another call. */
function mutated(p: Record<string, Json>, which: number): Record<string, Json> {
  const keys = Object.keys(p);
  if (keys.length === 0) return { added: which };
  const key = keys[which % keys.length] as string;
  const old = p[key];
  return { ...p, [key]: old === "changed" ? "changed again" : typeof old === "number" ? old + 1 : "changed" };
}

describe("an approval is bound to the exact call", () => {
  test("the same call hashes the same, whatever the order of its keys", () => {
    forAll(
      tuple(action, int(0, 1000)),
      ([a, seed]) => {
        const reordered = {
          params: shuffled(a.params, seed) as Record<string, Json>,
          connectionId: a.connectionId,
          scope: a.scope,
          tool: a.tool,
        };
        expect(actionHash(reordered)).toBe(actionHash(a));
        expect(actionHash(a)).toMatch(/^[0-9a-f]{64}$/);
      },
      { runs: 400 },
    );
  });

  test("any other tool, scope, connection or parameter is another hash", () => {
    forAll(
      tuple(action, action, int(0, 50)),
      ([a, b, which]) => {
        const same = canonicalJson(a) === canonicalJson(b);
        expect(actionHash(a) === actionHash(b)).toBe(same);
        expect(actionHash({ ...a, params: mutated(a.params, which) })).not.toBe(actionHash(a));
        expect(actionHash({ ...a, tool: `${a.tool}_x` })).not.toBe(actionHash(a));
        expect(actionHash({ ...a, scope: `${a.scope}:x` })).not.toBe(actionHash(a));
        expect(actionHash({ ...a, connectionId: a.connectionId ? null : "c" })).not.toBe(actionHash(a));
        // No field runs into the next: "a" + "b…" is never "ab" + "…".
        if (a.tool === "a") expect(actionHash({ ...a, tool: "ab", scope: a.scope.slice(1) })).not.toBe(actionHash(a));
      },
      { runs: 400 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// highRisk

const RISKY = [
  "merge",
  "deploy",
  "rollback",
  "delete",
  "remove",
  "destroy",
  "drop",
  "purge",
  "send",
  "email",
  "publish",
  "share",
];
const casing = elements([
  (s: string) => s,
  (s: string) => s.toUpperCase(),
  (s: string) => s[0]?.toUpperCase() + s.slice(1),
]);

describe("highRisk", () => {
  test("a risky word in the tool or scope is high risk in any case; the mailbox's quiet scopes never are", () => {
    forAll(
      record({
        word: elements(RISKY),
        cased: casing,
        before: elements(["", "github_", "pg_", "x."]),
        after: elements(["", "_pull_request", "_branch", ":prod"]),
        inScope: bool,
        quiet: elements(["mail:draft", "mail:read", "mail:organize"]),
      }),
      ({ word, cased, before, after, inScope, quiet }) => {
        const name = `${before}${cased(word)}${after}`;
        expect(inScope ? highRisk("tool", `svc:${name}`) : highRisk(name, "svc:any")).toBe(true);
        expect(highRisk(name, quiet)).toBe(false);
        expect(highRisk(name, "svc:any")).toBe(highRisk(name, "svc:any"));
      },
      { runs: 400 },
    );
  });

  test("reading, listing and searching alone are not high risk", () => {
    forAll(
      tuple(
        elements(["read", "list", "get", "search", "view", "fetch"]),
        elements(["_file", "_issues", "_rows", ""]),
        elements(["github:repo.read", "db:select", "drive:read"]),
      ),
      ([verb, noun, scope]) => {
        expect(highRisk(`${verb}${noun}`, scope)).toBe(false);
      },
      { runs: 200 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Message links and the own-app guard

const LOOPBACKS = ["http://localhost:3000", "http://127.0.0.1:8080", "http://[::1]:3000", "http://localhost"];
const PUBLIC = ["https://doug.acme.example", "https://chat.example.org/", "https://talos.app"];

describe("a message's link in words a person reads", () => {
  test("is named and a path of the app: never the server's address, a loopback or any http", () => {
    forAll(
      record({
        base: elements([...LOOPBACKS, ...PUBLIC]),
        label: unicodeString({ min: 1, max: 12 }),
        org: uuid,
        channel: uuid,
        message: uuid,
        thread: oneOf<string | null>(constant(null), uuid),
      }),
      ({ base, label, org, channel, message, thread }) => {
        setMessageLinkBase(base);
        const m = { id: message, channelId: channel, threadId: thread };
        const named = namedMessageLink(label, org, m);
        const path = named.slice(named.lastIndexOf("](") + 2, -1);
        expect(named.startsWith(`[${label}](/org/`)).toBe(true);
        expect(path).not.toMatch(/https?:|localhost|127\.0\.0\.1|\[::1\]/);
        expect(path.startsWith(base)).toBe(false);
        // It opens where the permalink opens.
        expect(parseMessageLink(path)).toEqual(parseMessageLink(messageLink(org, m), [base]));
        expect(parseMessageLink(path)?.messageId).toBe(message);
      },
      { runs: 400 },
    );
  });

  test("the own-app guard sees through user@ and odd dots, never an email, never a loopback server", () => {
    forAll(
      record({
        sub: elements(["", "app.", "lab.", "x.y."]),
        host: elements(["talos.app", "agentes.chat"]),
        dot: elements([".", "．", "。", "｡"]),
        user: elements(["", "user@", "a:b@"]),
        base: elements(LOOPBACKS),
        tail: elements(["", "/org/x", "/?q=1", "."]),
      }),
      ({ sub, host, dot, user, base, tail }) => {
        setMessageLinkBase(base);
        const spelled = `${sub}${host}`.replaceAll(".", dot);
        expect(namesOwnApp(`abra https://${user}${spelled}${tail} agora`)).toBe(true);
        expect(namesOwnApp(`escreva para rosa@${host}`)).toBe(false);
        // A loopback PUBLIC_URL is some other app on the agent's own computer.
        expect(namesOwnApp(`${base}/org/x`)).toBe(false);
        expect(namesOwnApp(`https://${host}.evil.example/x`)).toBe(false);
      },
      { runs: 400 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Scrubbing sign-ins

const alnum = (min: number, max: number) =>
  string({ min, max, alphabet: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789" });
const secret = oneOf<string>(
  map(alnum(32, 40), (s) => `key_${s}`),
  map(alnum(20, 30), (s) => `xai-${s}`),
  map(alnum(20, 30), (s) => `ya29.${s}`),
  map(alnum(35, 35), (s) => `AIza${s}`),
  map(alnum(20, 30), (s) => `GOCSPX-${s}`),
);
const field = map(
  tuple(
    elements(['"refresh_token": ', "accessToken: ", "OPENAI_API_KEY=", "'api_key'= ", "CLAUDE_CODE_OAUTH_TOKEN="]),
    alnum(8, 30),
  ),
  ([f, v]) => [`${f}${f.includes('"') ? `"${v}"` : v}`, v] as const,
);
const plain = string({ max: 20, alphabet: "abcdefghij ,.!?\n" });

describe("scrubSignIns", () => {
  test("no sign-in survives, the count is right, and scrubbing again changes nothing", () => {
    forAll(
      record({
        parts: array(
          oneOf<readonly [string, string | null]>(
            map(plain, (p) => [p, null] as const),
            map(secret, (s) => [` ${s} `, s] as const),
            field,
          ),
          { max: 8 },
        ),
        note: elements(["[redacted]", "[credencial removida]", "•••"]),
      }),
      ({ parts, note }) => {
        // Parts are separate words: `aaccessToken: …` glued to a word before it is another name, not the field.
        const text = parts.map(([t]) => t).join(" ");
        const once = scrubSignIns(text, note);
        for (const [, hidden] of parts) if (hidden) expect(once.text).not.toContain(hidden);
        expect(once.found).toBeGreaterThanOrEqual(parts.filter(([, s]) => s).length > 0 ? 1 : 0);
        const twice = scrubSignIns(once.text, note);
        expect(twice.text).toBe(once.text);
        expect(twice.found).toBe(0);
      },
      { runs: 500 },
    );
  });

  test("words with no sign-in in them come back as they were", () => {
    forAll(
      plain,
      (t) => {
        expect(scrubSignIns(t, "[redacted]")).toEqual({ text: t, found: 0 });
      },
      { runs: 300 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Who may talk to an agent

const people = ["u1", "u2", "u3", "owner"];
const roles = ["r1", "r2", "r3"];
const audience: Arb<AgentAudience> = record({
  mode: elements(["everyone", "people", "owner"] as const),
  userIds: array(elements(people), { max: 3 }),
  roleIds: array(elements(roles), { max: 2 }),
});
const speaker: Arb<Speaker> = record({ talks: bool, roleIds: array(elements(roles), { max: 2 }) });

const agentWith = (a: AgentAudience, owner: string | null) =>
  ({
    audienceMode: a.mode,
    audienceUserIds: a.userIds,
    audienceRoleIds: a.roleIds,
    ownerUserId: owner,
    consultable: false,
    brain: null,
  }) as unknown as Parameters<typeof canTalkTo>[0];

describe("who may talk to an agent", () => {
  test("its owner always; nobody whose roles forbid it; anyone new let in is a widening", () => {
    forAll(
      record({
        from: audience,
        to: audience,
        owner: elements<string | null>(["owner", null]),
        user: elements<string | null>([...people, null]),
        person: speaker,
      }),
      ({ from, to, owner, user, person }) => {
        const before = canTalkTo(agentWith(from, owner), user, person);
        const after = canTalkTo(agentWith(to, owner), user, person);
        if (user && user === owner) expect(after).toBe(true);
        if (!person.talks && user !== owner) expect(after).toBe(false);
        if (to.mode === "owner" && user !== owner) expect(after).toBe(false);
        // Soundness of the audit: whoever is let in by the change makes it a widening.
        if (after && !before) expect(widensAudience(from, to, owner)).toBe(true);
        expect(widensAudience(from, from, owner)).toBe(false);
      },
      { runs: 600 },
    );
  });
});
