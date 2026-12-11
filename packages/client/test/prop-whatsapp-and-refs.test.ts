import { beforeAll, describe, expect, test } from "bun:test";
import { resources } from "@talos/i18n";
import { isStrayDirective, parseAnswerDirective, withoutStrayDirectives } from "@talos/ui/answer/cards";
import i18next, { type TFunction } from "i18next";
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
  nat,
  oneOf,
  record,
  string,
  tuple,
  unicodeString,
  uuid,
} from "../../ui/testing/prop";
import type { WhatsAppMessage } from "../src";
import { CHANNEL_REF, splitChannelRefs } from "../src/lib/channel-refs";
import { cronSaid, cronSentence } from "../src/lib/cron-words";
import { loneIdRef, splitIdRefs } from "../src/lib/id-refs";
import { linkPill } from "../src/lib/link-pills";
import { parseMarkdown } from "../src/lib/markdown";
import { filePath, messagePath, parseFileLink, parseMessageLink } from "../src/lib/message-links";
import { type WhatsAppSenderFacts, whatsappSender } from "../src/lib/whatsapp-runs";

/*
 * Bugs the client's text and link helpers had, each as a property over generated input:
 *
 * - WhatsApp said who sent a message on every bubble on the phone, and two group members in a row whose numbers
 *   WhatsApp hides read as one (`whatsappSender`): a run is one sender's messages in a row, the first says who.
 * - `PR agentes.chat#123` linked a channel named with digits (`splitChannelRefs` needs a letter), and an HTML entity
 *   (`&#39;`) or `a#b` must stay words.
 * - Internal ids showed as raw UUIDs, but one inside an address must stay as written (`splitIdRefs`).
 * - A link pill must come only from an exact host, never from a look-alike, a user name, a port, a path a browser
 *   rewrites, or a title with bidirectional controls in it (`linkPill`).
 * - A message's link must survive its own round trip and refuse another server's address (`parseMessageLink`).
 * - A small model's `::block[<id>]` line showed as raw text in the reply (`withoutStrayDirectives`).
 * - Routines kept as a cron showed the server's English in the apps (`cronSentence`).
 */

// ---------------------------------------------------------------------------------------------------------------
// WhatsApp: who sent a run of bubbles

const phone = oneOf<string | null>(constant(null), string({ min: 0, max: 13, alphabet: "0123456789" }));
const name = unicodeString({ min: 0, max: 12 });
const facts: Arb<WhatsAppSenderFacts> = record({
  fromMe: bool,
  senderName: name,
  senderPhone: phone,
  autoRule: elements<WhatsAppMessage["autoRule"]>([null, undefined, "keyword", "away", "welcome"]),
  sentByUserId: elements<string | null>([null, "u1", "u2"]),
  sentByAgentId: elements<string | null>([null, "a1", "a2"]),
}) as Arb<WhatsAppSenderFacts>;

/** Who a message is from, as the bubbles must tell it apart: the reference model. */
function identityOf(m: WhatsAppSenderFacts, group: boolean): string {
  if (!m.fromMe) return group ? JSON.stringify(["them", m.senderPhone ?? "", m.senderName]) : '["them"]';
  if (m.autoRule) return '["auto"]';
  if (m.sentByAgentId) return JSON.stringify(["agent", m.sentByAgentId]);
  if (m.sentByUserId) return JSON.stringify(["user", m.sentByUserId]);
  return '["phone"]';
}

