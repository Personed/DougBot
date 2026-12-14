import type { Database } from "@talos/db";
import { orgMailAccounts } from "../mail/accounts";
import { CONNECTOR_CATALOG } from "./catalog";
import { activeConnections } from "./connections";
import { type ConnectorListingEntry, connectorListing, connectorStates, type ServerCatalog } from "./listing";
import { MCP_PRESETS, type McpPreset } from "./presets";

/**
 * Every app TALOS connects, as one agent reads it (docs/adr/doug-0072-connectors-via-talos.md, §5): what each does,
 * whether this workspace has it, and how to get it. The prompt carries one line pointing here instead of the whole
 * catalog (about 100 apps): the Doug and the agents ask `apps_catalog` when a person names an app or asks what can be
 * connected, so an app is never called off or missing on a guess.
 */

export type AppState = "connected" | "needs_reconnect" | "not_connected" | "unavailable" | "soon";

export interface CatalogApp {
  id: string;
  label: string;
  category: string;
  description: string;
  state: AppState;
  /** Through Composio (by this server's own key or TALOS's connector relay). */
  viaComposio: boolean;
  /** What it does, in a few words each: its actions (Composio) or its scopes (our connectors). */
  can: string[];
}

const MAILBOXES_VIA_COMPOSIO = new Set(["gmail", "outlook"]);
/** The mailboxes connected by IMAP (ADR 0038): off only with `MAIL_IMAP_ENABLED=false`. */
const IMAP_MAILBOXES = new Set(["icloud", "email"]);

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** A Composio action as words: `INSTAGRAM_POST_IG_USER_MEDIA` → "post ig user media". */
function actionWords(preset: McpPreset, action: string): string {
  const prefix = `${preset.composio?.prefix ?? preset.composio?.toolkit ?? ""}_`.toUpperCase();
  const bare = action.toUpperCase().startsWith(prefix) ? action.slice(prefix.length) : action;
  return bare.toLowerCase().replace(/_+/g, " ").trim();
}

function capabilities(entry: Pick<ConnectorListingEntry, "id" | "label">): string[] {
  const preset = MCP_PRESETS.find((p) => p.id === entry.id);
  if (preset?.composio) return preset.composio.actions.map((a) => actionWords(preset, a));
  const own = CONNECTOR_CATALOG[entry.id];
  if (own) return Object.values(own.scopes).map((s) => s.label);
  return [];
}

/**
 * Why an app can't be connected on this installation, and who does what about it: the exact reason, so the agent
 * never guesses. Composio's apps need this server's own key or TALOS's connector relay, both chosen by whoever runs
 * the server; our own connectors need the server's OAuth app for them.
 */
export function unavailableWhy(label: string, viaComposio: boolean): string {
  if (viaComposio) {
    return `${label} connects through TALOS's connector relay, which this installation turned off (COMPOSIO_RELAY_URL=off), and it has no Composio key of its own (COMPOSIO_API_KEY). Whoever runs this server turns either back on (SELF_HOSTING.md, "Apps through Composio"); nobody in the workspace can do it from the app. Meanwhile use ${label}'s web version in your browser, the person signing in.`;
  }
  if (IMAP_MAILBOXES.has(slug(label))) {
    return `${label} mailboxes are turned off on this server (MAIL_IMAP_ENABLED=false): whoever runs it turns them back on.`;
  }
  return `${label} needs this server's own sign-in app for it (an OAuth app whoever runs the server registers, SELF_HOSTING.md), or an API key when it takes one (Settings › Connected apps › Add MCP). Meanwhile use its web version in your browser.`;
}

/** Whether a service of the catalog connects through Composio (here, or if this server had it on). */
export const connectsViaComposio = (id: string, catalog?: ServerCatalog) =>
  MAILBOXES_VIA_COMPOSIO.has(id) ||
  Boolean(catalog && connectorListing(catalog).find((e) => e.id === id)?.via === "composio");

/** The apps and how this workspace stands with each (`person`: of personal connections only theirs count). */
export async function appsCatalog(
  db: Database,
  orgId: string,
  catalog: ServerCatalog,
  person: string | null,
): Promise<CatalogApp[]> {
  const [connections, mailboxes] = await Promise.all([activeConnections(db, orgId), orgMailAccounts(db, orgId)]);
  // Every connection of the workspace reads as "usable": a state here is the workspace's, not one agent's grants.
  const held = [...connections.map((c) => ({ connectionId: c.id })), ...mailboxes.map((a) => ({ connectionId: a.id }))];
  const states = await connectorStates(db, orgId, catalog, { usable: held, listed: held }, person);
  const listing = connectorListing(catalog);
  return states.map((s) => {
    const entry =
      listing.find((e) => e.label.toLowerCase() === s.label.toLowerCase()) ??
      listing.find((e) => s.names.some((n) => slug(n) === slug(e.id)));
    return {
      id: entry?.id ?? slug(s.label),
      label: s.label,
      category: entry?.category ?? "email",
      description: s.description,
      state: s.state === "usable" || s.state === "not_given" ? "connected" : s.state,
      // The mailboxes Gmail and Outlook go through Composio too (ADR 0038), outside the listing.
      viaComposio: entry?.via === "composio" || MAILBOXES_VIA_COMPOSIO.has(slug(s.label)),
      can: entry ? capabilities(entry) : [],
    };
  });
}

