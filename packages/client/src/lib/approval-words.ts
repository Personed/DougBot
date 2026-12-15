import type { TFunction } from "i18next";
import type { Approval, ApprovalCoverView, ApprovalRule, CardDelegate } from "../api/types";
import { serviceKey } from "./activity";
import { aheadPhase, approvalAction, emailTitleWords, sqlReadsTarget } from "./approval-kind";
import { CODE_APPROVAL_TOOLS, codeApprovalAction, heldCommandKind, isCodeApprovalTitle } from "./approval-lead";
import { humanize } from "./custom-tools";
import { formatShortDate, formatTime, isUuid, lowerFirst, relativeDay } from "./format";
import { agentGrammar } from "./grammar";
import { catalogLabel, labelIsName, toolKey } from "./tool-labels";
import { partsOf, toolName } from "./tool-review";

/**
 * An approval in the person's words, the same on the web and the phone: its title, what the agent wants
 * to do ("Ada quer ver stack trace do evento"), whether it only looks, and its values as label and value.
 */

type Tt = (key: string, options?: Record<string, unknown>) => string;

/** The git tool whose grants "Aprovar sempre" keeps by target (`owner/repo:branch`, engine `git/branches.ts`). */
const BRANCH_PUSH = "request_branch_push";

/** The app's own tools whose approval title it says in the person's language (`approval.titles.*`). */
const OWN_TITLES = new Set([
  "activate_diagram_flow",
  "upload_file",
  "post_message",
  "request_permission",
  "delete_branches",
  BRANCH_PUSH,
  "vault_make_password",
]);

/** GitHub's actions whose server title says what they touch (engine `connectors/catalog.ts`), by their own name. */
const GITHUB_TITLES = new Set([
  "merge_pull_request",
  "pull_request_review_write",
  "actions_run_trigger",
  "delete_repository",
]);

/** What `request_approval` was asked for (mission tools): `approval.titles.request_approval.*`. */
const ASKED_ACTIONS = new Set(["merge", "deploy", "rollback"]);

/**
 * A connection's tools start with its id, or for a server connected by address (`custom:…`) its name in a word:
 * "Slack (Acme): Send" → `slack`, `slack_2`.
 */
function connectionPrefix(approval: Pick<Approval, "title"> & Partial<Pick<Approval, "connector">>) {
  const named = serviceKey(approval.title.split(": ")[0] ?? "").replace(/[^a-z0-9_]/g, "");
  return approval.connector && !approval.connector.startsWith("custom") ? approval.connector : named;
}

/** The tool's own name, without what its connection adds: `slack_2_SLACK_SEND_MESSAGE` → `SEND_MESSAGE`. */
function ownToolName(approval: Pick<Approval, "tool" | "title"> & Partial<Pick<Approval, "connector">>) {
  const prefix = connectionPrefix(approval);
  return prefix ? approval.tool.replace(new RegExp(`^(?:${prefix}(?:_\\d+)?_)+`, "i"), "") : approval.tool;
}

const say = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

/**
 * The approval's title, in the person's language: the app's own tools, email ("Salvar um rascunho de resposta
 * para…"), a connector tool that runs another by name ("Ver stack trace do evento", not "Sentry: Execute sentry
 * tool"), GitHub's sensitive actions, what a mission asks by name and what the agent itself asks to be approved (its
 * summary), then the action or the tool in words. The server's title stays only for a tool whose name holds no verb:
 * there it is the one name the tool has. A title that would say only the asking ("Approve", "Publish") never shows: the
 * request's own words say what will happen instead (`carriedTitle`).
 */
export function approvalTitle(t: TFunction, approval: TitledApproval): string {
  const title = wordedTitle(t, approval) ?? approval.title;
  return namesAction(t, title) ? title : (carriedTitle(t, approval, true) ?? title);
}

/** The longest title a request's own words make (its details, its why): a card's two lines at most. */
const CARRIED_MAX = 80;

/** One line of `text`, cut on a word to `max` characters ("Apply a 15% coupon to the annual…"). */
function oneLine(text: string, max = CARRIED_MAX): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const space = line.lastIndexOf(" ", max - 1);
  return `${line.slice(0, space > max / 2 ? space : max - 1).replace(/[\s,;:.]+$/, "")}…`;
}

/** `text`'s first sentence, on one line: what a paragraph leads with. */
const firstSentence = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  const end = line.search(/[.!?:;](\s|$)/);
  return oneLine(end > 0 ? line.slice(0, end) : line);
};

/**
 * Whether a title says what will happen, not only that something is asked: empty, a mission's or the agent's request
 * with no target ("Approve"), a publication with no object ("Publish") or the server's own bare "Approve" don't.
 */
