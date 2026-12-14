import type { AuthConfig, OrgSummary } from "@talos/client";
import { showsAbout } from "@talos/client/lib/about";
import { billingEnabled } from "@talos/client/lib/billing";
import { canOpenGovernance } from "@talos/client/lib/governance";
import { can } from "@talos/client/lib/permissions";
import { personalSettingsShort } from "@talos/client/lib/personal-view";
import { SETTINGS_PARTS, type SettingsParts, settingsEntry } from "@talos/client/lib/settings-nav";
import { DEV_SETTINGS, SIMPLE_SETTINGS, SIMPLE_SETTINGS_PARTS, showsAdvanced } from "@talos/client/lib/simple-mode";
import { supportContactOf } from "@talos/client/lib/support";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import type { IconName } from "@talos/ui";

import {
  isSettingsSection,
  MOVED_SETTINGS_SECTIONS,
  RIGHT_HAND_SECTION,
  SETTINGS_SECTION_IDS,
  type SettingsSection,
  settingsSearch,
} from "./settings-route";

// Apart from the settings page so the shell (⌘K, the sidebar) and the settings routes' guards can read
// the sections without loading the page itself.

export {
  isSettingsSection,
  MOVED_SETTINGS_SECTIONS,
  RIGHT_HAND_SECTION,
  SETTINGS_SECTION_IDS,
  type SettingsSection,
  settingsSearch,
};

/**
 * Every settings section with who can open it on this server, in the order the list and each entry's tabs show them:
 * an entry, then the sections its page holds (`SETTINGS_PARTS`), then what goes under Advanced.
 */
