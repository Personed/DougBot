/**
 * Route-level pure definitions & search validation for `/org/$orgId/settings` and
 * `/org/$orgId/settings/$section`, kept dependency-free so initial route chunks never pull `simple-mode` / `no-ai`.
 */
export type SettingsSection =
  | "start"
  | "developer"
  | "account"
  | "notifications"
  | "download"
  | "approvals"
  | "apps"
  | "general"
  | "members"
  | "invites"
  | "roles"
  | "governance"
  | "vault"
  | "audit"
  | "access"
  | "connectors"
  | "integrations"
  | "skills"
  | "storage"
  | "devices"
  | "mcps"
  | "usage"
  | "billing"
  | "import"
  | "media"
  | "voice"
  | "portal"
  | "companies"
  | "support"
  | "about";

export const SETTINGS_SECTION_IDS: readonly SettingsSection[] = [
  "start",
  "developer",
  "account",
  "notifications",
  "download",
  "approvals",
  "apps",
  "support",
  "general",
  "media",
  "voice",
  "members",
  "invites",
  "roles",
  "governance",
  "usage",
  "billing",
  "connectors",
  "integrations",
  "skills",
  "vault",
  "access",
  "portal",
  "devices",
  "mcps",
  "storage",
  "import",
  "audit",
  "companies",
  "about",
];

const SETTINGS_SECTION_SET = new Set<string>(SETTINGS_SECTION_IDS);

export const isSettingsSection = (v: unknown): v is SettingsSection =>
  typeof v === "string" && SETTINGS_SECTION_SET.has(v);

/**
 * Sections that became another one's: Computers is Devices, AI accounts is part of AI and usage. Their addresses
 * still open, on the section that holds them now.
 */
export const MOVED_SETTINGS_SECTIONS: Readonly<Record<string, SettingsSection>> = {
  computers: "devices",
  keys: "usage",
};

/** Where the workspace's right hand is set now: its own page. Its old settings address opens that. */
export const RIGHT_HAND_SECTION = "right_hand";

/**
 * `?connected=github` (back from OAuth), `?review=1` (a custom MCP server to
 * classify), `?mail=connected|failed&account={id}` (back from Gmail/Outlook),
 * `?request={id}&do=approve|deny` (a request to join, from the admins' email),
 * `?delete=1` (the dialog that deletes the workspace, from Geral or Sua conta), `?create=1` (Cargos' Criar cargo, from ⌘K), `?install={link}` (Skills, back from connecting GitHub
 * in Instalar skill: the link to read again, with `agent` when an agent's card opened it) and `?agent={id}`
 * (Auditoria filtered to that agent), `?tab=` (Governança's tab), `?machine={id}` (the computer whose CLIs' MCP servers
 * open, docs/adr/doug-0152-cli-mcps.md).
 */
export const settingsSearch = (
  search: Record<string, unknown>,
): {
  connected?: string;
  outcome?: string;
  review?: string;
  mail?: string;
  account?: string;
  request?: string;
  do?: "approve" | "deny";
  delete?: 1;
  install?: string;
  skill?: string;
  agent?: string;
  /** Uso › Pessoas: the person whose month opens (ADR 0141). */
  person?: string;
  /** Cargos, with Criar cargo open (⌘K). */
  create?: 1;
  /** Governança: the tab it opens on (`overview`, `policies`, `approvals`, `access`, `activity`). */
  tab?: string;
  /** MCPs das CLIs: the computer it opens on. */
  machine?: string;
} => ({
  connected: typeof search.connected === "string" ? search.connected : undefined,
  outcome: typeof search.outcome === "string" ? search.outcome : undefined,
  review: search.review === undefined ? undefined : String(search.review),
  mail: typeof search.mail === "string" ? search.mail : undefined,
  account: typeof search.account === "string" ? search.account : undefined,
  request: typeof search.request === "string" ? search.request : undefined,
  do: search.do === "approve" || search.do === "deny" ? search.do : undefined,
  delete: search.delete === undefined ? undefined : 1,
  install: typeof search.install === "string" ? search.install : undefined,
  skill: typeof search.skill === "string" ? search.skill : undefined,
  agent: typeof search.agent === "string" ? search.agent : undefined,
  person: typeof search.person === "string" ? search.person : undefined,
  create: search.create === undefined ? undefined : 1,
  tab: typeof search.tab === "string" ? search.tab : undefined,
  machine: typeof search.machine === "string" ? search.machine : undefined,
});