function namesAction(t: TFunction, title: string): boolean {
  const plain = (s: string) =>
    s
      .replace(/[\s.:…!]+/g, " ")
      .trim()
      .toLocaleLowerCase();
  const said = plain(title);
  if (!said) return false;
  const tt = t as unknown as Tt;
  const bare = [tt("approval.titles.request_approval.other", { target: "" }), tt("approval.titles.action.publish")];
  return ![...bare, "Approve"].some((word) => plain(word) === said);
}

/**
 * A title from what the request carries, for one whose own names no action: an agent's request (`request_approval`), by
 * what it will do once approved (the details it gave); any other tool, by its name in words. Then, where a title may
 * be the agent's reason (`why`), the first sentence of it.
 */
function carriedTitle(t: TFunction, approval: TitledApproval, why: boolean): string | null {
  if (approval.tool === "request_approval") {
    // The agent's own words (ADR 0126's `details`, a mission's `detail`). Another tool's `details` is one of its
    // inputs (a ticket's text, a row's error), never what it does.
    const p = approval.params ?? {};
    const details = firstSentence(say(p.details) || say(p.detail));
    if (details && namesAction(t, details)) return details;
  } else {
    const own = ownToolName(approval);
    const parts = partsOf(own);
    const words = catalogLabel(t, own) ?? (parts.verb ? toolName(t, parts, own) : null);
    if (words && namesAction(t, words)) return words;
  }
  const reason = why ? firstSentence(approval.why ?? "") : "";
  return reason || null;
}

/** A pull request's or an issue's number, as GitHub's tools name it. */
const numberOf = (p: Record<string, unknown>) =>
  p.pullNumber ?? p.pull_number ?? p.issue_number ?? p.issueNumber ?? p.number ?? null;

/** A title the person typed, short enough for a card's line. */
const quoted = (v: unknown) => {
  const text = say(v).replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
};

/**
 * GitHub's writes on a pull request or an issue said with what they change, from the values they run with: a
 * description ("Update the description of PR #1719"), a title, closing or reopening; a comment, a new issue or pull
 * request by its title. Null for any other tool, or when the values don't say enough.
 */
function githubObjectTitle(t: TFunction, own: string, p: Record<string, unknown>): string | null {
  const number = say(numberOf(p));
  const tt = t as unknown as Tt;
  const edit = own === "update_pull_request" ? "pull" : own === "update_issue" ? "issue" : null;
  if (edit && number) {
    const state = say(p.state).toLowerCase();
    const changes = ["title", "body", "state", "base", "labels", "assignees", "draft", "milestone"].filter(
      (k) => p[k] !== undefined && p[k] !== null,
    );
    const what =
      state === "closed"
        ? "close"
        : state === "open"
          ? "reopen"
          : changes.length === 1 && changes[0] === "body"
            ? "body"
            : changes.length === 1 && changes[0] === "title"
              ? "title"
              : "other";
    return tt(`approval.titles.github.${edit}.${what}`, { number });
  }
  if ((own === "add_issue_comment" || own === "create_issue_comment") && number)
    return tt("approval.titles.github.comment", { number });
  if (own === "create_issue" && say(p.title))
    return tt("approval.titles.github.createIssue", { title: quoted(p.title) });
  if (own === "create_pull_request" && say(p.title))
    return tt("approval.titles.github.createPull", { title: quoted(p.title) });
  return null;
}

type TitledApproval = Pick<Approval, "tool" | "title" | "params" | "email"> &
  Partial<Pick<Approval, "connector" | "scope" | "why">>;

