import { and, type Executor, eq, schema, sql } from "@dougbot/db";

const { organizationMembers } = schema;

/** How a conversation's rows are drawn. Mirrored in packages/client/src/lib/chat-look.ts, which also holds the defaults. */
export const CHAT_STYLES = ["comfortable", "left", "bubbles", "compact"] as const;
export type ChatStyle = (typeof CHAT_STYLES)[number];
/** My bubbles in the Bolhas style: a light tint or the solid color. */
export const CHAT_TONES = ["light", "strong"] as const;
export type ChatTone = (typeof CHAT_TONES)[number];
/** Where a conversation opens: at its newest message, or where the person stopped reading. */
export const CHAT_OPEN_AT = ["latest", "read"] as const;
export type ChatOpenAt = (typeof CHAT_OPEN_AT)[number];
/** Tamanho do texto of the messages, smallest first. */
export const CHAT_TEXT_SIZES = ["xs", "sm", "md", "lg", "xl"] as const;
export type ChatTextSize = (typeof CHAT_TEXT_SIZES)[number];

/** Início's sections a person can hide ("Personalizar"): the team's agenda, their tasks, the board, since their last
 * visit, the routines coming up. */
export const HOME_SECTIONS = ["team", "tasks", "board", "since", "routines"] as const;
export type HomeSection = (typeof HOME_SECTIONS)[number];

/**
 * The widgets of the home's swipeable row (docs/adr/doug-0055-redesign-vidro.md), two to a page. Mirrored in
 * packages/client/src/lib/chat-look.ts.
 */
export const HOME_WIDGETS = [
  "decisions",
  "changes",
  "working",
  "agenda",
  "portal",
  "review",
  "deliveries",
  "aiUsage",
  "whatsapp",
  "tasks",
  "routines",
] as const;
export type HomeWidget = (typeof HOME_WIDGETS)[number];

/** Only what the person chose: a key not here keeps the app's default. */
export interface ChatPrefs {
  channelStyle?: ChatStyle;
  dmStyle?: ChatStyle;
  channelTone?: ChatTone;
  dmTone?: ChatTone;
  openAt?: ChatOpenAt;
  textSize?: ChatTextSize;
  /** Show every message in full, without folding it behind See more. */
  fullMessages?: boolean;
  /**
   * "Always send" (ADR 0160 §12): a report an agent offers about the app goes with its reply, without asking. Kept
   * here because it is theirs alone, per workspace, on every device.
   */
  feedbackAuto?: boolean;
  /** Início's sections this person hid; kept here for the same reason (theirs alone, per workspace, every device). */
  homeHidden?: HomeSection[];
  /** The home's widgets in the person's order; kept here for the same reason. An empty list is a choice: none. */
  homeWidgets?: HomeWidget[];
  /**
   * "Mostrar opções avançadas" (docs/adr/doug-0045-simple-mode.md): every card of an agent's page and every settings
   * entry show; absent, simple mode. Kept here for the same reason (theirs alone, per workspace, every device).
   */
  advanced?: boolean;
  /**
   * What this person calls the sidebar's groups (the owner, 24 November 2026: "Clientes", "Projetos"; unset, the app's
   * "Grupos"). Kept here for the same reason (theirs alone, per workspace, every device); an empty name goes back to it.
   */
  groupsName?: string;
}

/** A groups name at most this long: a section's heading, one line in the sidebar. */
export const GROUPS_NAME_MAX = 32;

const oneOf = <T extends string>(list: readonly T[], v: unknown) => (list.includes(v as T) ? (v as T) : undefined);

/** The stored value, keeping only what this build knows. */
export function chatPrefsOf(stored: unknown): ChatPrefs {
  const o = (stored ?? {}) as Record<string, unknown>;
  const picks = {
    channelStyle: oneOf(CHAT_STYLES, o.channelStyle),
    dmStyle: oneOf(CHAT_STYLES, o.dmStyle),
    channelTone: oneOf(CHAT_TONES, o.channelTone),
    dmTone: oneOf(CHAT_TONES, o.dmTone),
    openAt: oneOf(CHAT_OPEN_AT, o.openAt),
    textSize: oneOf(CHAT_TEXT_SIZES, o.textSize),
    fullMessages: typeof o.fullMessages === "boolean" ? o.fullMessages : undefined,
    feedbackAuto: typeof o.feedbackAuto === "boolean" ? o.feedbackAuto : undefined,
    advanced: typeof o.advanced === "boolean" ? o.advanced : undefined,
    groupsName:
      typeof o.groupsName === "string" && o.groupsName.trim()
        ? o.groupsName.trim().slice(0, GROUPS_NAME_MAX)
        : undefined,
    homeHidden: Array.isArray(o.homeHidden)
      ? [...new Set(o.homeHidden.filter((s): s is HomeSection => HOME_SECTIONS.includes(s as HomeSection)))]
      : undefined,
    homeWidgets: Array.isArray(o.homeWidgets)
      ? [...new Set(o.homeWidgets.filter((s): s is HomeWidget => HOME_WIDGETS.includes(s as HomeWidget)))]
      : undefined,
  };
  return Object.fromEntries(Object.entries(picks).filter(([, v]) => v !== undefined));
}

/** Merged in the database, so a choice made on another device in the meantime stays. Null: not a member here. */
export async function saveChatPrefs(db: Executor, orgId: string, userId: string, patch: ChatPrefs) {
  const rows = await db
    .update(organizationMembers)
    .set({ chatPrefs: sql`pg_concat_or_json(${organizationMembers.chatPrefs}, ${JSON.stringify(patch)}::jsonb)` })
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)))
    .returning({ chatPrefs: organizationMembers.chatPrefs });
  return rows[0] ? chatPrefsOf(rows[0].chatPrefs) : null;
}
