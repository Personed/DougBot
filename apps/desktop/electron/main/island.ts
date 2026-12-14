/**
 * What the notch's island says about the person's workspaces, beside what the agents do on this Mac (`notch.ts`): an
 * agent's new message to them, a question, an approval waiting or a run that failed. It comes two ways: at once from the
 * site open in the window, which hears it live and hands it over (`this_mac` `island`, `fromPage`), and, for the other
 * servers or with the window closed, read with the window's own session the way the phone app asks
 * (`workspaces.withSession`) when a workspace's unread count grows (`workspaces.ts`, `hooks.islandTell`). Only while the
 * notch is on and the window isn't in front (the site shows it there), each notification once.
 * A reply written on the island is the person's own message, posted through the server's message route as the site posts
 * it; an approval is decided on the island only when the server calls it routine (`only: "routine"` on
 * `…/approvals/decide`, which decides nothing else), refused there always. No key is ever here.
 */
import type { ServerWorkspaces } from "../shared/types";
import { goodId } from "./ids";
import { register } from "./ipc";
import { mainFocused } from "./main-ref";
import { exists, setOnLoaded } from "./notch";
import * as servers from "./servers";
import { emitTo } from "./windows";
import { withSession } from "./workspaces";

/** The event the notch window listens to. */
export const MESSAGE_EVENT = "notch-message";
/** The note's notification was read elsewhere (the chat, the phone, the inbox): the notch lets it go, as the lab's island does with a read reply. Carries the notification's id. */
export const READ_EVENT = "notch-message-read";
/** Live active runs reported by open server windows (Cloud or remote servers) so the notch stays current even without a local runner. */
export const WORKING_EVENT = "notch-working";
/** Talkable workspace bots reported by open server windows for the notch's rollover launcher. */
export const AGENTS_EVENT = "notch-agents";
const MAX_WORKING = 3;
export const MAX_ROSTER_AGENTS = 24;
/** A reply's length (the server's own limit is the one people are told). */
export const REPLY_MAX = 4000;
/** What the island shows of the message. */
export const TEXT_MAX = 600;
/** Notifications already shown, kept so each shows once. */
export const TOLD_KEPT = 200;

export interface IslandAgent {
  id: string;
  name: string;
  /** Its look as the server keeps it (`appearance`), for the shared face engine. */
  look?: unknown;
}

/** An approval waiting, as the island decides it. */
export interface IslandApproval {
  id: string;
  /** The server calls it routine (`Approval.routine`): Aprovar and Recusar on the island; otherwise the chat. */
  routine: boolean;
  /** What it does ("Comentar na issue #42"), when read. */
  title?: string;
}

/** A question waiting for the person on the island, with its quick-pick options. */
export interface IslandQuestion {
  id: string;
  suggestions: string[];
}

/** A live agent run reported by an open server window. */
export interface IslandWorkingAgent {
  server: string;
  orgId: string;
  runId: string;
  agent: IslandAgent;
  task: string;
  link: string;
}

/** A talkable bot reported by an open server window for the notch's idle rollover launcher. */
export interface IslandRosterAgent {
  server: string;
  orgId: string;
  agent: IslandAgent;
  link: string;
}

/** One notification for the island. */
export interface IslandMessage {
  server: string;
  orgId: string;
  orgName: string;
  id: string;
  /** `message` (a reply, a DM, a mention: answered on the island), `question`, `approval` or `failed`. */
  mode: "message" | "question" | "approval" | "failed";
  agent: IslandAgent | null;
  text: string;
  /** The conversation's name, when the server gave one. */
  label?: string;
  at: string;
  /** Where a reply goes; absent: none on the island (only "Open chat"). */
  channelId?: string;
  threadId?: string;
  /** The conversation at the message, a path of the site (`/org/…`). */
  link: string;
  unread: number;
  approval?: IslandApproval;
  question?: IslandQuestion;
}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The workspaces of the window's own account whose unread count grew, with the new count. One seen for the first time tells nothing; the server open in the window counts too (the island shows only while the window is behind). */
export function grew(
  before: readonly ServerWorkspaces[],
  after: readonly ServerWorkspaces[],
): Array<[server: string, orgId: string, orgName: string, unread: number]> {
  const out: Array<[string, string, string, number]> = [];
  for (const now of after.filter((s) => s.signedIn && s.offlineSince === undefined)) {
    const old = before.find((s) => s.server === now.server && s.signedIn);
    if (!old) continue;
    for (const org of now.orgs) {
      const was = old.orgs.find((o) => o.id === org.id);
      if (was && org.unread > was.unread) out.push([now.server, org.id, org.name, org.unread]);
    }
  }
  return out;
}