function wordedTitle(t: TFunction, approval: TitledApproval): string | null {
  if (approval.email) {
    const words = emailTitleWords(approval.email);
    return (t as unknown as Tt)(words.key, words.values);
  }
  const inner = innerTool(approval);
  if (inner) return toolName(t, partsOf(inner), inner);
  const p = approval.params ?? {};
  if (CODE_APPROVAL_TOOLS.has(approval.tool) || isCodeApprovalTitle(approval.title)) {
    const action = codeApprovalAction(approval);
    if (action) return action;
    const held = heldCommandKind(approval.why);
    if (held === "merge" || held === "deploy" || held === "rollback" || held === "delete" || held === "publish") {
      return t(`approval.titles.action.${held}`);
    }
    if (held === "push") return t("approval.titles.run_code_push");
    if (held === "github") return t("approval.titles.run_code_github");
    const keys = Array.isArray(p.keys)
      ? p.keys.filter((k): k is string => typeof k === "string" && k.trim().length > 0).map((k) => k.trim())
      : [];
    if (keys.length > 0) return t("approval.titles.run_code_keys", { keys: keys.join(", ") });
    if (approval.tool === "run_skill_script" && say(p.skill)) {
      return t("approval.titles.run_skill_script", { skill: say(p.skill) });
    }
    if (approval.tool === "run_as_admin") return t("approval.titles.run_as_admin");
    return t("approval.titles.run_code");
  }
  if (OWN_TITLES.has(approval.tool))
    return t(`approval.titles.${approval.tool}`, {
      language: say(p.language),
      path: say(p.path),
      skill: say(p.skill),
      channel: say(p.channel).replace(/^#/, ""),
      permission: permissionLabel(t, say(p.permission), approval.title),
      repo: say(p.repo),
      branch: say(p.branch),
      ...(Array.isArray(p.branches) ? { count: p.branches.length } : {}),
      defaultValue: approval.title,
    });
  if (approval.tool === "request_approval") {
    // A mission's request names its action and its target (`mission-tools.ts`): "Merge PR #42".
    const target = say(p.target).trim();
    if (target) {
      const action = ASKED_ACTIONS.has(say(p.action)) ? say(p.action) : "other";
      return t(`approval.titles.request_approval.${action}`, { target, defaultValue: approval.title });
    }
    // The agent's own request (ADR 0126) names no target: its summary, written for the approvers in their language,
    // says what is asked ("Approve {{target}}" with no target read only "Approve").
    return oneLine(say(p.summary)) || null;
  }
  const own = ownToolName(approval);
  if (GITHUB_TITLES.has(own) && p.owner && p.repo)
    return t(`approval.titles.github.${own}`, {
      number: say(numberOf(p)),
      method: say(p.method),
      repo: `${say(p.owner)}/${say(p.repo)}`,
      defaultValue: approval.title,
    });
  const github = githubObjectTitle(t, own, p);
  if (github) return github;
  // A database's question: the server's title is the connection's name after "Query".
  if (/^pg_[a-z0-9_]+_query$/.test(approval.tool))
    return t("approval.titles.pg_query", { target: approval.title.replace(/^Query /, "") });
  // Composio's executor: the server's title lists the actions it would run ("Slack: SLACK_SEND_MESSAGE, …").
  const said = approval.title.slice(approval.title.indexOf(": ") + 2);
  if (/^[A-Z0-9_]+(, [A-Z0-9_]+)*$/.test(said))
    return said
      .split(", ")
      .map((slug) => actionName(t, slug))
      .join(", ");
  const parts = partsOf(own);
  // The action is guessed from any word of the name: a read that names one ("list_merge_requests") is still a read.
  const action = approvalAction({ tool: approval.tool, scope: approval.scope ?? "" });
  if (action !== "other" && !(parts.verb && READ_VERBS.has(parts.verb))) return t(`approval.titles.action.${action}`);
  // A custom server's tool someone named on its review keeps that name (the server's title says it after the colon).
  const named = approval.title.includes(": ") ? said : "";
  if (approval.connector?.startsWith("custom") && named && !labelIsName(named, own)) return null;
  // A common tool by the catalog's words, a verb in its name or not ("Gerar imagem", not "Higgsfield: Generate image").
  return catalogLabel(t, own) ?? (parts.verb ? toolName(t, parts, own) : null);
}

/**
 * A request card's kind line: what's waiting on this person says so, anyone else reads it in words with no "you"
 * (`ask.kindOther`, where the kind's own words have one).
 */
export const askKindWords = (t: TFunction, kind: string, mine: boolean) =>
  (t as unknown as (keys: string[]) => string)(
    mine ? [`ask.kind.${kind}`] : [`ask.kindOther.${kind}`, `ask.kind.${kind}`],
  );

/** What a card with no why of its own leads with, as the agent asking: of this person only when it waits on them. */
export const approvalAskLine = (t: TFunction, mine: boolean, count?: number) =>
  count === undefined
    ? t(mine ? "approval.askPlain" : "approval.askPlainOther")
    : t(mine ? "approval.askMany" : "approval.askManyOther", { count });

/**
 * A digest's first line (ADR 0177 §4): how many approvals wait, then how many are routine and how many are to read
 * one by one. Nothing once none waits.
 */
export function digestLine(t: TFunction, counts: { waiting: number; routine: number; careful: number }): string {
  const tt = t as unknown as Tt;
  if (counts.waiting === 0) return "";
  const waiting = tt("rightHand.digest.waiting", { count: counts.waiting });
  if (counts.routine === 0) return waiting;
  const split =
    counts.careful === 0
      ? tt("rightHand.digest.allRoutine")
      : tt("rightHand.digest.split", { routine: counts.routine, careful: counts.careful });
  return tt("common.joinSentences", { a: waiting, b: split });
}

/** What `request_permission` asks to turn on: a built-in scope in the person's language, a connector by its name. */
function permissionLabel(t: TFunction, permission: string, title: string) {
  const fromServer = title.replace(/^Turn on: /, "");
  if (!permission || permission.startsWith("connector:")) return fromServer;
  return (t as unknown as Tt)(`scopes.${permission.replace(/[^a-zA-Z0-9]/g, "_")}.label`, { defaultValue: fromServer });
}

/** Verbs that only look (the backend classifies connector tools by the same words). */
const READ_VERBS = new Set([
  "get",
  "list",
  "search",
  "read",
  "describe",
  "query",
  "check",
  "estimate",
  "fetch",
  "find",
  "view",
  "show",
  "count",
  "preview",
  "lookup",
]);

/** A connector tool that runs another one by name (`{ name, arguments }`): that tool's name, when it reads as one. */
function innerTool(approval: Pick<Approval, "params"> & Partial<Pick<Approval, "connector">>): string | null {
  const name = approval.params?.name;
  if (!approval.connector || typeof name !== "string" || !/^[a-z][a-z0-9_]*$/i.test(name)) return null;
  return partsOf(name).verb ? name : null;
}

/**
 * What it will do, said after "Ada quer …": the title's own words (`approvalTitle`) with a lower-case start, never the
 * server's English: a tool with no verb in its name goes by that name. Only where the title would say just the asking
 * (as `approvalTitle` tells it), what the request carries, never its reason (which doesn't follow "wants to").
 */
export function approvalDoing(
  t: TFunction,
  approval: Pick<Approval, "tool" | "title" | "params" | "connector" | "scope" | "email"> &
    Partial<Pick<Approval, "why">>,
  locale: string,
) {
  const worded = wordedTitle(t, approval);
  const carried = namesAction(t, worded ?? approval.title) ? null : carriedTitle(t, approval, false);
  // "Ver …" → "ver …"; an acronym ("PR #42") stays.
  return lowerFirst(carried ?? worded ?? toolName(t, partsOf(approval.tool), approval.tool), locale);
}

/** It only looks: asked under a read scope, or its tool's name starts with a reading verb. */
export function approvalReadsOnly(approval: Pick<Approval, "tool" | "scope" | "params" | "connector">) {
  if (approval.scope.endsWith(":read")) return true;
  const verb = partsOf(innerTool(approval) ?? approval.tool).verb;
  return verb !== null && READ_VERBS.has(verb);
}

/** Where a connector's send or reply call carries the message's text. */
const BODY_KEYS = ["text", "body", "html", "message", "content"] as const;
const LETTER_VERB = /(^|_)(send|reply|forward|draft)(_|$)/i;

/**
 * A connector's call that sends or answers a message (an email through a mail service): its subject and text, so its
 * card reads as the message, not as its ids. `reply`: it answers a message, whose sender it goes to. Null for any
 * other call, and for the built-in mailboxes' (`email`).
 */
export function approvalLetter(
  approval: Pick<Approval, "params" | "connector" | "email"> & Partial<Pick<Approval, "tool">>,
): { subject: string; body: string; to: string; reply: boolean } | null {
  if (approval.email || !approval.connector) return null;
  const name = innerTool(approval) ?? approval.tool ?? "";
  if (!LETTER_VERB.test(name)) return null;
  const inner = approval.params?.arguments;
  const params = (inner && typeof inner === "object" && !Array.isArray(inner) ? inner : approval.params) as Record<
    string,
    unknown
  >;
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const key = BODY_KEYS.find((k) => text(params[k]));
  if (!key) return null;
  const body = key === "html" ? text(params[key]).replace(/<[^>]+>/g, " ") : text(params[key]);
  const to = Array.isArray(params.to) ? params.to.filter((v) => typeof v === "string").join(", ") : text(params.to);
  return { subject: text(params.subject), body: body.replace(/[ \t]+/g, " ").trim(), to, reply: /reply/i.test(name) };
}

/** Who a connector's message goes to, in words: its addresses, or the sender of the message it answers. */
export const approvalLetterTo = (t: TFunction, letter: NonNullable<ReturnType<typeof approvalLetter>>) =>
  letter.to ? t("approval.email.toList", { to: letter.to }) : letter.reply ? t("approval.email.toSender") : "";

/** Values that are code (a script, a query, a command line), by their name in the call. */
const CODE_KEYS = new Set(["code", "script", "source", "sql", "command", "cmd"]);
const isCodeKey = (key: string) => CODE_KEYS.has(key.toLowerCase());

/**
 * The code an action runs, label and text, one level into objects: a person decides by what the agent says it does
 * (its `why`), so a screen that leaves code out of the values (`approvalValues` with `code: false`) keeps it here,
 * for its technical details.
 */
export function approvalCode(approval: Pick<Approval, "params">): [string, string][] {
  const out: [string, string][] = [];
  const walk = (obj: Record<string, unknown>, top: boolean) => {
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "string" && isCodeKey(k) && v.trim()) out.push([humanize(k), v.trim()]);
      else if (top && v && typeof v === "object" && !Array.isArray(v)) walk(v as Record<string, unknown>, false);
    }
  };
  walk(approval.params ?? {}, true);
  return out;
}