const STATE_WORDS: Record<AppState, string> = {
  connected: "Connected in this workspace",
  needs_reconnect: "Connected, but its sign-in stopped working: someone who manages apps clicks Reconnect on its row",
  not_connected: "Not connected yet, ready in one tap: request_connection (service",
  unavailable: "Not available on this installation",
  soon: "Not open to TALOS yet (its vendor hasn't approved one-click apps)",
};

/** One app in full: what it does and exactly what to do now. */
export function describeApp(app: CatalogApp): string {
  const lines = [`${app.label} (${app.category}): ${app.description}`];
  if (app.can.length > 0) lines.push(`Can: ${app.can.join("; ")}.`);
  if (app.state === "not_connected") {
    lines.push(
      `${STATE_WORDS.not_connected} "${app.label}"): a Connect card here; whoever can connect apps signs in on ${app.label}'s own page and you go on by yourself.${app.viaComposio ? " It connects through Composio, on TALOS's account when this server has no key of its own: nothing to set up." : ""}`,
    );
  } else if (app.state === "unavailable")
    lines.push(`${STATE_WORDS.unavailable}. ${unavailableWhy(app.label, app.viaComposio)}`);
  else lines.push(`${STATE_WORDS[app.state]}.`);
  return lines.join("\n");
}

/** The whole catalog in short: connected first, then what connects in one tap, then the rest, by category. */
export function catalogSummary(apps: CatalogApp[]): string {
  const of = (state: AppState) => apps.filter((a) => a.state === state);
  const byCategory = (list: CatalogApp[]) => {
    const groups = new Map<string, string[]>();
    for (const a of list) groups.set(a.category, [...(groups.get(a.category) ?? []), a.label]);
    return [...groups].map(([category, labels]) => `  ${category}: ${labels.join(", ")}`).join("\n");
  };
  const parts: string[] = [];
  const connected = of("connected");
  parts.push(`Connected here: ${connected.length > 0 ? connected.map((a) => a.label).join(", ") : "none yet"}.`);
  const reconnect = of("needs_reconnect");
  if (reconnect.length > 0) parts.push(`Need reconnecting: ${reconnect.map((a) => a.label).join(", ")}.`);
  const ready = of("not_connected");
  if (ready.length > 0) {
    parts.push(`Ready to connect in one tap (request_connection with the app's name):\n${byCategory(ready)}`);
  }
  const soon = of("soon");
  if (soon.length > 0) parts.push(`Not open to TALOS yet: ${soon.map((a) => a.label).join(", ")}.`);
  const off = of("unavailable");
  if (off.length > 0) {
    const composio = off.filter((a) => a.viaComposio);
    const rest = off.filter((a) => !a.viaComposio);
    if (composio.length > 0) {
      parts.push(
        `Unavailable on this installation: ${composio.map((a) => a.label).join(", ")}. They connect through TALOS's connector relay, which this installation turned off (COMPOSIO_RELAY_URL=off), and it has no Composio key of its own (COMPOSIO_API_KEY): whoever runs the server turns either back on (SELF_HOSTING.md); nobody can from the app.`,
      );
    }
    for (const a of rest) parts.push(`Unavailable: ${unavailableWhy(a.label, false)}`);
  }
  parts.push('For what one app does and how to get it: apps_catalog with "app".');
  return parts.join("\n");
}

/** The apps a name points at: its id, its label, or a word of its label or description ("instagram", "email"). */
export function findApps(apps: CatalogApp[], name: string): CatalogApp[] {
  const key = slug(name);
  if (!key) return [];
  const exact = apps.filter((a) => slug(a.id) === key || slug(a.label) === key);
  if (exact.length > 0) return exact;
  const alias = MCP_PRESETS.find((p) => p.aliases?.some((x) => slug(x) === key))?.id;
  if (alias) return apps.filter((a) => a.id === alias);
  return apps.filter((a) => slug(a.label).includes(key) || slug(a.description).includes(key)).slice(0, 5);
}
