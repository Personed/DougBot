/**
 * The kinds of data an agent can reach (docs/adr/doug-0152-auditable-ai-governance.md, part 2), read from what it was
 * granted, never typed: a fixed table from a connection's kind and a built-in scope to a data class. A class says what
 * an agent's grants reach, not what it actually read.
 */

export const DATA_CLASSES = [
  "email",
  "files",
  "calendar",
  "finance",
  "customer_data",
  "code",
  "web",
  "messaging",
  "analytics",
  "tasks",
  "credentials",
  "database",
  "other",
] as const;
export type DataClass = (typeof DATA_CLASSES)[number];

/** Catalog connectors (`connector_connections.connector`) by the data they hold. Unlisted ones are `other`. */
const CONNECTOR_CLASSES: Record<string, DataClass[]> = {
  // Files and documents.
  drive: ["files"],
  "google-docs": ["files"],
  "google-sheets": ["files"],
  onedrive: ["files"],
  dropbox: ["files"],
  notion: ["files"],
  airtable: ["files", "database"],
  canva: ["files"],
  figma: ["files"],
  miro: ["files"],
  gamma: ["files"],
  frameio: ["files"],
  zimstudio: ["files"],
  sanity: ["files"],
  contentful: ["files"],
  webflow: ["files"],
  wix: ["files"],
  granola: ["files"],
  fireflies: ["files"],
  // Calendars.
  "google-calendar": ["calendar"],
  calendly: ["calendar", "customer_data"],
  // Money.
  stripe: ["finance", "customer_data"],
  paypal: ["finance", "customer_data"],
  square: ["finance", "customer_data"],
  mercadopago: ["finance", "customer_data"],
  revenuecat: ["finance"],
  superwall: ["finance"],
  paddle: ["finance", "customer_data"],
  abacatepay: ["finance", "customer_data"],
  // Customers and outreach.
  intercom: ["customer_data", "messaging"],
  "intercom-eu": ["customer_data", "messaging"],
  zendesk: ["customer_data"],
  hubspot: ["customer_data"],
  salesforce: ["customer_data"],
  attio: ["customer_data"],
  close: ["customer_data"],
  klaviyo: ["customer_data", "email"],
  jotform: ["customer_data"],
  tally: ["customer_data"],
  millionsend: ["email", "customer_data"],
  resend: ["email"],
  // Code and infrastructure.
  github: ["code"],
  gitlab: ["code"],
  sentry: ["code"],
  supabase: ["code", "database"],
  "supabase-readonly": ["database"],
  neon: ["database"],
  prisma: ["database"],
  netlify: ["code"],
  vercel: ["code"],
  railway: ["code"],
  "cloudflare-bindings": ["code"],
  "cloudflare-observability": ["code"],
  expo: ["code"],
  postman: ["code"],
  datadog: ["code"],
  grafana: ["code"],
  jam: ["code"],
  // Conversations and social networks.
  slack: ["messaging"],
  "microsoft-teams": ["messaging"],
  whatsapp: ["messaging"],
  telegram: ["messaging"],
  instagram: ["messaging"],
  facebook: ["messaging"],
  linkedin: ["messaging"],
  youtube: ["messaging"],
  pinterest: ["messaging"],
  reddit: ["messaging"],
  x: ["messaging"],
  threads: ["messaging"],
  tiktok: ["messaging"],
  // Analytics and ads.
  posthog: ["analytics"],
  mixpanel: ["analytics"],
  amplitude: ["analytics"],
  himetrica: ["analytics"],
  semrush: ["analytics"],
  ahrefs: ["analytics"],
  "meta-ads": ["analytics", "finance"],
  "tiktok-ads": ["analytics", "finance"],
  // Work items.
  linear: ["tasks"],
  atlassian: ["tasks", "files"],
  asana: ["tasks"],
  monday: ["tasks"],
  clickup: ["tasks"],
  todoist: ["tasks"],
};

/** Built-in scopes by the data they reach; the ones absent reach nothing of note (memory, skills). */
const BUILTIN_CLASSES: Record<string, DataClass[]> = {
  "drive:read": ["files"],
  "drive:write": ["files"],
  "wiki:read": ["files"],
  "wiki:write": ["files"],
  "issues:read": ["tasks"],
  "issues:write": ["tasks"],
  "calendar:read": ["calendar"],
  "calendar:write": ["calendar"],
  "sandbox:run": ["code"],
  "desktop:use": ["code"],
  "browser:use": ["web"],
  "vault:read": ["credentials"],
  "vault:write": ["credentials"],
};

/** What a connection is, as far as data goes: a catalog connector, a mailbox or a database. */
export type ConnectionKind = { type: "connector"; connector: string } | { type: "mail" } | { type: "database" };

/** The classes one connection reaches, whatever scope of it is granted. */
export function connectionClasses(kind: ConnectionKind): DataClass[] {
  if (kind.type === "mail") return ["email"];
  if (kind.type === "database") return ["database"];
  return CONNECTOR_CLASSES[kind.connector] ?? ["other"];
}

/** The classes one built-in scope reaches; `*` (every built-in tool) reaches all of theirs. */
export function builtinClasses(scope: string): DataClass[] {
  if (scope === "*") return [...new Set(Object.values(BUILTIN_CLASSES).flat())];
  return BUILTIN_CLASSES[scope] ?? [];
}

/** Built-in scopes that widen an agent's reach enough to ask for an impact assessment again. */
export const SENSITIVE_BUILTIN_SCOPES: ReadonlySet<string> = new Set([
  "*",
  "sandbox:run",
  "desktop:use",
  "browser:use",
  "vault:read",
  "vault:write",
  "calendar:write",
]);

/** Classes in the fixed order of `DATA_CLASSES`, each once. */
export const sortedClasses = (classes: Iterable<DataClass>): DataClass[] => {
  const set = new Set(classes);
  return DATA_CLASSES.filter((c) => set.has(c));
};