/** Publication facts are rendered consistently in the queue, the request and its details. */
export function publicationFacts(approval: Pick<Approval, "params">, locale: string, timeZone?: string) {
  const params = approval.params;
  const account = typeof params?.account === "string" ? params.account.trim() : "";
  const original =
    typeof params?.publish_at === "string" && /^\d{4}-\d{2}-\d{2}T/.test(params.publish_at) ? params.publish_at : "";
  const date = original ? new Date(original) : null;
  const when =
    date && Number.isFinite(date.getTime())
      ? new Intl.DateTimeFormat(locale, {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
          timeZoneName: "short",
          timeZone,
        }).format(date)
      : "";
  return { account, when, original, line: [account, when].filter(Boolean).join(" · ") };
}

export function approvalFieldLabel(t: TFunction, key: string) {
  if (key === "flowSteps") return t("approvals.fields.flowSteps");
  if (key === "diagram" || key === "version" || key === "revision" || key === "graphHash")
    return t(`approvals.fields.${key}`);
  if (key === "account") return t("ux.approvalAccount");
  if (key === "publish_at") return t("ux.approvalPublishAt");
  const named = key.replace(/_id$/, "");
  if (named === "type") return t("ux.approvalMedia");
  if (named === "title" || named === "client" || named === "caption" || named === "date" || named === "channel")
    return t(`approvals.fields.${named}`);
  return undefined;
}

