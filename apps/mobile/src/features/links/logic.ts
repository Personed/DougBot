import type { AiStatus, AppNotification, NotificationKind, NotificationSource } from "@talos/client";
import { openTarget, ROUTINE_TROUBLE, targetPath } from "@talos/client/lib/notifications";
import { deviceHref, deviceNoticeOf } from "../devices/logic";
import { isSafeId } from "../shared/logic";

/**
 * Where things open in the app (Expo Router paths). Deep links
 * (`agenteschat://chat/<id>`, `approval/<id>`, `mission/<id>`, `routines/<id>`, `activity`, `threads`,
 * `join-requests`), push payloads (ADR 0035 §4) and inbox items all end up here.
 */

export type AppHref =
  | `/chat/${string}`
  | `/chat/${string}?thread=${string}`
  | `/chat/${string}?m=${string}`
  | `/chat/${string}?thread=${string}&m=${string}`
  | `/approval/${string}`
  | `/approval/${string}?mode=refuse`
  | `/approval-details/${string}`
  | `/approval-text/${string}`
  | `/mission/${string}`
  | `/chat/${string}?handoff=${string}`
  | `/chat/${string}?thread=${string}&handoff=${string}`
  | `/agent/${string}`
  | `/agent-usage/${string}`
  | `/agent-model/${string}`
  | `/computer/${string}`
  | `/handoff/${string}`
  | `/issues/${number}`
  | `/issues/${number}?m=${string}`
  | `/file/${string}`
  | `/file/${string}?m=${string}`
  | `/routines/${string}`
  | `/settings/computers/${string}`
  | `/settings/devices/${string}`
  | `/whatsapp/chat?account=${string}&chat=${string}`
  | `/settings/skills/${string}`
  | `/memory/${string}`
  | `/consultation/${string}?channel=${string}`
  | "/routines"
  | "/issues"
  | "/connectors"
  | `/connectors/tools?id=${string}`
  | "/me/members"
  | "/me/approvals"
  | "/settings/right-hand"
  | "/settings/governance"
  | "/settings/computers"
  | "/settings/devices"
  | "/settings/skills"
  | "/activity"
  | "/conversations/threads"
  | "/missions"
  | "/join-requests"
  | "/computer-setup"
  | "/connect-ai?ready=1"
  | "/usage"
  | "/wallet"
  | "/proposals"
  | "/dashboards"
  | "/ai-accounts"
  | `/board/${string}`
  | `/widget/${string}`
  | "/kanban"
  | `/kanban/${string}`
  | `/kanban/card/${string}?board=${string}`;

/**
 * A live file, opened on its own screen (the file screen sends it on to its kind's); with `messageId`, its
 * conversation pushed over it at that message (ADR 0199).
 */
export const fileHref = (fileId: string, messageId?: string | null): AppHref =>
  isSafeId(messageId) ? `/file/${fileId}?m=${messageId}` : `/file/${fileId}`;

/**
 * `messageId`: open at that message (`m=`: paged in, scrolled to and lit for a moment). `sessionId`: the earlier session
 * it belongs to (`session=`, a push's), opened over the conversation.
 */
export const chatHref = (
  channelId: string,
  threadId?: string | null,
  messageId?: string | null,
  sessionId?: string | null,
): AppHref => {
  const params = [
    threadId && threadId !== channelId ? `thread=${threadId}` : null,
    messageId ? `m=${messageId}` : null,
    sessionId && (sessionId === "first" || isSafeId(sessionId)) ? `session=${sessionId}` : null,
  ].filter(Boolean);
  return params.length ? `/chat/${channelId}?${params.join("&")}` : `/chat/${channelId}`;
};

/**
 * Two agents' conversation for a question asked in a conversation, read only. `group`: the questions of a row of
 * several asked agents, so the screen reaches each one's exchange.
 */
export const consultationHref = (consultationId: string, channelId: string, group?: readonly string[]): AppHref =>
  group && group.length > 1
    ? `/consultation/${consultationId}?channel=${channelId}&group=${group.join(",")}`
    : `/consultation/${consultationId}?channel=${channelId}`;

/** A routine's screen, or Rotinas when the id isn't one. */
export const routineHref = (routineId: unknown): AppHref =>
  isSafeId(routineId) ? `/routines/${routineId}` : "/routines";