export const SETTINGS_SECTIONS: {
  id: SettingsSection;
  icon: IconName;
  allowed: (org: OrgSummary, server: AuthConfig | undefined) => boolean;
}[] = [
  // Geral (docs/adr/doug-0055-redesign-vidro.md): a list of the workspace's own pages, Modo Dev at its end. A personal
  // workspace keeps its own list (ADR 0159).
  { id: "start", icon: "settings", allowed: (o) => !isPersonal(o) },
  // Desenvolvedor: the technical settings, with Modo Dev on (doug-0045's choice, renamed).
  { id: "developer", icon: "code", allowed: (o) => !isPersonal(o) && showsAdvanced(o) },
  // Mine, not the workspace's: my profile here and what this device keeps (the nav shows my face for it).
  { id: "account", icon: "person", allowed: () => true },
  // What reaches my devices as a notification here (ADR 0071 §8).
  { id: "notifications", icon: "bell", allowed: () => true },
  // The desktop app for this computer and the phone apps, for everyone: a tab of Your account.
  { id: "download", icon: "download", allowed: () => true },
  // Who approves for me, and whom I approve for (ADR 0139).
  { id: "approvals", icon: "approve", allowed: () => true },
  // AI apps (ADR 0119): each person connects their own, in this workspace.
  { id: "apps", icon: "link", allowed: () => true },
  // Who runs this installation and how to reach them (`SUPPORT_EMAIL`, `SUPPORT_WHATSAPP`): for everyone, only where
  // the operator set an address. A personal workspace keeps it as a tab of Your account.
  {
    id: "support",
    icon: "question",
    allowed: (_o, server) => supportContactOf(server) !== null,
  },
  // The workspace's sections are for who runs it: a member keeps only their own (above) and what they use themselves
  // (the people, where a member who may not invite suggests someone (ADR 0090), connectors, computers, AI accounts).
  { id: "general", icon: "settings", allowed: (o) => can(o, "configure") },
  // GIFs and stickers in chat (ADR 0091): who configures the workspace.
  { id: "media", icon: "sticker", allowed: (o) => can(o, "configure") },
  // Voice messages (ADR 0100): who configures the workspace, on a self-hosted server only. agentes.chat Cloud runs its
  // own speech engine, so the section has nothing to offer there (product decision).
  // Live voice with GPT-Live (ADR doug-0006) is the workspace's own key, on any server, so the section shows everywhere.
  { id: "voice", icon: "mic", allowed: (o) => can(o, "configure") },
  { id: "members", icon: "members", allowed: () => true },
  // Convites (ADR 0184): People's second tab, for who may invite: the requests waiting, the links and the e-mails.
  { id: "invites", icon: "mail", allowed: (o) => can(o, "invite_people") },
  // Cargos (ADR 0085): an entry of its own, for who manages them.
  { id: "roles", icon: "shield", allowed: (o) => can(o, "manage_roles") },
  // Governança (docs/adr/doug-0136-guardrails-and-governance.md): an entry of its own for who configures, manages
  // agents, reads the history or approves actions; tabs of its own inside (`?tab=`).
  { id: "governance", icon: "shield", allowed: (o) => canOpenGovernance(o) },
  // "IA e uso", for everyone (ADR 0063): the workspace's AI accounts with their meters, what each person does with
  // their own, and the agents whose details they see, in tokens and percentages. The workspace's API keys only for who
  // manages them, money and the workspace's report only for who has `view_usage`.
  { id: "usage", icon: "wallet", allowed: () => true },
  // Only where a billing service runs (ADR 0079), for who may open it.
  { id: "billing", icon: "coin", allowed: (o, server) => billingEnabled(server) && can(o, "manage_billing") },
  { id: "connectors", icon: "plug", allowed: () => true },
  // Integration apps (ADR 0251): a tab of Connectors, for who manages connectors.
  { id: "integrations", icon: "bolt", allowed: (o) => can(o, "manage_connectors") },
  // Every member keeps skills of their own there; the team's library is changed by who manages agents.
  { id: "skills", icon: "bulb", allowed: () => true },
  // Every member keeps their own logins, keys and contacts there; team items show to who they're shared with (ADR 0144).
  { id: "vault", icon: "lock", allowed: () => true },
  { id: "access", icon: "agent", allowed: (o) => can(o, "manage_agents") },
  // The clients of the installation's own approval portal, and their links (docs/adr/doug-0031): only where this
  // server keeps its own portal, for who may give agents work.
  {
    id: "portal",
    icon: "send",
    allowed: (o, server) => server?.approvalPortalEmbedded === true && can(o, "assign_work"),
  },
  // Every member sees the devices and can connect one (ADR 0025): computers and the phones they reach.
  { id: "devices", icon: "computer", allowed: (o) => can(o, "read") },
  // The MCP servers each computer's coding CLIs load, and which the workspace's turns use (docs/adr/doug-0152-cli-mcps.md).
  { id: "mcps", icon: "code", allowed: (o) => can(o, "read") },
  { id: "storage", icon: "drive", allowed: (o) => can(o, "configure") },
  { id: "import", icon: "archiveBox", allowed: (o) => can(o, "create_agents") },
  // What agents did and people changed: only for who may see it (it shows everyone's work).
  { id: "audit", icon: "shield", allowed: (o) => can(o, "view_audit") },
  // The companies that asked for TALOS on the page: the installation's owner alone, on a self-hosted server.
  {
    id: "companies",
    icon: "mail",
    allowed: (_o, server) => !!server && !server.cloud && server.companyRequests === true,
  },
  // AGPL-3.0's legal notices and the license's required attribution: for everyone on a self-hosted server, never
  // hidden there; none on agentes.chat Cloud (`showsAbout`).
  { id: "about", icon: "info", allowed: (_o, server) => showsAbout(server) },
];

/**
 * The short list of this workspace's settings: a personal one's own (ADR 0159 §3, People on it once `others` are
 * members), a team's entries; in simple mode (docs/adr/doug-0045-simple-mode.md, `advanced` off) a team's four.
 */
export const settingsShort = (
  org: Pick<OrgSummary, "mode">,
  _server: AuthConfig | undefined,
  others?: number,
  advanced = true,
): readonly string[] =>
  isPersonal(org) ? personalSettingsShort(others) : advanced ? [...SIMPLE_SETTINGS, DEV_SETTINGS] : SIMPLE_SETTINGS;

/** Which sections each entry holds as tabs: simple mode's in a team's workspace with `advanced` off. */
export const settingsParts = (org: Pick<OrgSummary, "mode">, _advanced = true): SettingsParts =>
  isPersonal(org) ? SETTINGS_PARTS : SIMPLE_SETTINGS_PARTS;

/** The nav entry that stands for the open section: the one whose page holds it, else the section itself. */
export function settingsNavEntry(
  current: SettingsSection,
  open: readonly SettingsSection[],
  short: readonly string[],
  parts: SettingsParts = SETTINGS_PARTS,
): SettingsSection {
  const entry = settingsEntry(current, new Set(open), short, parts);
  return isSettingsSection(entry) ? entry : current;
}