export function approvalReason(t: TFunction, approval: Pick<Approval, "tool">) {
  return approval.tool === "activate_diagram_flow" ? t("approvals.diagramFlow.reason") : undefined;
}

function diagramFlowSteps(t: TFunction, value: unknown[]) {
  const tt = t as unknown as Tt;
  return value.flatMap((step) => {
    if (typeof step !== "object" || !step) return [];
    const { id, op, minimum, outputs } = step as Record<string, unknown>;
    if (typeof id !== "string" || typeof op !== "string" || !Array.isArray(outputs)) return [];
    const named = tt(`approvals.diagramFlow.${op}`, { defaultValue: op });
    const destinations = outputs.flatMap((output) => {
      if (typeof output !== "object" || !output || typeof output.to !== "string") return [];
      const { to, branch } = output;
      return [
        typeof branch === "boolean"
          ? `${t(branch ? "approvals.diagramFlow.yes" : "approvals.diagramFlow.no")} → ${to}`
          : to,
      ];
    });
    return [
      `${id}: ${named}${typeof minimum === "number" ? ` ≥ ${minimum}` : ""}${destinations.length ? ` (${destinations.join("; ")})` : ""}`,
    ];
  });
}

/**
 * Its values in words, label and value ("Issue id", "ACME-177"), one level into objects, without the inner
 * tool's name. Lists keep them short (`long: false`, at most `max`): without ids (a UUID says nothing to a person) and,
 * for a message (`approvalLetter`), without its subject, recipients and text, which its card shows as the message. The details
 * show every one, but code where the screen asks (`code: false`: it shows `approvalCode` apart).
 */
export function approvalValues(
  approval: Pick<Approval, "params" | "connector" | "email"> & Partial<Pick<Approval, "tool">>,
  {
    max = Number.POSITIVE_INFINITY,
    long = false,
    code = true,
    locale,
    label,
    display,
    ids = true,
    translate,
  }: {
    max?: number;
    long?: boolean;
    /** False leaves out the values that are code (`approvalCode`). */
    code?: boolean;
    /** Numbers in the locale's format ("97.000"); grouped from five digits, so a year or an id stays as is. */
    locale?: string;
    /** A field's name in the reader's words (`approvals.fields.*`); none: the field's own name, humanized. */
    label?: (key: string) => string | undefined;
    display?: (key: string, value: string) => string;
    /** False leaves out the values that are only ids (a file's, a card's): they say nothing to a person. */
    ids?: boolean;
    translate?: TFunction;
  } = {},
): [string, string][] {
  // Grouped from five digits by hand: Hermes reads `useGrouping` as a boolean, so "min2" would group a year.
  const formatNumber = locale
    ? (v: number) =>
        new Intl.NumberFormat(locale, { maximumFractionDigits: 4, useGrouping: Math.abs(v) >= 10000 }).format(v)
    : null;
  // An email is said by its sentence and its letter; its fields aren't values.
  if (approval.email) return [];
  const skip = innerTool(approval) ? "name" : null;
  const letter = !long && approvalLetter(approval);
  const out: [string, string][] = [];
  const plain = (v: unknown) => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  const walk = (obj: Record<string, unknown>, top: boolean) => {
    for (const [k, v] of Object.entries(obj)) {
      if (top && k === skip) continue;
      if (!code && typeof v === "string" && isCodeKey(k)) continue;
      if (letter && (k === "subject" || k === "to" || (BODY_KEYS as readonly string[]).includes(k))) continue;
      const name = label?.(k) ?? humanize(k);
      if (k === "flowSteps" && translate && Array.isArray(obj.flowPlan)) {
        const text = diagramFlowSteps(translate, obj.flowPlan).join("; ");
        if (text && long) out.push([name, text]);
      } else if (plain(v)) {
        const text = typeof v === "number" && formatNumber ? formatNumber(v) : String(v).trim();
        if (!ids && isUuid(text)) continue;
        if (text && (long || (text.length <= 60 && !isUuid(text)))) out.push([name, display?.(k, text) ?? text]);
      } else if (Array.isArray(v) && v.length > 0 && v.every(plain)) {
        if (!ids && v.every((x) => isUuid(String(x).trim()))) continue;
        // A list of names (the branches to delete) is one value; on a card it is cut, never left out.
        const text = v.map(String).join(", ");
        out.push([name, long || text.length <= 60 ? text : `${text.slice(0, 59)}…`]);
      } else if (top && v && typeof v === "object" && !Array.isArray(v)) walk(v as Record<string, unknown>, false);
    }
  };
  walk(approval.params ?? {}, true);
  return out.slice(0, max);
}