/** A dashboard (ADR 0135), "home" for My Home, or the Dashboards list when the id isn't one. */
export const boardHref = (dashboardId: unknown): AppHref =>
  isSafeId(dashboardId) ? `/board/${dashboardId}` : "/dashboards";

/** A widget's screen, else its dashboard, else the Dashboards list. */
export const widgetHref = (widgetId: unknown, dashboardId?: unknown): AppHref =>
  isSafeId(widgetId) ? `/widget/${widgetId}` : boardHref(dashboardId);

/**
 * An agent's request for help in its browser opens in its conversation, with its card in control:
 * `/chat/<id>[?thread=<id>]&handoff=<id>`. Without the conversation (a bare deep link), `/handoff/<id>`
 * finds it first.
 */
export function handoffHref(handoffId: string, channelId?: unknown, threadId?: unknown): AppHref {
  if (!isSafeId(channelId)) return `/handoff/${handoffId}`;
  return isSafeId(threadId) && threadId !== channelId
    ? `/chat/${channelId}?thread=${threadId}&handoff=${handoffId}`
    : `/chat/${channelId}?handoff=${handoffId}`;
}

/** What a push carries for the deep link (the server's `PUSH_PLACE_KEYS`, packages/engine/src/push.ts). */
export interface PushPayload {
  /** The earlier session its message belongs to (docs/adr/doug-0068, addendum 2026-11-27). */
  sessionId?: unknown;
  orgId?: unknown;
  kind?: unknown;
  notificationId?: unknown;
  channelId?: unknown;
  threadId?: unknown;
  messageId?: unknown;
  dmId?: unknown;
  approvalId?: unknown;
  missionId?: unknown;
  handoffId?: unknown;
  routineId?: unknown;
  agentId?: unknown;
  machineId?: unknown;
  phoneId?: unknown;
  requestId?: unknown;
  topicId?: unknown;
  issueNumber?: unknown;
  dashboardId?: unknown;
  widgetId?: unknown;
  boardId?: unknown;
  cardId?: unknown;
  artifactId?: unknown;
  /** A WhatsApp number and its conversation (`whatsapp_needs_person`). */
  accountId?: unknown;
  chatId?: unknown;
  /** An `admin_ask`'s reason, a word of the server's list: what is asked opens where it is done. */
  reason?: unknown;
}

/** A push's reason as the inbox row has it: a short word only. */
const pushReason = (v: unknown) => (typeof v === "string" && /^[a-z_]{1,40}$/.test(v) ? v : undefined);

const PUSH_IDS = [
  "channelId",
  "threadId",
  "messageId",
  "dmId",
  "approvalId",
  "missionId",
  "handoffId",
  "routineId",
  "agentId",
  "machineId",
  "topicId",
  "dashboardId",
  "widgetId",
  "boardId",
  "cardId",
  // A message in a live file's conversation (ADR 0199): the file.
  "artifactId",
  // A device's notifications (`device.*`): the phone, and the join or access request.
  "phoneId",
  "requestId",
  // A WhatsApp conversation (`whatsapp_needs_person`).
  "accountId",
  "chatId",
] as const;

/** A push as the notification it names, from the ids it carried (checked), so it opens where its inbox row opens. */
export function pushAsNotification(p: PushPayload): Pick<AppNotification, "kind" | "source" | "actors" | "latest"> {
  const source: NotificationSource = {};
  for (const key of PUSH_IDS) {
    const v = p[key];
    // `phoneId` and `requestId` aren't in the shared type yet: device notifications carry them.
    if (isSafeId(v)) (source as Record<string, string>)[key] = v;
  }
  const issue = Number(p.issueNumber);
  if (Number.isSafeInteger(issue) && issue > 0) source.issueNumber = issue;
  // The earlier session of the conversation its message belongs to (docs/adr/doug-0068, addendum 2026-11-27).
  if (typeof p.sessionId === "string" && (p.sessionId === "first" || isSafeId(p.sessionId)))
    source.sessionId = p.sessionId;
  const reason = pushReason(p.reason);
  return {
    kind: (typeof p.kind === "string" ? p.kind : "") as NotificationKind,
    source,
    actors: [],
    latest: reason ? { reason } : {},
  };
}

/**
 * Where "your workspace's computer is ready" opens (its push, its row in Atividade): Connect an AI, saying the
 * computer is ready, while no agent has an AI yet (what comes next is connecting one); else the computer's wait,
 * which says it's ready. `ai` unknown: the computer's.
 */