const text = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
};

const idOf = (value: unknown): string | null => {
  const t = text(value);
  return t !== null && goodId(t) ? t : null;
};

const take = (value: string, max: number): string => Array.from(value).slice(0, max).join("");

const MODES: Readonly<Record<string, IslandMessage["mode"]>> = {
  agent_reply: "message",
  dm: "message",
  mention: "message",
  thread_reply: "message",
  agent_question: "question",
  approval: "approval",
  run_failed: "failed",
};

/** The conversation at the message, as the site's notifications open it (`openTarget` with `inConversation`). */
export function linkOf(org: string, source: Json, agent: string | null): string | null {
  const message = idOf(source.messageId);
  const at = message ? `?m=${message}` : "";
  const thread = idOf(source.threadId);
  if (thread) return `/org/${org}/threads/${thread}${at}`;
  if (idOf(source.dmId) && agent) return `/org/${org}/dm/agent/${agent}${at}`;
  const channel = idOf(source.channelId);
  if (channel) return `/org/${org}/c/${channel}${at}`;
  return agent ? `/org/${org}/dm/agent/${agent}` : null;
}

const unset = (value: unknown): boolean => value === undefined || value === null;

/** The newest unread notification from an agent that the island can show, out of `GET …/notifications`. */
export function pick(
  body: unknown,
  server: string,
  orgId: string,
  orgName: string,
  unread: number,
): IslandMessage | null {
  const items = isRecord(body) && Array.isArray(body.items) ? body.items : null;
  if (!items) return null;
  let best: { at: string; message: IslandMessage } | null = null;
  for (const raw of items) {
    if (!isRecord(raw) || !unset(raw.readAt) || !unset(raw.doneAt)) continue;
    const mode = MODES[text(raw.kind) ?? ""];
    const id = idOf(raw.id);
    if (!mode || !id) continue;
    const actors = Array.isArray(raw.actors) ? raw.actors : [];
    const actor = actors.find((a) => isRecord(a) && text(a.type) === "agent");
    // A person's message isn't the island's: the site and the phone tell those.
    const agent = isRecord(actor) ? idOf(actor.id) : null;
    if (!agent) continue;
    const source = isRecord(raw.source) ? raw.source : {};
    const latest = isRecord(raw.latest) ? raw.latest : {};
    const words = text(latest.text) ?? text(latest.title) ?? "";
    const at = text(raw.updatedAt) ?? text(raw.createdAt) ?? "";
    const link = linkOf(orgId, source, agent);
    if (!link) continue;
    const channelId = mode === "message" ? idOf(source.channelId) : null;
    const approvalId = mode === "approval" ? idOf(source.approvalId) : null;
    const questionId = mode === "question" ? idOf(source.questionId) : null;
    const rawSuggestions = mode === "question" && Array.isArray(latest.suggestions) ? latest.suggestions : [];
    const suggestions: string[] = [];
    const seenSuggestions = new Set<string>();
    for (const entry of rawSuggestions) {
      const choice = text(entry);
      if (!choice) continue;
      const clean = take(choice, 160);
      if (seenSuggestions.has(clean)) continue;
      seenSuggestions.add(clean);
      suggestions.push(clean);
      if (suggestions.length >= 8) break;
    }
    const label = text(source.label);
    const thread = channelId ? idOf(source.threadId) : null;
    const message: IslandMessage = {
      server,
      orgId,
      orgName,
      id,
      mode,
      agent: { id: agent, name: "" },
      text: take(words, TEXT_MAX),
      ...(label ? { label: take(label, 80) } : {}),
      at,
      ...(channelId ? { channelId } : {}),
      ...(thread ? { threadId: thread } : {}),
      link,
      unread,
      ...(approvalId ? { approval: { id: approvalId, routine: false } } : {}),
      ...(questionId ? { question: { id: questionId, suggestions } } : {}),
    };
    // ISO times sort as text.
    if (best === null || at > best.at) best = { at, message };
  }
  return best?.message ?? null;
}