/**
 * What of a connected app's editable message its words don't say: the rest of its values (the channel or chat it goes
 * to, who sees it), which a card keeps on its face beside the message (docs/adr/doug-0131-editable-approval-drafts.md).
 * Empty for an email (its preview says to whom) and for anything that isn't a connected app's.
 */
export function draftContext(
  approval: Pick<Approval, "params" | "connector" | "email"> & Partial<Pick<Approval, "tool">>,
  locale: string,
) {
  if (approval.email || !approval.connector) return "";
  const said: readonly string[] = ["subject", ...BODY_KEYS, ...(approvalLetter(approval) ? ["to"] : [])];
  const rest = (values: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(values).filter(([key]) => !said.includes(key)));
  const params = approval.params ?? {};
  const inner = params.arguments;
  const wrapped = typeof params.name === "string" && inner && typeof inner === "object" && !Array.isArray(inner);
  const trimmed = wrapped ? { ...params, arguments: rest(inner as Record<string, unknown>) } : rest(params);
  return approvalValues({ ...approval, params: trimmed }, { max: 4, locale })
    .map(([label, value]) => `${label}: ${value}`)
    .join(" · ");
}

/** Articles in an action's slug (`GITHUB_CREATE_AN_ISSUE_COMMENT`) that only make its words longer. */
const SLUG_ARTICLES = new Set(["a", "an", "the"]);

/**
 * An action a tool runs for the agent (Composio's slugs), in words: what it does, then its app as it writes its name
 * ("Comentar numa issue (GitHub)"). The slug itself is for a title on hover.
 */
export function actionName(t: TFunction, slug: string) {
  const known = toolKey(slug);
  const [first = "", ...rest] = slug.toLowerCase().split("_");
  const name = known.app ? known.key : rest.filter((w) => !SLUG_ARTICLES.has(w)).join("_");
  return name ? `${toolName(t, partsOf(name, null, true), name)} (${known.app ?? humanize(first)})` : humanize(slug);
}

/** A routine's own action that lets its commands use a Vault key (`vault:NAME`); mirrors engine `routine-keys.ts`. */
const VAULT_ACTION_PREFIX = "vault:";

/** The Vault key of a routine's own action, or null for a connected app's action. */
export const routineVaultKey = (action: string) =>
  action.startsWith(VAULT_ACTION_PREFIX) ? action.slice(VAULT_ACTION_PREFIX.length) || null : null;

/** A routine's own actions split: what it does in connected apps, and the Vault keys its commands may use. */
export const splitOwnActions = (own: readonly string[]) => ({
  apps: own.filter((a) => !routineVaultKey(a)),
  keys: own.flatMap((a) => routineVaultKey(a) ?? []),
});

/**
 * One of a routine's own actions (`Routine.ownActions`) in words: a Vault key by its name, a Composio slug (upper case)
 * by its app, else the tool's name.
 */
export const ownActionName = (t: TFunction, name: string) => {
  const key = routineVaultKey(name);
  if (key) return t("routines.vaultKeys.named", { key });
  return /^[A-Z0-9_]+$/.test(name) ? actionName(t, name) : toolName(t, partsOf(name), name);
};

/** A remembered push (`owner/repo:branch`) in words: "enviar para ana/fix em acme/app". */
function pushWords(t: TFunction, target: string) {
  const at = target.indexOf(":");
  return t("approval.always.pushTo", { repo: target.slice(0, at), branch: target.slice(at + 1) });
}

/** A command rule's tool (no connection, its action the command's kind); mirrors engine `approval-rules.ts` `COMMAND_RULE_TOOL`. */
export const COMMAND_RULE_TOOL = "command";

/** What "Aprovar sempre" covers on a card, in words: each action the tool runs, else the tool itself. */
export function approveAlwaysWords(t: TFunction, approval: Pick<Approval, "approveAlways">) {
  const kind = approval.approveAlways;
  if (!kind) return "";
  if (kind.routineId) return kind.actions.map((name) => ownActionName(t, name)).join(", ");
  if (kind.tool === COMMAND_RULE_TOOL) return kind.actions.join(", ");
  if (kind.tool === BRANCH_PUSH) return kind.actions.map((target) => pushWords(t, target)).join(", ");
  const tool = toolName(t, partsOf(kind.tool), kind.tool);
  if (sqlReadsTarget(kind.actions[0]) !== null) return tool;
  return kind.actions.length > 0 ? kind.actions.map((slug) => actionName(t, slug)).join(", ") : tool;
}