export const computerReadyHref = (ai: Pick<AiStatus, "any" | "agents"> | undefined): AppHref =>
  ai !== undefined && !ai.any && ai.agents.length > 0 ? "/connect-ai?ready=1" : "/computer-setup";

/**
 * The screen a push opens: where its row in Atividade opens (`notificationHref`). A high-risk approval opens the
 * request, and someone asking to join opens the requests (neither is ever answered from the push). `ai`: the
 * workspace's AI status, for the computer being ready. Null: the app has no screen for it (`notificationWebPath`).
 */
export function hrefForPush(p: PushPayload, ai?: Pick<AiStatus, "any" | "agents">): AppHref | null {
  if (isSafeId(p.approvalId)) return `/approval/${p.approvalId}`;
  const n = pushAsNotification(p);
  const href = notificationHref(n, ai);
  if (href) return href;
  if (isSafeId(p.missionId)) return `/mission/${p.missionId}`;
  return notificationWebPath(n, "x") ? null : "/activity";
}

/**
 * `agenteschat://chat/<id>?thread=<id>` (or the same path on its own) → the
 * route, checked; anything else → null.
 */
export function hrefFromUrl(url: string): AppHref | null {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?\/?([a-z][a-z-]*)(?:\/([^?#/]+))?\/?(?:\?([^#]*))?/i.exec(url.trim());
  if (!m) return null;
  const [, screen = "", rawId, query = ""] = m;
  const id = rawId ? safeDecode(rawId) : undefined;
  switch (screen.toLowerCase()) {
    case "activity":
      return "/activity";
    case "threads":
      // Threads aren't a place of their own (ADR doug-0018): Conversas' list route lands this on Tarefas.
      return "/conversations/threads";
    case "missions":
      return "/missions";
    case "join-requests":
      return "/join-requests";
    case "proposals":
      return "/proposals";
    case "chat": {
      if (!isSafeId(id)) return null;
      const thread = queryParam(query, "thread");
      const handoff = queryParam(query, "handoff");
      if (isSafeId(handoff)) return handoffHref(handoff, id, thread);
      return chatHref(id, isSafeId(thread) ? thread : null);
    }
    case "approval":
      return isSafeId(id) ? `/approval/${id}` : null;
    case "mission":
      return isSafeId(id) ? `/mission/${id}` : null;
    case "agent":
      return isSafeId(id) ? `/agent/${id}` : null;
    case "handoff":
      return isSafeId(id) ? `/handoff/${id}` : null;
    case "routines":
      return id === undefined ? "/routines" : isSafeId(id) ? `/routines/${id}` : null;
    case "dashboards":
      return "/dashboards";
    case "board":
      return isSafeId(id) ? `/board/${id}` : null;
    case "drive": {
      // A live file, at a message of its conversation when named (ADR 0199).
      if (!isSafeId(id)) return null;
      return fileHref(id, queryParam(query, "m"));
    }
    case "widget":
      return isSafeId(id) ? `/widget/${id}` : null;
    default:
      return null;
  }
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return undefined;
  }
};

/** One query value (React Native's URLSearchParams lacks `get`). */
function queryParam(query: string, name: string): string | undefined {
  for (const pair of query.split("&")) {
    const [k, v = ""] = pair.split("=");
    if (k === name) return safeDecode(v.replace(/\+/g, " "));
  }
  return undefined;
}

/**
 * Where an inbox item opens in the app; null when the app has no screen for it. What a
 * routine found opens the agent's message in its conversation; a routine's trouble (failed, paused,
 * waiting for its computer), or what it found without a message, opens the routine, where its state says
 * what happened and how to fix it (as on the web). The computer being ready: `computerReadyHref` with the
 * workspace's AI status (`ai`).
 */
export function notificationHref(
  n: Pick<AppNotification, "kind" | "source"> & Partial<Pick<AppNotification, "latest">>,
  ai?: Pick<AiStatus, "any" | "agents">,
  {
    inConversation = false,
  }: {
    /**
     * The lab's shape (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26): an approval or an agent's proposal is
     * decided on its card in the conversation, so its notice opens that conversation at the card.
     */
    inConversation?: boolean;
  } = {},
): AppHref | null {
  const s = n.source;
  if (inConversation && (n.kind === "approval" || n.kind === "proposal_waiting")) {
    const channelId = s.channelId ?? s.dmId;
    if (isSafeId(channelId))
      return chatHref(channelId, isSafeId(s.threadId) ? s.threadId : null, isSafeId(s.messageId) ? s.messageId : null);
  }
  if (n.kind === "computer_ready") return computerReadyHref(ai);
  // A change someone sent to whoever decides (ADR 0137) is decided on its card in the row: the DM it came from is theirs.
  if (n.kind === "change_request") return null;
  // What a routine found (doug-0165) opens the routine, like the web.
  if (
    ROUTINE_TROUBLE.has(n.kind) ||
    n.kind === "routine_alert" ||
    (n.kind === "routine_finished" && !s.messageId && !s.threadId)
  )
    return routineHref(s.routineId);
  // Asking for one more browser profile: the agent's page, where its browsers are (or Devices without an agent id).
  if (n.kind === "browser_profile_request") return isSafeId(s.agentId) ? `/agent/${s.agentId}` : "/settings/devices";
  if (n.kind === "agent_unreached" || n.kind === "desktop_taken")
    return isSafeId(s.agentId) ? `/agent/${s.agentId}` : null;
  if (n.kind === "approval") return isSafeId(s.approvalId) ? `/approval/${s.approvalId}` : "/activity";
  // The agent's model left its plan's list: its model, to choose another.
  if (n.kind === "plan_model_dropped") return isSafeId(s.agentId) ? `/agent-model/${s.agentId}` : null;
  // Someone gave an agent the person's plan: their AI accounts, where the agents on each plan are.
  if (n.kind === "plan_lent") return "/ai-accounts";
  // An account of theirs at its limit (ADR doug-0003, addendum 2026-11-27): their AI accounts and the backup order.
  if (n.kind === "ai_limit") return "/ai-accounts";
  // A WhatsApp conversation waits on a person (docs/adr/doug-0002, addendum 2026-12-08): that conversation.
  if (n.kind === "whatsapp_needs_person")
    return isSafeId(s.accountId) && isSafeId(s.chatId)
      ? `/whatsapp/chat?account=${s.accountId}&chat=${s.chatId}`
      : null;
  if (n.kind === "plan_serves") return "/usage";
  // What the right hand found (ADR 0177 §1) opens where it is fixed: the AI accounts, the agent whose budget it is,
  // the computer, the connections. A cause this build doesn't know has no screen here or on the web.
  if (n.kind === "team_watch") {
    const cause = n.latest?.reason;
    if (cause === "sign_in") return "/ai-accounts";
    if (cause === "budget_out" || cause === "budget_low") return isSafeId(s.agentId) ? `/agent/${s.agentId}` : "/usage";
    if (cause === "computer") return isSafeId(s.machineId) ? `/settings/devices/${s.machineId}` : "/settings/devices";
    return cause === "connector" || cause === "mailbox" || cause === "database" ? "/connectors" : null;
  }
  // What an AI app created as the person: the newest agent, else the newest routine.
  if (n.kind === "app_created")
    return isSafeId(s.agentId) ? `/agent/${s.agentId}` : s.routineId ? routineHref(s.routineId) : null;
  // "Pedir a um admin": roles are given in Membros, webhooks set up from Rotinas, apps connected in Conectores
  // (`request_connection`, docs/adr/doug-0039-connect-and-continue.md; never the conversation it was asked in, which
  // may be a DM the admin can't open); adding an agent to a channel opens that conversation below.
  if (n.kind === "admin_ask" && n.latest?.reason === "create_agents") return "/me/members";
  if (n.kind === "admin_ask" && n.latest?.reason === "webhook") return "/routines";
  if (n.kind === "admin_ask" && n.latest?.reason === "connector") return "/connectors";
  if (n.kind === "join_request") return "/join-requests";
  if (n.kind === "proposal_waiting") return "/proposals";
  // Someone who joined: Membros, where they now are (the app has no "say hi" of its own for them).
  if (n.kind === "invitation_accepted") return "/me/members";
  // Who approves for whom (ADR 0139): Perfil › Aprovações, where it is set and declined.
  if (n.kind === "approval_cover") return "/me/approvals";
  // What the right hand does without asking: its own settings.
  if (n.kind === "right_hand_paused") return "/settings/right-hand";
  // An update of a skill from its link: the skill's page, where what waits is applied.
  if (n.kind === "skill_update") return isSafeId(s.skillId) ? `/settings/skills/${s.skillId}` : "/settings/skills";
  if (n.kind === "machine_connected")
    return isSafeId(s.machineId) ? `/settings/devices/${s.machineId}` : "/settings/devices";
  // A device's notice (someone's agent on it, asking for it, waiting for it, a computer asking to join): the device.
  const device = deviceNoticeOf(n);
  if (device) return deviceHref(device);
  // An agent held on agentes.chat Cloud: its page, where the hold shows. The workspace's own hold: the web's.
  if (n.kind === "org_standing") return isSafeId(s.agentId) ? `/agent/${s.agentId}` : null;
  // The month's Composio calls are counted in Uso.
  if (n.kind === "composio_limit") return "/usage";
  // The Doug Wallet runs low or ran out (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-06): its screen.
  if (n.kind === "wallet_credits") return "/wallet";
  // AI governance notices open the governance screen (docs/adr/doug-0152-auditable-ai-governance.md).
  if (n.kind === "ai_governance") return "/settings/governance";
  if (n.kind === "usage_cap") return isSafeId(s.agentId) ? `/agent-usage/${s.agentId}` : "/usage";
  // A person's monthly limit (ADR 0141): Uso, where the people's months and one's own are.
  if (n.kind === "usage_limit") return "/usage";
  // A widget's alert or failure opens the widget; an agent asking to publish a dashboard, the dashboard (ADR 0135).
  if (n.kind === "widget_alert" || n.kind === "widget_failed") return widgetHref(s.widgetId, s.dashboardId);
  if (n.kind === "dashboard_proposal") return boardHref(s.dashboardId);
  if (n.kind === "kanban_assigned" || isSafeId(s.boardId)) {
    if (isSafeId(s.cardId) && isSafeId(s.boardId)) return `/kanban/card/${s.cardId}?board=${s.boardId}`;
    if (isSafeId(s.boardId)) return `/kanban/${s.boardId}`;
    return "/kanban";
  }
  // A computer's disk is almost full (ADR 0115): that computer, where its shared folder's size shows.
  if (n.kind === "computer_disk_full" || n.kind === "computer_no_chrome")
    return isSafeId(s.machineId) ? `/settings/devices/${s.machineId}` : "/settings/devices";
  // An agent's browser handoff (ADR 0040): its conversation, with the request's card in control.
  if (n.kind === "browser_handoff" && isSafeId(s.handoffId)) {
    // Sent to someone who can't open its conversation (it names none): the agent's computer, the request there.
    if (!isSafeId(s.channelId ?? s.dmId) && isSafeId(s.agentId)) return `/computer/${s.agentId}`;
    return handoffHref(s.handoffId, s.channelId ?? s.dmId, s.threadId);
  }
  if ((n.kind === "mission_finished" || n.kind === "mission_stopped") && isSafeId(s.missionId))
    return `/mission/${s.missionId}`;
  // A message in a live file's conversation (ADR 0199): the file, which opens its conversation at that message.
  if (isSafeId(s.artifactId)) return fileHref(s.artifactId, isSafeId(s.messageId) ? s.messageId : null);
  // A reply in a task's conversation (ADR 0145): the task, which opens its conversation at that message.
  if (s.issueNumber != null && Number.isSafeInteger(s.issueNumber))
    return isSafeId(s.messageId) ? `/issues/${s.issueNumber}?m=${s.messageId}` : `/issues/${s.issueNumber}`;
  if (s.issueId) return "/issues";
  const channelId = s.channelId ?? s.dmId;
  if (isSafeId(channelId))
    return chatHref(
      channelId,
      isSafeId(s.threadId) ? s.threadId : null,
      isSafeId(s.messageId) ? s.messageId : null,
      typeof s.sessionId === "string" ? s.sessionId : null,
    );
  if (isSafeId(s.missionId)) return `/mission/${s.missionId}`;
  return null;
}

/**
 * The web page of an item with no screen in the app (an external billing hold off iOS, or an operator's
 * `company_request`), opened in the browser; null when there is none either.
 */
export function notificationWebPath(
  n: Pick<AppNotification, "kind" | "source" | "actors" | "latest">,
  orgId: string,
): string | null {
  const target = openTarget(n as AppNotification);
  return target ? targetPath(orgId, target) : null;
}