/** The agent's name and look, out of `GET …/agents`. */
export function agentIn(body: unknown, agentId: string): IslandAgent | null {
  const agents = isRecord(body) && Array.isArray(body.agents) ? body.agents : null;
  const found = agents?.find((a) => isRecord(a) && text(a.id) === agentId);
  if (!isRecord(found)) return null;
  const name = text(found.name);
  if (!name) return null;
  return {
    id: agentId,
    name: take(name, 80),
    ...(isRecord(found.appearance) ? { look: found.appearance } : {}),
  };
}

/** An approval as `GET …/approvals/{id}` returns it: routine only while still waiting and the server says so. */
export function approvalOf(body: unknown, approvalId: string): IslandApproval {
  const record = isRecord(body) ? body : {};
  const waiting = text(record.status) === "pending";
  const title = text(record.title);
  return {
    id: approvalId,
    routine: waiting && record.routine === true,
    ...(title ? { title: take(title, 160) } : {}),
  };
}

/** What the site open in the window heard live (`this_mac` `island`, checked by `main-window.ts` `checked`): one notification of the page's own server, with the agent's name and look as the page knows them. */
export function fromPage(server: string, orgName: string, unread: number, request: Json): IslandMessage | null {
  const orgId = idOf(request.orgId);
  if (!orgId || request.notification === undefined) return null;
  const message = pick({ items: [request.notification] }, server, orgId, orgName, unread);
  if (!message) return null;
  const sent = request.agent;
  if (message.agent && isRecord(sent)) {
    const name = text(sent.name);
    if (name) message.agent.name = take(name, 80);
    if (isRecord(sent.appearance)) message.agent.look = sent.appearance;
    else delete message.agent.look;
  }
  return message;
}

// ───────────────────────────── telling the island ─────────────────────────────

const TOLD: string[] = [];

/** Whether `id` is new to the island, marking it seen. */
export function firstTime(id: string): boolean {
  if (TOLD.includes(id)) return false;
  TOLD.push(id);
  if (TOLD.length > TOLD_KEPT) TOLD.shift();
  return true;
}

/** Whether the island would show anything now: on, and the window behind. */
export const listening = (): boolean => exists() && !mainFocused();

async function getJson(server: string, path: string): Promise<unknown | null> {
  try {
    const answer = await withSession(server, "GET", path, null);
    return answer.status === 200 ? (JSON.parse(answer.body) as unknown) : null;
  } catch {
    return null;
  }
}

/** The agent's name and look, and an approval's own facts (routine, what it does), read from its server. */
async function enrich(message: IslandMessage): Promise<void> {
  if (message.agent && message.agent.name === "") {
    const found = agentIn(
      await getJson(message.server, `/api/app/organizations/${message.orgId}/agents`),
      message.agent.id,
    );
    if (found) message.agent = found;
  }
  if (message.approval) {
    const read = await getJson(
      message.server,
      `/api/app/organizations/${message.orgId}/approvals/${message.approval.id}`,
    );
    if (read !== null) message.approval = approvalOf(read, message.approval.id);
  }
}

/** The note the notch holds now (server, workspace, notification), until it is read. */
let shown: { server: string; orgId: string; id: string } | null = null;

/** Whether the notch holds a note that may get read elsewhere. */
export const holdsNote = (): boolean => shown !== null;