/**
 * "Aprovar sempre", "Aprovar sempre leituras" where only the SQL reads of one project would be covered, or "Sempre
 * nesta rotina" on a routine's card.
 */
export const approveAlwaysLabel = (t: TFunction, approval: Pick<Approval, "approveAlways">) =>
  t(
    approval.approveAlways?.routineId
      ? "approval.always.routine"
      : sqlReadsTarget(approval.approveAlways?.actions[0]) === null
        ? "approval.always.button"
        : "approval.always.reads",
  );

/** The name of the routine "Sempre nesta rotina" keeps a kind for; null on any other card. */
export function alwaysRoutineName(t: TFunction, approval: Pick<Approval, "approveAlways" | "origin">) {
  if (!approval.approveAlways?.routineId) return null;
  const origin = approval.origin;
  return (origin?.kind === "routine" && origin.routineName) || t("approval.always.thisRoutine");
}

/**
 * The line under "Aprovar sempre", on the card's face: exactly what approving for good covers (with any values, one
 * branch, or only the reads of one project) and where to undo it.
 */
export function approveAlwaysHint(
  t: TFunction,
  approval: Pick<Approval, "approveAlways"> & Partial<Pick<Approval, "origin">>,
  agentName: string,
) {
  const routine = alwaysRoutineName(t, { origin: null, ...approval });
  if (routine) return t("approval.always.noteRoutine", { routine, actions: approveAlwaysWords(t, approval) });
  const target = sqlReadsTarget(approval.approveAlways?.actions[0]);
  const key =
    target !== null
      ? target
        ? "approval.always.noteReads"
        : "approval.always.noteReadsAll"
      : approval.approveAlways?.tool === BRANCH_PUSH
        ? "approval.always.noteTarget"
        : approval.approveAlways?.tool === COMMAND_RULE_TOOL
          ? "approval.always.noteCommand"
          : "approval.always.note";
  return t(key, { ...agentGrammar(agentName), actions: approveAlwaysWords(t, approval), target: target ?? "" });
}

/** Where a rule applies, for its list: the connection's name, or the agent's computer for a command. */
export const approvalRuleServer = (t: TFunction, rule: Pick<ApprovalRule, "server">) =>
  rule.server ?? t("approval.always.computer");

/** A rule the agent runs without asking, in words: a push by its branch, its action, else the tool as labelled. */
export function approvalRuleWords(
  t: TFunction,
  rule: Pick<ApprovalRule, "tool" | "action" | "toolLabel"> & { connectionId?: string | null },
) {
  const target = sqlReadsTarget(rule.action);
  if (target !== null) {
    const words = t("approval.always.readsRule", { tool: rule.toolLabel });
    return target ? `${words} · ${target}` : words;
  }
  if (rule.tool === BRANCH_PUSH && rule.action) return pushWords(t, rule.action);
  if (rule.tool === COMMAND_RULE_TOOL && !rule.connectionId) return rule.action;
  if (rule.action) return actionName(t, rule.action);
  return labelIsName(rule.toolLabel, rule.tool) ? toolName(t, partsOf(rule.tool), rule.tool) : rule.toolLabel;
}

/** How an action prepared ahead ended without running, in a line (its card, Aprovações, the phone's sheet). */
export function aheadEndLine(t: TFunction, a: Pick<Approval, "runAt" | "status" | "executedAt" | "decidedAt">) {
  const phase = aheadPhase(a);
  return phase === "lapsed" || phase === "unapproved" || phase === "canceled" ? t(`approval.ahead.${phase}`) : null;
}

/**
 * How a decided approval ended, as the line that takes its card's place says it, the same on the web and the
 * phone: "Aprovado por você", "Recusado por Ana", "Expirou", "Cancelado".
 */
export function decisionOutcome(
  t: TFunction,
  a: Pick<Approval, "status" | "decidedByUserId" | "decidedForUserId"> & Partial<Pick<Approval, "supersededById">>,
  meId: string | null,
  nameOf: (userId: string) => string | undefined,
): string {
  if (a.status === "canceled" && a.supersededById) return t("approval.outcomeSuperseded");
  if (a.status === "expired" || a.status === "canceled") return t(`approvals.status.${a.status}`);
  const approved = a.status === "approved";
  const by = a.decidedByUserId;
  // Someone covering decided it (ADR 0139): "Aprovado por Bruno, cobrindo Ana".
  const covered = a.decidedForUserId;
  if (by && covered) {
    const verb = approved ? "Approved" : "Refused";
    if (by === meId) return t(`approval.outcome${verb}ByYouCovering`, { for: nameOf(covered) ?? "" });
    if (covered === meId) return t(`approval.outcome${verb}CoveringYou`, { name: nameOf(by) ?? "" });
    return t(`approval.outcome${verb}Covering`, { name: nameOf(by) ?? "", for: nameOf(covered) ?? "" });
  }
  if (by && by === meId) return t(approved ? "approval.outcomeApprovedByYou" : "approval.outcomeRefusedByYou");
  const name = by ? nameOf(by) : undefined;
  if (name) return t(approved ? "approval.outcomeApprovedBy" : "approval.outcomeRefusedBy", { name });
  return t(approved ? "approvals.status.approved" : "approvals.status.refused");
}