describe("WhatsApp runs: who said it once per sequence", () => {
  test("two messages are one sender's exactly when the model says the same person or sender sent them", () => {
    forAll(
      record({ a: facts, b: facts, group: bool }),
      ({ a, b, group }) => {
        expect(whatsappSender(a, group)).toBe(whatsappSender({ ...a }, group));
        expect(whatsappSender(a, group) === whatsappSender(b, group)).toBe(
          identityOf(a, group) === identityOf(b, group),
        );
        // Ours and theirs never fall into one run.
        if (a.fromMe !== b.fromMe) expect(whatsappSender(a, group)).not.toBe(whatsappSender(b, group));
      },
      { runs: 600 },
    );
  });

  test("a conversation with one person is all theirs, under any address or name", () => {
    forAll(
      tuple(facts, facts),
      ([a, b]) => {
        expect(whatsappSender({ ...a, fromMe: false }, false)).toBe(whatsappSender({ ...b, fromMe: false }, false));
      },
      { runs: 300 },
    );
  });

  test("a list splits into runs: each run one sender, neighbours different, the name said once per run", () => {
    forAll(
      record({ list: array(facts, { max: 40 }), group: bool }),
      ({ list, group }) => {
        const keys = list.map((m) => whatsappSender(m, group));
        const runs: string[][] = [];
        for (const k of keys) {
          const last = runs.at(-1);
          if (last && last[0] === k) last.push(k);
          else runs.push([k]);
        }
        // Said once per run: a bubble says who when its sender differs from the one before.
        const says = keys.filter((k, i) => i === 0 || keys[i - 1] !== k).length;
        expect(says).toBe(runs.length);
        expect(runs.flat()).toEqual(keys);
        for (let i = 1; i < runs.length; i++) expect(runs[i]?.[0]).not.toBe(runs[i - 1]?.[0]);
      },
      { runs: 300 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// #channel references and internal ids

const prose = frequency<string>(
  [5, string({ min: 0, max: 12 })],
  [2, unicodeString({ max: 8 })],
  [
    2,
    elements(["#eng", "#Eng-2", " #ops.", "(#x)", "#123", "PR #42", "agentes.chat#123", "a#b", "&#39;", "##x", "/#x"]),
  ],
  [1, map(string({ min: 1, max: 6, alphabet: "abc019-_" }), (n) => ` #${n} `)],
);
const text = map(array(prose, { max: 8 }), (ps) => ps.join(""));

describe("#channel references", () => {
  test("splitting never loses or changes a character, and every reference is a real one", () => {
    forAll(
      text,
      (t) => {
        const parts = splitChannelRefs(t);
        expect(parts.map((p) => p.text).join("")).toBe(t);
        let at = 0;
        for (const p of parts) {
          if (p.name !== undefined) {
            expect(p.text.startsWith("#")).toBe(true);
            expect(p.name).toBe(p.text.slice(1).toLowerCase());
            // A letter in it: `#123` stays an issue number.
            expect(/[a-z]/.test(p.name)).toBe(true);
            // Never glued to a word, an entity, a path or another `#`.
            expect(/[\w#&/]/.test(t[at - 1] ?? "")).toBe(false);
            expect(/[\w-]/.test(t[at + p.text.length] ?? "")).toBe(false);
          }
          at += p.text.length;
        }
        // Deterministic: the same text splits the same way (the regex is global and stateful).
        expect(splitChannelRefs(t)).toEqual(parts);
        expect([...t.matchAll(CHANNEL_REF)].length).toBe(parts.filter((p) => p.name !== undefined).length);
      },
      { runs: 500 },
    );
  });

  test("digits alone, entities and glued hashes stay words", () => {
    forAll(
      record({ n: nat(99999), w: string({ min: 1, max: 6, alphabet: "abcxyz" }) }),
      ({ n, w }) => {
        for (const t of [`#${n}`, `PR #${n}`, `${w}#${w}`, `&#${n};`, `##${w}`, `https://x.example/#${w}`])
          expect(splitChannelRefs(t).every((p) => p.name === undefined)).toBe(true);
      },
      { runs: 300 },
    );
  });
});

const ADDRESS_WRAPS = ["exemplo.com/x/", "?id=", "&artifact=", "#", "%2F", "a.", "+", "@", "~", "-"];

describe("internal ids", () => {
  test("splitting never loses a character; an id is a lower-case UUID that isn't part of an address", () => {
    forAll(
      map(
        array(
          frequency<string>(
            [4, string({ max: 10 })],
            [2, map(uuid, (u) => ` ${u} `)],
            [1, map(uuid, (u) => `artifact ${u.toUpperCase()}`)],
            [1, map(uuid, (u) => `id: ${u}`)],
            [2, map(tuple(elements(ADDRESS_WRAPS), uuid), ([w, u]) => `${w}${u}`)],
          ),
          { max: 6 },
        ),
        (ps) => ps.join(""),
      ),
      (t) => {
        const parts = splitIdRefs(t);
        expect(parts.map((p) => p.text).join("")).toBe(t);
        let at = 0;
        for (const p of parts) {
          if (p.id !== undefined) {
            expect(p.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
            expect(p.text.toLowerCase().endsWith(p.id)).toBe(true);
            expect(/[/?&=#%.+@~-]/.test(t[at - 1] ?? "")).toBe(false);
          }
          at += p.text.length;
        }
      },
      { runs: 400 },
    );
  });

  test("an id inside an address stays words; a code span holding one id alone is that id", () => {
    forAll(
      tuple(elements(ADDRESS_WRAPS), uuid, string({ max: 6, alphabet: "abc /" })),
      ([wrap, u, tail]) => {
        const glued = `${wrap}${u}${tail}`;
        expect(splitIdRefs(glued).some((p) => p.id === u)).toBe(false);
        expect(loneIdRef(u)).toBe(u);
        expect(loneIdRef(` ${u.toUpperCase()} `)).toBe(u);
        expect(loneIdRef(`${u} ${u}`)).toBeNull();
      },
      { runs: 300 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Link pills and message links

const PILL_HOSTS = ["github.com", "gitlab.com", "linear.app", "acme.atlassian.net", "figma.com", "notion.so"];
const PATHS = [
  "/o/r/pull/12",
  "/o/r/issues/7",
  "/o/r/commit/abcdef1234",
  "/g/p/-/merge_requests/3",
  "/t/issue/ENG-12",
  "/browse/ENG-9",
  "/design/abc123/Plano-de-Q4",
  "/Plano-0123456789abcdef0123456789abcdef",
  "/o/r",
];
const decorations = elements([
  (h: string) => `${h}.evil.example`,
  (h: string) => `evil.example/${h}`,
  (h: string) => `user@${h}`,
  (h: string) => `${h}:8443`,
  (h: string) => `${h}@evil.example`,
  (h: string) => h.replace(".", "．"),
]);
const controls = elements(["‮", "⁦", "​", "‎", "\u0007", "﻿"]);

describe("link pills", () => {
  test("only the exact host earns a logo: look-alikes, user names, ports and rewritten paths stay links", () => {
    forAll(
      tuple(elements(PILL_HOSTS), elements(PATHS), decorations, elements(["", "/../x", "/./a", "\\x"])),
      ([host, path, decorate, rewrite]) => {
        expect(linkPill(`https://${decorate(host)}${path}`)).toBeNull();
        if (rewrite) expect(linkPill(`https://${host}${path}${rewrite}`)).toBeNull();
      },
      { runs: 400 },
    );
  });

  test("a pill's words never carry a control or format character, whatever the address encodes", () => {
    forAll(
      tuple(elements(PILL_HOSTS), elements(PATHS), controls, unicodeString({ max: 6 })),
      ([host, path, control, noise]) => {
        // A lone surrogate can't be percent-encoded (a browser wouldn't send one either).
        const sneaky = `${path}${encodeURIComponent(control + noise.replace(/\p{Cs}/gu, ""))}`;
        for (const href of [
          `https://${host}${path}`,
          `https://${host}${sneaky}`,
          `https://WWW.${host.toUpperCase()}${path}`,
        ]) {
          const pill = linkPill(href);
          if (!pill) continue;
          for (const said of [pill.name, pill.ref]) if (said) expect(said).not.toMatch(/[\p{Cc}\p{Cf}]/u);
          expect(linkPill(href)).toEqual(pill);
        }
      },
      { runs: 400 },
    );
  });

  test("any text at all: never throws", () => {
    forAll(
      unicodeString({ max: 60 }),
      (t) => {
        linkPill(t);
        linkPill(`https://${t}`);
        parseMessageLink(t, ["https://a.example"]);
        parseFileLink(t, ["https://a.example"]);
      },
      { runs: 400 },
    );
  });
});

describe("message and file links", () => {
  test("a message's path parses back to where it opens; another server's address never does", () => {
    forAll(
      record({ org: uuid, channel: uuid, message: uuid, thread: oneOf(constant(null), uuid), self: bool }),
      ({ org, channel, message, thread, self }) => {
        const threadId = self ? message : thread;
        const path = messagePath(org, { id: message, channelId: channel, threadId });
        const link = parseMessageLink(path);
        const reply = threadId && threadId !== message;
        expect(link).toEqual({
          orgId: org,
          messageId: message,
          channelId: reply ? null : channel,
          threadId: reply ? threadId : null,
        });
        expect(parseMessageLink(`https://Doug.Example${path}`, ["https://doug.example/"])).toEqual(link);
        expect(parseMessageLink(`https://evil.example${path}`, ["https://doug.example"])).toBeNull();
        expect(parseMessageLink(`https://doug.example.evil.example${path}`, ["https://doug.example"])).toBeNull();
      },
      { runs: 300 },
    );
  });

  test("a file's link parses back to its file and version", () => {
    forAll(
      record({ org: uuid, artifact: uuid, version: oneOf(constant(null), int(1, 500)) }),
      ({ org, artifact, version }) => {
        expect(parseFileLink(filePath(org, artifact, version))).toEqual({ orgId: org, artifactId: artifact, version });
        expect(
          parseFileLink(`https://evil.example${filePath(org, artifact, version)}`, ["https://a.example"]),
        ).toBeNull();
      },
      { runs: 300 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Stray `::name[…]` lines

const directiveLine = frequency<string>(
  [
    3,
    map(
      tuple(
        elements(["block", "artifact", "card", "map", "images", "x"]),
        string({ max: 10, alphabet: "abc01wpi, -" }),
      ),
      ([n, r]) => `::${n}[${r}]`,
    ),
  ],
  [
    2,
    map(
      tuple(
        elements(["card", "map", "images"]),
        array(
          map(tuple(elements(["w", "p", "i"]), int(1, 99)), ([k, n]) => `${k}${n}`),
          { min: 1, max: 3 },
        ),
      ),
      ([n, refs]) => `::${n}[${refs.join(",")}]`,
    ),
  ],
  [1, elements(["- ::block[01a2]", "  ::artifact[01a2", "::card", ":", "::block[x] ::block[y]"])],
);
const answerLine = frequency<string>(
  [4, string({ max: 20 })],
  [3, directiveLine],
  [1, elements(["```", "```ts", "", "  "])],
);
const answer = map(array(answerLine, { max: 14 }), (ls) => ls.join("\n"));

/** The lines outside fenced code, as `parseMarkdown` fences them. */
function outsideFences(t: string): string[] {
  const out: string[] = [];
  let fence = false;
  for (const line of t.split("\n")) {
    if (fence) fence = !/^\s*```\s*$/.test(line);
    else if (/^\s*```[^`]*$/.test(line)) fence = true;
    else out.push(line);
  }
  return out;
}

describe("stray directives", () => {
  test("none survives outside code, real ones and fenced code stay, and dropping twice changes nothing", () => {
    forAll(
      answer,
      (t) => {
        const once = withoutStrayDirectives(t);
        expect(withoutStrayDirectives(once)).toBe(once);
        for (const line of outsideFences(once)) expect(isStrayDirective(line)).toBe(false);
        // Every real card line and every non-directive line is kept, in order (the text's own end trimmed).
        const kept = once.split("\n").map((l) => l.trimEnd());
        let at = 0;
        for (const line of outsideFences(t)) {
          if (isStrayDirective(line) || !line.trim()) continue;
          const found = kept.indexOf(line.trimEnd(), at);
          expect(found).toBeGreaterThanOrEqual(0);
          at = found + 1;
        }
        if (!t.includes("::")) expect(once).toBe(t);
      },
      { runs: 500 },
    );
  });

  test("no raw `::block[…]` reaches a reader through the parsed message", () => {
    forAll(
      answer,
      (t) => {
        for (const b of parseMarkdown(t, { breaks: true, answers: true })) {
          const lines =
            b.type === "paragraph" || b.type === "heading"
              ? b.text.split("\n")
              : b.type === "list"
                ? b.items
                : b.type === "quote"
                  ? b.lines
                  : [];
          for (const line of lines) {
            expect(isStrayDirective(line)).toBe(false);
            expect(isStrayDirective(`- ${line}`)).toBe(false);
          }
          if (b.type === "answer") expect(parseAnswerDirective(`::${b.kind}[${b.refs.join(",")}]`)).not.toBeNull();
        }
      },
      { runs: 400 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Crons in the person's words

const words: Record<"pt-BR" | "en", TFunction> = {} as never;
beforeAll(async () => {
  for (const lng of ["pt-BR", "en"] as const) {
    const i18n = i18next.createInstance();
    await i18n.init({ lng, fallbackLng: "pt-BR", resources, interpolation: { escapeValue: false } });
    words[lng] = i18n.t;
  }
});

const said = frequency<string>(
  [2, map(int(1, 59), (n) => `*/${n} * * * *`)],
  [
    3,
    map(
      tuple(int(0, 59), int(0, 22), int(1, 23), elements(["*", "1-5", "1,3", "0-6", "2", "1-3,5"])),
      ([m, a, b, d]) => `${m} ${Math.min(a, b - 1)}-${Math.max(b, a + 1)} * * ${d}`,
    ),
  ],
  [2, map(tuple(int(0, 59), int(0, 23), int(2, 31)), ([m, h, n]) => `${m} ${h} */${n} * *`)],
);
const anyCron = frequency<string>(
  [3, said],
  [2, map(array(elements(["*", "*/2", "0", "9", "1-5", "25", "a", "", "?"]), { min: 1, max: 6 }), (f) => f.join(" "))],
  [1, unicodeString({ max: 16 })],
);

describe("a routine's cron in the person's words", () => {
  test("every cron reads as a finished sentence in both languages, never a key, a hole or a raw template", () => {
    forAll(
      anyCron,
      (cron) => {
        for (const lng of ["pt-BR", "en"] as const) {
          const t = words[lng];
          const s = cronSentence(t, cron);
          expect(s.trim().length).toBeGreaterThan(0);
          // Judged without the cron it quotes (a custom one is said as itself).
          expect(s.replace(cron.trim(), "")).not.toMatch(/\{\{|\}\}|undefined|NaN|recurrence\.|null/);
          expect(cronSentence(t, `  ${cron}\t`)).toBe(s);
          if (cronSaid(t, cron) === null) expect(s).toContain(cron.trim());
        }
      },
      { runs: 500 },
    );
  });

  test("every cron a sentence says is said in words, not as the cron, and differently per language", () => {
    forAll(
      said,
      (cron) => {
        const pt = cronSaid(words["pt-BR"], cron);
        const en = cronSaid(words.en, cron);
        expect(pt).not.toBeNull();
        expect(en).not.toBeNull();
        expect(pt).not.toContain(cron);
        expect(pt).not.toBe(en);
      },
      { runs: 400 },
    );
  });
});

// The shared UUID generator makes what the helpers accept, or the id properties above would test nothing.
test("the generated ids are ids", () => {
  forAll(uuid, (u) => expect(loneIdRef(u)).toBe(u), { runs: 200 });
});