/** Whether notification `id` is still unread in `GET …/notifications`. Gone from the list counts as read (it is old, or the server resolved it). */
export function stillUnread(body: unknown, id: string): boolean {
  const items = isRecord(body) && Array.isArray(body.items) ? body.items : null;
  if (!items) return true;
  const item = items.find((i) => isRecord(i) && text(i.id) === id);
  return isRecord(item) && unset(item.readAt) && unset(item.doneAt);
}

function show(message: IslandMessage): void {
  if (listening() && firstTime(message.id)) {
    shown = { server: message.server, orgId: message.orgId, id: message.id };
    emitTo("notch", MESSAGE_EVENT, message);
  }
}

/** The held note read since: the notch is told to let it go. */
async function checkRead(): Promise<void> {
  const held = shown;
  if (!held) return;
  const body = await getJson(held.server, `/api/app/organizations/${held.orgId}/notifications`);
  if (body === null || stillUnread(body, held.id)) return;
  if (shown?.id === held.id) shown = null;
  emitTo("notch", READ_EVENT, held.id);
}

/** After a refresh: the newest of what grew, told to the island. */
export async function tell(before: readonly ServerWorkspaces[], after: readonly ServerWorkspaces[]): Promise<void> {
  await checkRead();
  if (!listening()) return;
  let newest: IslandMessage | null = null;
  for (const [server, orgId, orgName, unread] of grew(before, after)) {
    const body = await getJson(server, `/api/app/organizations/${orgId}/notifications`);
    if (body === null) continue;
    const found = pick(body, server, orgId, orgName, unread);
    if (found && (newest === null || found.at > newest.at)) newest = found;
  }
  if (!newest) return;
  await enrich(newest);
  show(newest);
}

/** Drops a notification immediately when read or resolved in an open server window. */
export function markRead(id: string): void {
  if (shown?.id === id) shown = null;
  if (exists()) emitTo("notch", READ_EVENT, id);
}

const workingByServer = new Map<string, IslandWorkingAgent[]>();
let lastWorkingSig = "";
const agentsByServer = new Map<string, IslandRosterAgent[]>();
let lastAgentsSig = "";

function readAgentEntry(entry: Json): { agentId: string; name: string; link: string; appearance?: Json } | null {
  const agentId = idOf(entry.agentId);
  const name = text(entry.name);
  const link = text(entry.link);
  if (!agentId || !name || !link) return null;
  return {
    agentId,
    name,
    link,
    ...(isRecord(entry.appearance) ? { appearance: entry.appearance } : {}),
  };
}

export function workingFromPage(server: string, request: Json): IslandWorkingAgent[] {
  const orgId = idOf(request.orgId);
  const list = Array.isArray(request.agents) ? request.agents : null;
  if (!orgId || !list) return [];
  const out: IslandWorkingAgent[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const runId = idOf(entry.runId);
    const parsed = readAgentEntry(entry);
    if (!runId || !parsed || seen.has(parsed.agentId)) continue;
    seen.add(parsed.agentId);
    const task = text(entry.task);
    out.push({
      server,
      orgId,
      runId,
      agent: {
        id: parsed.agentId,
        name: take(parsed.name, 80),
        ...(parsed.appearance ? { look: parsed.appearance } : {}),
      },
      task: task ? take(task, 160) : "",
      link: take(parsed.link, 400),
    });
    if (out.length >= MAX_WORKING) break;
  }
  return out;
}

export function agentsFromPage(server: string, request: Json): IslandRosterAgent[] {
  const orgId = idOf(request.orgId);
  const list = Array.isArray(request.agents) ? request.agents : null;
  if (!orgId || !list) return [];
  const out: IslandRosterAgent[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const parsed = readAgentEntry(entry);
    if (!parsed || seen.has(parsed.agentId)) continue;
    seen.add(parsed.agentId);
    out.push({
      server,
      orgId,
      agent: {
        id: parsed.agentId,
        name: take(parsed.name, 80),
        ...(parsed.appearance ? { look: parsed.appearance } : {}),
      },
      link: take(parsed.link, 400),
    });
    if (out.length >= MAX_ROSTER_AGENTS) break;
  }
  return out;
}