/** Who an approval waits for, by name: the people `request_approval` asked (ADR 0126), else the agent's owner. */
export const approvalWaitsFor = (approval: Pick<Approval, "approvers">, ownerName: string | undefined) =>
  approval.approvers?.label || ownerName;

/**
 * Who a shared card's requests wait for: one `request_approval` and an ordinary approval of the same agent can share
 * a card while different people decide them, so every distinct name of the waiting requests (all of them once none
 * waits).
 */
export function approvalGroupWaitsFor(items: Pick<Approval, "approvers" | "status">[], ownerName: string | undefined) {
  const waiting = items.filter((a) => a.status === "pending");
  const names = new Set((waiting.length > 0 ? waiting : items).map((a) => approvalWaitsFor(a, ownerName)));
  return [...names].filter(Boolean).join(", ") || undefined;
}

/**
 * The line saying the person whose request it is decides it too, as an approver by role (ADR 0126): while it waits
 * and once they decided it. Null for any other approval.
 */
export function requesterDecidesLine(t: TFunction, a: Pick<Approval, "approvers" | "status" | "decidedByUserId">) {
  const asked = a.approvers;
  if (!asked?.requesterDecides || !asked.requestedByUserId) return null;
  if (a.status !== "pending" && a.decidedByUserId !== asked.requestedByUserId) return null;
  return t("approval.requesterDecides");
}

/** Whom I cover, in a line (ADR 0139): "Quando a pessoa estiver fora · até 10 de nov. · Cobrindo agora". */
export function coveringLine(t: TFunction, locale: string, c: Pick<ApprovalCoverView, "mode" | "endsAt" | "active">) {
  return [
    t(c.mode === "always" ? "approvalCover.always" : "approvalCover.coveringWhileOut"),
    c.endsAt ? t("approvalCover.coveringUntil", { date: formatShortDate(locale, c.endsAt) }) : null,
    c.active ? t("approvalCover.coveringNow") : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * What the right hand did with a card (ADR 0139 §2), in a line: "Aprovado pelo Gerente em nome de Ana", "O Gerente
 * passou para você: …". What is only about the person it decided for (passed, out of reach, its own, a cap) is said
 * to them alone: null for anyone else.
 */
export function delegateLine(
  t: TFunction,
  d: CardDelegate,
  meId: string | null,
  nameOf: (userId: string) => string | undefined,
  rightHandName: string,
): string | null {
  const mine = d.forUserId === meId;
  const name = rightHandName;
  const forName = nameOf(d.forUserId) ?? "";
  switch (d.state) {
    case "deciding":
      return mine
        ? t("rightHandApprovals.card.decidingForYou", { name })
        : t("rightHandApprovals.card.deciding", { name, for: forName });
    case "approved":
      return mine
        ? t("rightHandApprovals.card.approvedForYou", { name })
        : t("rightHandApprovals.card.approved", { name, for: forName });
    case "undone":
      return d.undoneByUserId === meId
        ? t("rightHandApprovals.card.undoneByYou")
        : t("rightHandApprovals.card.undoneBy", { name: nameOf(d.undoneByUserId ?? "") ?? "" });
    default:
      if (!mine) return null;
      if (d.state === "passed")
        return d.reason
          ? t("rightHandApprovals.card.passedWhy", { name, reason: d.reason })
          : t("rightHandApprovals.card.passed", { name });
      return t(`rightHandApprovals.card.${d.state}`, { name });
  }
}

/** "Desfazer arquiva a Triagem. Vale até 09:42.": what Desfazer does, and until when. */
export function delegateUndoLine(t: TFunction, locale: string, d: CardDelegate, agentName: string | null) {
  const end = d.undoUntil ? new Date(d.undoUntil) : null;
  // It lasts a day: tomorrow's word ("amanhã", "tomorrow") before the hour when it ends then.
  const tomorrow = end && end.toDateString() !== new Date().toDateString() ? `${relativeDay(locale, 1)}, ` : "";
  const until = end ? `${tomorrow}${formatTime(locale, end.toISOString())}` : "";
  return agentName
    ? t("rightHandApprovals.card.undoArchives", { name: agentName, until })
    : t("rightHandApprovals.card.undoSettings", { until });
}
