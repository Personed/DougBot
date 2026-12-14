import type { AppNotification, Approval, PortalPipelineEntry } from "../api/types";

/**
 * Decisões' chips (docs/adr/doug-0055-redesign-vidro.md §9): what waits on the person, sorted by what it asks of them.
 * Read from the inbox's own rows (no store of its own): `approve` is a yes or no on something an agent or someone
 * asks to do, `connect` an app, account, key or computer to connect, `spend` money or a limit. `other` (a question,
 * a notice) shows only under Tudo.
 */
export const DECISION_FILTERS = ["all", "approve", "connect", "proposals", "spend"] as const;
export type DecisionFilter = (typeof DECISION_FILTERS)[number];
export type DecisionKind = Exclude<DecisionFilter, "all"> | "other";

const APPROVE = new Set<string>([
  "approval",
  "change_request",
  "join_request",
  "company_request",
  "skill_update",
  "dashboard_proposal",
  "device.join_request",
  "device.access_request",
  "device.tool_request",
  "device.cli_request",
  "device.folder_request",
]);
const CONNECT = new Set<string>([
  "secret_request",
  "computer_ready",
  "machine_connected",
  "browser_handoff",
  "browser_profile_request",
]);
const SPEND = new Set<string>([
  "usage_limit",
  "usage_cap",
  "composio_limit",
  "wallet_credits",
  "plan_reset_unknown",
  "ai_limit",
  "routine_waiting_plan",
]);
/** What the right hand found (`team_watch`): its cause says which. */
const WATCH_SPEND = new Set(["budget_out", "budget_low"]);
const WATCH_CONNECT = new Set(["sign_in", "connector", "mailbox", "database", "computer"]);
/** "Pedir a um admin": an app to connect (a connection request, a webhook's service) or a yes on the rest. */
const ASK_CONNECT = new Set(["connector", "webhook"]);

/**
 * What an approval asks, for Decisões' words (docs/adr/doug-0055-redesign-vidro.md §9): `spend` money (an ad budget,
 * a payment: "Ver", under Gastos), `portal` a piece sent to the client's portal ("Enviar ao portal"), else `approve`.
 */
export function approvalAsks(a: Pick<Approval, "tool" | "scope">): "spend" | "portal" | "approve" {
  const text = `${a.tool} ${a.scope}`.toLowerCase();
  if (/spend|budget|payment|\bpay\b|charge/.test(text)) return "spend";
  if (text.includes("portal")) return "portal";
  return "approve";
}

/** `approval`: the request an `approval` row is about, when it is known (a spend goes under Gastos). */
export function decisionKindOf(
  n: Pick<AppNotification, "kind" | "latest">,
  approval?: Pick<Approval, "tool" | "scope">,
): DecisionKind {
  if (n.kind === "proposal_waiting") return "proposals";
  if (approval && n.kind === "approval" && approvalAsks(approval) === "spend") return "spend";
  const reason = n.latest.reason ?? "";
  if (n.kind === "team_watch")
    return WATCH_SPEND.has(reason) ? "spend" : WATCH_CONNECT.has(reason) ? "connect" : "other";
  if (n.kind === "admin_ask") return ASK_CONNECT.has(reason) ? "connect" : "approve";
  if (APPROVE.has(n.kind)) return "approve";
  if (CONNECT.has(n.kind)) return "connect";
  if (SPEND.has(n.kind)) return "spend";
  return "other";
}

export const inDecisionFilter = (
  filter: DecisionFilter,
  n: Pick<AppNotification, "kind" | "latest">,
  approval?: Pick<Approval, "tool" | "scope">,
) => filter === "all" || decisionKindOf(n, approval) === filter;

/** Lower case without accents: "Decisão" is found by "decisao". */
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Whether every word of `query` is in some of `texts` (accents and case aside); an empty query matches all. */
export function matchesQuery(query: string, texts: readonly (string | null | undefined)[]) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fold(texts.filter(Boolean).join(" "));
  return words.every((w) => hay.includes(w));
}

/** The words a waiting row is found by: who, its own words and where it is. */
export const notificationTexts = (n: AppNotification, extra: readonly (string | null | undefined)[] = []) => [
  n.latest.title,
  n.latest.text,
  n.latest.quote,
  n.source.label,
  ...extra,
];

/**
 * The clients' change requests (docs/adr/doug-0055-redesign-vidro.md §9): one per piece of work the client sent back
 * with words, read from the portal's pipeline (a card's or a post's last note while it waits on an adjustment), the
 * latest first. Nothing is kept here: the portal says it.
 */
export function clientChangeRequests(entries: readonly PortalPipelineEntry[] | undefined): PortalPipelineEntry[] {
  return (entries ?? [])
    .filter((e) => e.stage === "adjusting" && Boolean(e.note?.trim()))
    .sort(
      (a, b) => (b.noteAt ?? "").localeCompare(a.noteAt ?? "") || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
    );
}

/** The message a change request is handed on with: what the client asked, quoted, on which piece of which client. */
export function changeRequestQuote(note: string) {
  return note
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

/**
 * Who a client's change request goes to (docs/adr/doug-0055-redesign-vidro.md §9, the mock's "Passar p/ Rosa"): the
 * agent that made the piece, the first agent on it; else the first person on it who isn't me; null when nobody else is
 * on it (the client's group's agent may take it then, `clientRoomOf`). `kindOf` says what each id is, null for one the
 * workspace no longer knows.
 */
export function changeHandOff(
  members: readonly string[],
  kindOf: (id: string) => "agent" | "person" | null,
  me: string,
): string | null {
  return (
    members.find((id) => kindOf(id) === "agent") ?? members.find((id) => kindOf(id) === "person" && id !== me) ?? null
  );
}

/** A name to compare by: no accents, no case, letters and digits only. */
const plainName = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/**
 * A portal client's group (no column ties them): the first group whose name or shown name holds the client's key or
 * name ("Café Aurora" in #cafe-aurora), as the group's header reads it; null when none does.
 */
export function clientRoomOf<C extends { id: string; name: string; displayName?: string | null }>(
  channels: readonly C[] | undefined,
  client: { client: string; name?: string | null },
): C | null {
  const keys = [plainName(client.client), plainName(client.name ?? "")].filter((k) => k.length >= 3);
  if (keys.length === 0) return null;
  return (
    (channels ?? []).find((c) => {
      const here = [plainName(c.name), plainName(c.displayName ?? "")].filter(Boolean);
      return keys.some((k) => here.some((h) => h === k || h.includes(k)));
    }) ?? null
  );
}