export function currentWorking(): IslandWorkingAgent[] {
  const merged: IslandWorkingAgent[] = [];
  const seen = new Set<string>();
  for (const items of workingByServer.values()) {
    for (const item of items) {
      const key = `${item.server}:${item.orgId}:${item.agent.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
      if (merged.length >= MAX_WORKING) return merged;
    }
  }
  return merged;
}

export function currentAgents(): IslandRosterAgent[] {
  const merged: IslandRosterAgent[] = [];
  const seen = new Set<string>();
  for (const items of agentsByServer.values()) {
    for (const item of items) {
      const key = `${item.server}:${item.orgId}:${item.agent.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
      if (merged.length >= MAX_ROSTER_AGENTS) return merged;
    }
  }
  return merged;
}

export function pushWorking(force = false): void {
  if (!exists()) return;
  const merged = currentWorking();
  const sig = JSON.stringify(merged);
  if (!force && sig === lastWorkingSig) return;
  lastWorkingSig = sig;
  emitTo("notch", WORKING_EVENT, merged);
}

export function pushAgents(force = false): void {
  if (!exists()) return;
  const merged = currentAgents();
  const sig = JSON.stringify(merged);
  if (!force && sig === lastAgentsSig) return;
  lastAgentsSig = sig;
  emitTo("notch", AGENTS_EVENT, merged);
}

export function setWorkingFromPage(server: string, items: IslandWorkingAgent[]): void {
  if (items.length === 0) workingByServer.delete(server);
  else workingByServer.set(server, items);
  pushWorking();
}

export function clearWorking(server: string): void {
  if (!workingByServer.delete(server)) return;
  pushWorking();
}

export function setAgentsFromPage(server: string, items: IslandRosterAgent[]): void {
  if (items.length === 0) agentsByServer.delete(server);
  else agentsByServer.set(server, items);
  pushAgents();
}

export function clearAgents(server: string): void {
  if (!agentsByServer.delete(server)) return;
  pushAgents();
}

/** `fromPage`'s message, shown at once (an approval's facts and a missing name read first). Off the caller's way. */
export function tellFromPage(message: IslandMessage): void {
  if (!listening()) return;
  void enrich(message)
    .catch(() => {})
    .then(() => show(message));
}

// ───────────────────────────── what the island does ─────────────────────────────

/** The JSON body of a decision from the island: an approval only as routine, a refusal as is. Throws the word. */
export function decideBody(approvalId: string, approve: boolean): string {
  if (!goodId(approvalId)) throw "bad_approval";
  const body: Json = { ids: [approvalId], decision: approve ? "approve" : "refuse" };
  if (approve) body.only = "routine";
  return JSON.stringify(body);
}

/** The JSON body of a reply: the person's message in that conversation. Throws the word. */
export function replyBody(replyText: string, threadId: string | null): string {
  const trimmed = replyText.trim();
  if (trimmed === "" || Array.from(trimmed).length > REPLY_MAX) throw "bad_reply";
  const body: Json = { body: trimmed };
  if (threadId !== null) {
    if (!goodId(threadId)) throw "bad_thread";
    body.threadId = threadId;
  }
  return JSON.stringify(body);
}

/** A conversation's path of the site (`/org/…`, the island's `link`), on a server of the app's list. */
export function openUrl(list: readonly string[], server: string, link: string): URL | null {
  if (!list.includes(server) || !link.startsWith("/org/") || link.includes("//") || link.length > 400) return null;
  try {
    const url = new URL(`${server}${link}`);
    return url.origin === server.replace(/\/+$/, "") ? url : null;
  } catch {
    return null;
  }
}

/** Aprovar or Recusar on the island: `decided`, or `skipped` (not routine after all, already decided, not theirs: the chat then). */
export async function decide(
  server: string,
  orgId: string,
  approvalId: string,
  approve: boolean,
): Promise<"decided" | "skipped"> {
  if (!goodId(orgId)) throw "bad_conversation";
  const body = decideBody(approvalId, approve);
  const answer = await withSession(server, "POST", `/api/app/organizations/${orgId}/approvals/decide`, body);
  if (answer.status !== 200) throw `status ${answer.status}`;
  let skipped = true;
  try {
    const parsed: unknown = JSON.parse(answer.body);
    if (isRecord(parsed) && Array.isArray(parsed.skipped)) skipped = parsed.skipped.some((x) => x === approvalId);
  } catch {
    skipped = true;
  }
  return skipped ? "skipped" : "decided";
}

/** The island's reply: posted with the window's session for that server, as the site posts a message. */
export async function reply(
  server: string,
  orgId: string,
  channelId: string,
  threadId: string | null,
  words: string,
): Promise<void> {
  if (!goodId(orgId) || !goodId(channelId)) throw "bad_conversation";
  const body = replyBody(words, threadId);
  const answer = await withSession(
    server,
    "POST",
    `/api/app/organizations/${orgId}/channels/${channelId}/messages`,
    body,
  );
  if (answer.status < 200 || answer.status >= 300) throw `status ${answer.status}`;
}

/** The JSON body of a question answer from the island: either a quick choice or typed text. */
export function answerBody(words: string, choice: boolean): string {
  const trimmed = words.trim();
  if (trimmed === "" || Array.from(trimmed).length > REPLY_MAX) throw "bad_answer";
  return choice ? JSON.stringify({ choice: take(trimmed, 200) }) : JSON.stringify({ text: trimmed });
}

/** Answers an agent's pending question directly from the notch using the server window's session. */
export async function answer(
  server: string,
  orgId: string,
  questionId: string,
  words: string,
  choice: boolean,
): Promise<void> {
  if (!goodId(orgId) || !goodId(questionId)) throw "bad_question";
  const body = answerBody(words, choice);
  const res = await withSession(server, "POST", `/api/app/organizations/${orgId}/questions/${questionId}/answer`, body);
  if (res.status < 200 || res.status >= 300) throw `status ${res.status}`;
}

/** Stops an active agent run directly from the notch using the server window's session. */
export async function stopRun(server: string, orgId: string, runId: string): Promise<void> {
  if (!goodId(orgId) || !goodId(runId)) throw "bad_run";
  const res = await withSession(server, "POST", `/api/app/organizations/${orgId}/runs/${runId}/cancel`, "{}");
  if (res.status < 200 || res.status >= 300) throw `status ${res.status}`;
}

/** Registers the island's commands, which answer the notch alone. `open` takes the main window to a conversation; `openApp` brings TALOS forward when the idle notch is clicked. */
export function registerCommands(
  open: (url: URL) => Promise<void>,
  openApp: () => Promise<void> = async () => {},
): void {
  const only = ["notch"] as const;
  const str = (value: unknown): string => (typeof value === "string" ? value : "");
  setOnLoaded(() => {
    pushWorking(true);
    pushAgents(true);
  });
  register(
    "notch_decide",
    (args) => decide(str(args.server), str(args.orgId), str(args.approvalId), args.approve === true),
    only,
  );
  register(
    "notch_reply",
    (args) =>
      reply(
        str(args.server),
        str(args.orgId),
        str(args.channelId),
        typeof args.threadId === "string" ? args.threadId : null,
        str(args.text),
      ),
    only,
  );
  register(
    "notch_answer",
    (args) => answer(str(args.server), str(args.orgId), str(args.questionId), str(args.text), args.choice === true),
    only,
  );
  register("notch_stop_run", (args) => stopRun(str(args.server), str(args.orgId), str(args.runId)), only);
  register(
    "notch_open",
    async (args) => {
      const url = openUrl(servers.get().servers, str(args.server), str(args.link));
      if (!url) throw "not a conversation of this app";
      await open(url);
    },
    only,
  );
  register("notch_open_app", () => openApp(), only);
}

/** For tests. */
export function resetIsland(): void {
  TOLD.length = 0;
  shown = null;
  workingByServer.clear();
  lastWorkingSig = "";
  agentsByServer.clear();
  lastAgentsSig = "";
}
