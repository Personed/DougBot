import type { ArtifactRef } from "../../../packages/client/src/api/types";
import { kitSvg, stillFaceSpec } from "../../../packages/ui/src/brand/bot-still";
import { DOUG_LOGO_SVG } from "../../../packages/ui/src/brand/doug-logo.gen";
import { DOUG_OUTLINE_PATH } from "../../../packages/ui/src/brand/doug-outline";
import { markOf, PROVIDER_MARKS } from "../../../packages/ui/src/brand/marks";
import { botDoAgente } from "../../../packages/ui/src/brand/talos-time";
import { callOf, createAgents } from "./agents";
import { installAnnotator } from "./annotate-script";
import {
  type Agent,
  type AgentBrain,
  type Api,
  ApiError,
  agentsOf,
  brainOf,
  createApi,
  dmWith,
  keysOf,
  type Message,
  type ModelChoice,
  modelsOf,
  myOrgs,
  type Org,
  type PanelSession,
  panelSessionsOf,
  setBrain,
  threadOf,
} from "./api";
import { icon } from "./icons";
import { LANG_KEY, languageOf, loadLanguage, reloadOnLanguageChange } from "./lang";
import { type Live, type LiveEvent, openLive } from "./live";
import { agentReply, chatView, outgoing, setReply } from "./panel-chat";
import { attachmentTray, fileCards } from "./panel-files";
import {
  cleanAnnotations,
  cleanRead,
  cleanViewport,
  originPattern,
  PAGE_MAX,
  type PageAnnotation,
  tabInfo,
} from "./protocol";
import { readPage } from "./read-page";
import { el, followTheme, SERVER_KEY, savedServer, setupForm, THEME_KEY, t } from "./setup";
import { taskTitle } from "./task-title";
import { clock, type Recorder, startRecording, VOICE_MAX_MS } from "./voice";
import { X_ORIGINS, X_REPLY_KEY, type XReplySent } from "./x-replies";

/*
 * The side panel (docs/adr/doug-0079-person-browser.md, addendum 2026-12-07): one per tab, bound to it, and its own
 * small screen for working in the browser, not the app in a frame. One conversation with one agent (the person's DM
 * with it), the reply as it is written, what the agent is doing on the page, Parar, and the spots marked on the page
 * (docs/adr/doug-0087-browser-annotation-mode.md). Every message says it came from this browser (`fromBrowser`), so
 * the agent does the web work here, on this tab, in front of the person.
 */

const root = document.getElementById("root") as HTMLElement;
document.documentElement.lang = chrome.i18n.getUILanguage();
await loadLanguage();
reloadOnLanguageChange();
followTheme();

/** The tab this panel belongs to (`panel.html?tab=<id>`, background.ts). */
const tabParam = Number(new URLSearchParams(location.search).get("tab"));
let tabId: number | undefined = Number.isInteger(tabParam) && tabParam > 0 ? tabParam : undefined;
/** This opening of the panel, for the server's link to it. */
const linkId = crypto.randomUUID();
/**
 * What this tab's session colour is kept under: the tab, so a panel reloaded (a sign-in, Chrome closing it) keeps its
 * colour and its group's; freed when the tab closes (background.ts). A panel with no tab of its own: this opening.
 */
const colorKey = () => (tabId !== undefined ? `tab-${tabId}` : linkId);
const PREFS_KEY = "panelPrefs";
/**
 * Who drives the tab (docs/adr/doug-0079-person-browser.md, addendum 2026-12-09): "Doug Automático" (the navigator
 * with Jev, the default) or `agent`, a model picked in the AI menu that drives with its own steps.
 */
const DRIVER_KEY = "tabDriver";
let driver: "doug" | "agent" = "doug";
void chrome.storage.local
  .get(DRIVER_KEY)
  .then((v) => {
    driver = v[DRIVER_KEY] === "agent" ? "agent" : "doug";
  })
  .catch(() => undefined);
async function setDriver(next: "doug" | "agent") {
  driver = next;
  await chrome.storage.local.set({ [DRIVER_KEY]: next }).catch(() => undefined);
  void sendLink();
}

let api: Api | null = null;
let orgId: string | null = null;
let agent: Agent | null = null;
/** The workspace's agents, as the picker lists them. */
let agentList: Agent[] = [];
let channelId: string | null = null;
let live: Live | null = null;
let beat: ReturnType<typeof setInterval> | undefined;
let startSeq = 0;

const agents = createAgents({
  bar: () => root.querySelector<HTMLElement>(".bar--agent"),
  tabId: () => tabId,
  changed: () => void sendLink(),
  session: () => ({ key: colorKey(), title: sessionName() }),
});

// ── Start: server, permission, sign-in ───────────────────────────────────────────────────────────────────────────────

function show(...nodes: Node[]) {
  root.replaceChildren(...nodes);
}

async function start() {
  const seq = ++startSeq;
  openCard?.cancel();
  retryOpened = undefined;
  stopSession();
  if (tabId === undefined) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id;
  }
  const server = await savedServer();
  if (seq !== startSeq) return;
  if (!server || !(await chrome.permissions.contains({ origins: [originPattern(server)] }))) {
    if (seq === startSeq) show(setupForm(server, () => void start()));
    return;
  }
  if (!root.querySelector(".head")) show(connecting(server));
  const session = await signedIn(server);
  if (seq !== startSeq) return;
  if (session === "offline") return showOffline(server);
  if (!session) return showSignIn(server);
  await openConversation(createApi(server), seq);
}

async function signedIn(origin: string): Promise<boolean | "offline"> {
  try {
    const res = await fetch(`${origin}/api/auth/get-session`, {
      credentials: "include",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return false;
    const body = (await res.json().catch(() => null)) as { user?: unknown } | null;
    return Boolean(body?.user);
  } catch {
    return "offline";
  }
}

const host = (url: string) => new URL(url).host;

/** While the panel reaches the server and opens the conversation: the Doug breathing, and where it is going. */
function connecting(server: string): HTMLElement {
  return el(
    "div",
    { className: "connecting", role: "status" },
    el(
      "span",
      { className: "connecting__face" },
      el("img", { src: "icons/icon-128.png", alt: "", width: 72, height: 72, decoding: "async" }),
    ),
    el(
      "p",
      { className: "connecting__text" },
      t("panelConnecting", host(server)),
      el("span", { className: "connecting__dots", ariaHidden: "true" }, el("i"), el("i"), el("i")),
    ),
  );
}

function changeServer(server: string | null) {
  return el(
    "button",
    { type: "button", className: "link", onclick: () => show(setupForm(server, () => void start())) },
    t("changeServer"),
  );
}

/** A failed call says what failed: a server that refuses this copy of the extension is not a connection problem. */
function showFailed(origin: string, error: unknown) {
  if (error instanceof ApiError && error.status === 401) return showSignIn(origin);
  if (error instanceof ApiError && error.code === "bad_origin")
    return showOffline(origin, t("panelRefused", [host(origin), chrome.runtime.id]));
  return showOffline(origin);
}

function showOffline(origin: string, why = t("offline", host(origin))) {
  const lead = el("p", { className: "lead" }, why);
  lead.setAttribute("role", "alert");
  show(
    el(
      "div",
      { className: "view" },
      lead,
      el("button", { type: "button", className: "primary", onclick: () => void start() }, t("retry")),
      changeServer(origin),
    ),
  );
}

/** Signing in happens in a tab of its own (Google and Apple refuse a frame); the panel goes on once it is done. */
function showSignIn(origin: string) {
  watchSignIn(origin);
  show(
    el(
      "div",
      { className: "view" },
      el("h1", {}, t("signInTitle")),
      el("p", { className: "lead" }, t("signInLead")),
      el(
        "button",
        { type: "button", className: "primary", onclick: () => void chrome.tabs.create({ url: `${origin}/login` }) },
        t("signInOpen"),
      ),
      el("button", { type: "button", className: "secondary", onclick: () => void start() }, t("signInDone")),
      changeServer(origin),
    ),
  );
}

/** The panel stays open beside the sign-in tab: it looks for the session itself, so nobody has to say they're in. */
function watchSignIn(origin: string) {
  const seq = startSeq;
  const timer = setInterval(async () => {
    if (seq !== startSeq) return clearInterval(timer);
    if (document.hidden) return;
    if ((await signedIn(origin)) !== true || seq !== startSeq) return;
    clearInterval(timer);
    void start();
  }, 2500);
}

function showNote(text: string) {
  show(el("div", { className: "view" }, el("p", { className: "lead" }, text), changeServer(api?.origin ?? null)));
}

// ── The conversation ─────────────────────────────────────────────────────────────────────────────────────────────────

interface Prefs {
  orgId?: string;
  agentId?: Record<string, string>;
}

async function prefs(): Promise<Prefs> {
  const v = (await chrome.storage.local.get(PREFS_KEY))[PREFS_KEY];
  return v && typeof v === "object" ? (v as Prefs) : {};
}

async function savePrefs(next: Prefs) {
  await chrome.storage.local.set({ [PREFS_KEY]: next });
}

/** The agent a panel talks to first: the one picked last in this workspace, else the Doug, else the first. */
function firstAgent(list: Agent[], picked: string | undefined): Agent | undefined {
  return (
    list.find((a) => a.id === picked) ??
    list.find((a) => a.builtin === "right_hand" || a.handle === "doug") ??
    list.find((a) => Boolean(a.builtin)) ??
    list[0]
  );
}

const ui = {
  chat: null as ReturnType<typeof chatView> | null,
  get list() {
    return this.chat?.list ?? null;
  },
  files: null as ReturnType<typeof attachmentTray> | null,
  status: null as HTMLElement | null,
  input: null as HTMLTextAreaElement | null,
  mirror: null as HTMLElement | null,
  send: null as HTMLButtonElement | null,
  marks: null as HTMLElement | null,
  conn: null as HTMLElement | null,
  headFace: null as HTMLElement | null,
  whoName: null as HTMLElement | null,
  markButton: null as HTMLButtonElement | null,
  qaButton: null as HTMLButtonElement | null,
  mic: null as HTMLButtonElement | null,
  rec: null as HTMLElement | null,
  box: null as HTMLElement | null,
  xBar: null as HTMLElement | null,
  modelPick: null as HTMLButtonElement | null,
};

/** The agents' own colors (`AGENT_COLORS` in packages/tokens), as the panel paints a face. */
const FACE_COLORS: Record<string, string> = {
  sky: "#4ea3e0",
  indigo: "#5b5fe0",
  violet: "#8a5cf0",
  rose: "#e5486a",
  amber: "#e8a21a",
  green: "#2fb45a",
  teal: "#16a394",
  graphite: "#5f6670",
};

const isDoug = (a: Agent) => a.builtin === "right_hand" || a.handle === "doug";

/** Where an agent's photo is, on its server (`photo` may be a path there). */
function photoOf(a: Agent): string | null {
  const photo = a.photo?.trim();
  if (!photo || !api) return null;
  if (/^https?:\/\//.test(photo)) return photo;
  return photo.startsWith("/") ? `${api.origin}${photo}` : null;
}

/**
 * An agent with no photo is its TALOS, drawn as the app draws it (`BotFace`): the avatar kit's still face, its form
 * from its trade or the look picked for it. Kept per agent and theme.
 */
const botPictures = new Map<string, string>();
function botPicture(a: Agent): string {
  const light = document.documentElement.dataset.theme === "light";
  const key = `${a.id}|${light ? 1 : 0}|${JSON.stringify(a.appearance ?? {})}`;
  let url = botPictures.get(key);
  if (!url) {
    const bot = botDoAgente({
      name: a.name,
      handle: a.handle,
      role: a.role ?? null,
      builtin: typeof a.builtin === "string" ? a.builtin : null,
      look: (a.appearance ?? null) as Parameters<typeof botDoAgente>[0]["look"],
    });
    const svg = kitSvg(stillFaceSpec(bot), { estado: "ok", size: 112, claro: light, id: `b${botPictures.size}` });
    url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    botPictures.set(key, url);
  }
  return url;
}

/** An agent's face: its photo, the Doug's own mark, else its TALOS. */
function face(a: Agent, size: "s" | "m" | "l"): HTMLElement {
  const initial = (a.name.trim()[0] ?? "?").toUpperCase();
  const node = el("span", { className: `face face--${size}`, ariaHidden: "true" });
  const look = a.appearance?.color;
  const color = look ? (FACE_COLORS[look] ?? (/^#[0-9a-f]{6}$/i.test(look) ? look : undefined)) : undefined;
  if (color && !isDoug(a)) node.style.setProperty("--face", color);
  else node.classList.add("face--brand");
  const photo = photoOf(a) ?? (isDoug(a) ? chrome.runtime.getURL("icons/icon-128.png") : null);
  if (!photo) {
    let drawn = "";
    try {
      drawn = botPicture(a);
    } catch {}
    if (!drawn) {
      node.textContent = initial;
      return node;
    }
    node.classList.add("face--bot");
    node.append(el("img", { className: "face__img", src: drawn, alt: "", decoding: "async" }));
    return node;
  }
  const img = el("img", { className: "face__img", src: photo, alt: "", decoding: "async" });
  img.addEventListener("error", () => {
    img.remove();
    node.textContent = initial;
  });
  node.classList.add("face--photo");
  node.append(img);
  return node;
}

/** What a first look offers: the usual browser work in one click. */
function emptyState(a: Agent, lead = t("panelHelloLead")): HTMLElement {
  const ask = (text: string) => () => {
    if (!ui.input || ui.files?.busy) return;
    ui.input.value = text;
    void sendMessage();
  };
  const suggestion = (glyph: Parameters<typeof icon>[0], label: string, onclick: () => void) =>
    el(
      "button",
      { type: "button", className: "suggest", onclick },
      el("span", { className: "suggest__glyph" }, icon(glyph, 16)),
      el("span", { className: "suggest__label" }, label),
    );
  return el(
    "div",
    { className: "empty" },
    el("span", { className: "empty__face" }, face(a, "l")),
    el("p", { className: "empty__title" }, t("panelHelp")),
    el("p", { className: "empty__lead" }, lead),
    el(
      "div",
      { className: "suggests" },
      suggestion("summary", t("panelTrySummary"), ask(t("panelTrySummaryAsk"))),
      suggestion("fill", t("panelTryFill"), ask(t("panelTryFillAsk"))),
      suggestion("table", t("panelTryTable"), ask(t("panelTryTableAsk"))),
      suggestion("mark", t("panelTryMark"), () => void toggleMarking()),
    ),
  );
}

/** What the conversation shows: messages by id, the live reply of the run at work, and that run. */
const state = {
  messages: new Map<string, Message>(),
  pending: new Map<string, HTMLElement>(),
  draft: null as { runId: string; node: HTMLElement; body: HTMLElement } | null,
  runId: null as string | null,
  working: false,
  trail: null as Trail | null,
  /** What the person last asked before the agent began: the name of the work its steps card shows. */
  task: "",
  /**
   * This panel's session (docs/adr/doug-0079-person-browser.md, addendum 2026-12-11): the thread under its first
   * message, a conversation of its own with the agent. Null until the person writes; the panel shows only it.
   */
  root: null as string | null,
  /** This session's colour, the same as its tab's group on the tab strip. */
  color: null as string | null,
  /** This session's name: its first request, kept while the session lasts (its tab's group says it). */
  title: "",
};

async function openConversation(next: Api, seq: number) {
  api = next;
  let orgs: Org[];
  try {
    orgs = await myOrgs(next);
  } catch (error) {
    return showFailed(next.origin, error);
  }
  if (seq !== startSeq) return;
  if (orgs.length === 0) return showNote(t("panelNoOrg"));
  const p = await prefs();
  // A tab opened for a session opens in that session's workspace, whichever one another panel chose since.
  const opening = await takeOpening(orgs);
  const org = orgs.find((o) => o.id === opening?.orgId) ?? orgs.find((o) => o.id === p.orgId) ?? orgs[0];
  if (!org) return;
  orgId = org.id;
  const list = await agentsOf(next, org.id).catch(() => [] as Agent[]);
  if (seq !== startSeq) return;
  // What this tab holds: a session opened for it (an agent's offer, "Nova sessão em outra aba", an earlier session),
  // else the session it had before the panel reloaded.
  const kept = opening ? null : await keptSession(org.id);
  const wanted = opening?.agentId ?? kept?.agentId;
  const chosen = (wanted ? list.find((a) => a.id === wanted) : undefined) ?? firstAgent(list, p.agentId?.[org.id]);
  if (!chosen) return showNote(t("panelNoAgents"));
  agent = chosen;
  agentList = list;
  setRoot((opening?.root ?? kept?.root) || null);
  drawShell(orgs, org, list);
  const linked = startLink();
  await openChat(seq);
  if (seq !== startSeq) return;
  await drawSessionColor();
  await tellWorkerSession();
  await openingTaken();
  if (seq !== startSeq) return;
  if (opening?.task && ui.input && agent.id === opening.agentId) {
    // The agent's first call must find this panel: the link on the server and the socket that hears the call.
    await Promise.all([linked, live?.ready]);
    if (seq !== startSeq) return;
    ui.input.value = opening.task;
    fitInput();
    if (opening.qa) setQa(true);
    await sendMessage(opening.token);
  }
}

// ── This tab's session (doug-0079, addendum 2026-12-11) ──────────────────────────────────────────────────────────────

/** What a new tab's panel is opened for, left by the panel that opened it (`openSessionTabs`). */
interface Opening {
  orgId: string;
  agentId: string;
  /** An earlier session to show here. */
  root?: string;
  /** What to ask first, as the person's message (an agent's offer they let open). */
  task?: string;
  /** The offer's one-use token, sent with that first message. */
  token?: string;
  /** That first message goes in QA mode (a draft sent with QA on). */
  qa?: boolean;
}

const openingKey = (tab: number) => `panelOpen:${tab}`;
const keptKey = (tab: number) => `panelSession:${tab}`;

async function takeOpening(orgs: Org[]): Promise<Opening | null> {
  if (tabId === undefined) return null;
  const key = openingKey(tabId);
  const got = await chrome.storage.session.get(key).catch((): Record<string, unknown> => ({}));
  const o = got[key] as Opening | undefined;
  if (!o) return null;
  return orgs.some((org) => org.id === o.orgId) && typeof o.agentId === "string" ? o : null;
}

/** The opening is taken: the panel that opened this tab may open the next (this one holds its colour now). */
async function openingTaken() {
  if (tabId !== undefined) await chrome.storage.session.remove(openingKey(tabId)).catch(() => undefined);
}

/** The session this tab showed before its panel reloaded (a server change, a sign-in, Chrome closing the panel). */
async function keptSession(org: string): Promise<{ agentId: string; root: string | null } | null> {
  if (tabId === undefined) return null;
  const key = keptKey(tabId);
  const got = await chrome.storage.session.get(key).catch((): Record<string, unknown> => ({}));
  const k = got[key] as { orgId?: string; agentId?: string; root?: string | null } | undefined;
  return k && k.orgId === org && typeof k.agentId === "string" ? { agentId: k.agentId, root: k.root ?? null } : null;
}

/** Keeps this tab's session (for a reload) and tells the service worker, which knows every tab's session. */
async function tellWorkerSession() {
  if (tabId === undefined || !orgId || !agent) return;
  await chrome.storage.session
    .set({ [keptKey(tabId)]: { orgId, agentId: agent.id, root: state.root } })
    .catch(() => undefined);
  await chrome.runtime
    .sendMessage({
      __dougbotWorkerRpc: 1,
      op: "session-set",
      tabId,
      key: colorKey(),
      root: state.root,
      agentId: agent.id,
      title: sessionName(),
    })
    .catch(() => undefined);
}

function drawShell(orgs: Org[], org: Org, list: Agent[]) {
  ui.headFace = agent ? face(agent, "s") : el("span", { className: "face face--s" });
  const who = el(
    "button",
    { type: "button", className: "who-pick", title: t("panelAgent") },
    el("span", { className: "head__face" }, ui.headFace),
    el(
      "span",
      { className: "head__who" },
      el(
        "span",
        { className: "who-pick__line" },
        el("span", { className: "who-pick__name" }, agent?.name ?? ""),
        icon("down", 16),
      ),
      el(
        "span",
        { className: "head__ws", title: org.name },
        el("span", { className: "head__session", hidden: true } as Partial<HTMLSpanElement>),
        org.name,
      ),
    ),
  );
  who.setAttribute("aria-haspopup", "menu");
  who.setAttribute("aria-expanded", "false");
  who.onclick = () => showMenu(who, agentMenu(orgs, org, list), "left");
  ui.whoName = who.querySelector(".who-pick__name");
  ui.modelPick = el("button", { type: "button", className: "model-pick", hidden: true });
  const head = el("header", { className: "head" }, who);
  void drawModelPick();
  const more = el("button", { type: "button", className: "head__btn", title: t("panelMore") }, icon("more", 18));
  more.setAttribute("aria-label", t("panelMore"));
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-expanded", "false");
  more.onclick = () => showMenu(more, moreMenu(), "right");
  head.append(el("span", { className: "head__acts" }, ui.modelPick, ...sessionButtons(), more));

  ui.chat = chatView();
  ui.status = el("div", { className: "status", hidden: true } as Partial<HTMLDivElement>);
  ui.status.setAttribute("role", "status");
  ui.conn = el("div", { className: "conn", hidden: true } as Partial<HTMLDivElement>, t("panelReconnecting"));
  ui.marks = el("div", { className: "marks", hidden: true } as Partial<HTMLDivElement>);
  ui.input = el("textarea", { className: "input", rows: 1, placeholder: t("panelAsk"), ariaLabel: t("panelAsk") });
  ui.files = attachmentTray(ui.input, () => {
    drawSendButton();
    scrollDown();
  });
  const mention = el("div", { className: "menu menu--mention", hidden: true } as Partial<HTMLDivElement>);
  mention.setAttribute("role", "listbox");
  const mentions = mentionPicker(ui.input, mention);
  ui.input.addEventListener("keydown", (e) => {
    if (mentions.key(e)) return;
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void sendMessage();
    }
  });
  ui.input.addEventListener("input", () => {
    fitInput();
    mentions.update();
    // While the agent works, typing turns Parar into Enviar: the message joins the work under way (doug-0091).
    drawSendButton();
  });
  ui.input.addEventListener("click", () => mentions.update());
  ui.input.addEventListener("blur", () => setTimeout(() => mentions.close(), 120));
  ui.send = el("button", { type: "button", className: "send", onclick: () => onSendButton() }, "");
  ui.markButton = el(
    "button",
    { type: "button", className: "tool", title: t("panelMarkHint"), onclick: () => void toggleMarking() },
    icon("mark", 16),
    el("span", {}, t("panelMark")),
  );
  // QA mode (docs/adr/doug-0079-person-browser.md, addendum 2026-12-09): the next message is what to test.
  ui.qaButton = el(
    "button",
    { type: "button", className: "tool", title: t("panelQaHint"), onclick: () => setQa(!qaOn) },
    icon("qa", 16),
    el("span", {}, t("panelTest")),
  );
  ui.markButton.setAttribute("aria-pressed", String(marking.on));
  ui.qaButton.setAttribute("aria-pressed", String(qaOn));
  ui.mic = el(
    "button",
    { type: "button", className: "mic", title: t("voiceRecord"), hidden: true, onclick: () => void startTake() },
    icon("mic", 18),
  );
  ui.mic.setAttribute("aria-label", t("voiceRecord"));
  ui.rec = el("div", { className: "rec", hidden: true } as Partial<HTMLDivElement>);
  ui.xBar = el("div", { className: "bar", hidden: true } as Partial<HTMLDivElement>);
  const agentBar = el("div", { className: "bar bar--agent", hidden: true } as Partial<HTMLDivElement>);
  agentBar.setAttribute("role", "status");
  // A mirror behind the field paints each @ of a teammate as a highlighter does, as the app's composer shows a mention.
  ui.mirror = el("div", { className: "input-mirror", ariaHidden: "true" });
  ui.input.addEventListener("scroll", () => {
    if (ui.mirror && ui.input) ui.mirror.scrollTop = ui.input.scrollTop;
  });
  ui.box = el(
    "div",
    { className: "box" },
    ui.files.tray,
    el("div", { className: "input-wrap" }, ui.mirror, ui.input),
    el(
      "div",
      { className: "row" },
      ui.files.button,
      ui.markButton,
      ui.qaButton,
      ui.rec,
      el("span", { className: "row__gap" }),
      ui.mic,
      ui.send,
    ),
  );
  // As a chat app's: the conversation, then what the agent does and asks right over the composer.
  const composer = el("div", { className: "composer" }, ui.xBar, agentBar, ui.marks, mention, ui.box);
  show(head, ui.conn, ui.chat.view, composer);
  root.ondragover = (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    if (!draft && !take.rec && !ui.files?.busy) composer.classList.add("composer--drop");
  };
  root.ondragleave = (event) => {
    if (!root.contains(event.relatedTarget as Node | null)) composer.classList.remove("composer--drop");
  };
  root.ondrop = (event) => {
    composer.classList.remove("composer--drop");
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    ui.files?.add(event.dataTransfer.files);
  };
  void drawXOffer();
  void drawMic();
  drawSendButton();
  ui.input.focus();
}

// ── Voice messages (ADR 0100): recorded here, sent as the app sends one, its words written by the server ──────────────

const take = { rec: null as Recorder | null, beat: undefined as ReturnType<typeof setInterval> | undefined };

/** The microphone shows only where voice messages are on for this person (`GET …/voice/allowed`). */
async function drawMic() {
  if (!ui.mic || !api || !orgId) return;
  const out = await api.get<{ allowed: boolean }>(`/organizations/${orgId}/voice/allowed`).catch(() => null);
  ui.mic.hidden = !out?.allowed;
}

async function startTake() {
  if (take.rec || !ui.rec) return;
  const r = await startRecording();
  if (r === "denied") {
    // Chrome shows no microphone prompt in a side panel: asked once on a page of the extension's own.
    void chrome.tabs.create({ url: chrome.runtime.getURL("mic.html") });
    return;
  }
  if (r === "none") {
    if (ui.mic) ui.mic.title = t("voiceNoMic");
    return;
  }
  take.rec = r;
  const bars = Array.from({ length: 40 }, () => el("i", {}));
  const time = el("span", { className: "rec__time" }, "0:00");
  const cancel = el("button", { type: "button", className: "rec__cancel", title: t("voiceCancel") }, icon("close", 14));
  cancel.setAttribute("aria-label", t("voiceCancel"));
  cancel.onclick = () => endTake(false);
  ui.rec.replaceChildren(
    cancel,
    el("span", { className: "rec__dot", ariaHidden: "true" }),
    el("span", { className: "rec__wave", ariaHidden: "true" }, ...bars),
    time,
  );
  const levels: number[] = new Array(bars.length).fill(0);
  take.beat = setInterval(() => {
    if (!take.rec) return;
    levels.shift();
    levels.push(take.rec.level());
    bars.forEach((b, i) => {
      b.style.height = `${Math.max(3, Math.round((levels[i] ?? 0) * 22))}px`;
    });
    time.textContent = clock(take.rec.elapsedMs());
    if (take.rec.elapsedMs() >= VOICE_MAX_MS) endTake(true);
  }, 100);
  drawTake(true);
}

function drawTake(on: boolean) {
  ui.box?.classList.toggle("box--rec", on);
  if (ui.rec) ui.rec.hidden = !on;
  if (ui.markButton) ui.markButton.hidden = on;
  if (ui.qaButton) ui.qaButton.hidden = on;
  if (ui.input) ui.input.hidden = on;
  if (ui.mic && on) ui.mic.hidden = true;
  if (!on) void drawMic();
  drawSendButton();
}

/** Ends the take: sent, or let go. */
function endTake(send: boolean) {
  const r = take.rec;
  take.rec = null;
  clearInterval(take.beat);
  drawTake(false);
  if (!r) return;
  if (!send) return r.cancel();
  void r.stop().then((done) => sendTake(done.blob, done.durationMs, done.peaks));
}

async function sendTake(blob: Blob, durationMs: number, peaks: number[]) {
  if (!api || !orgId || !channelId || durationMs < 600 || blob.size === 0) return;
  agents.personAsked();
  const clientId = crypto.randomUUID();
  const node = outgoing(clock(durationMs), null, true);
  node.classList.add("msg--pending");
  ui.list?.querySelector(".empty")?.remove();
  ui.list?.append(node);
  state.pending.set(clientId, node);
  scrollDown(true);
  setWorking(true, null);
  const form = new FormData();
  form.append("file", blob, blob.type.includes("ogg") ? "voz.ogg" : "voz.webm");
  form.append("durationMs", String(durationMs));
  form.append("peaks", JSON.stringify(peaks));
  form.append("clientId", clientId);
  form.append("tabLink", linkId);
  const root = await claimSessionStart();
  if (root === undefined) return;
  if (root) form.append("threadId", root);
  else form.append("panelSession", "true");
  form.append("language", chrome.i18n.getUILanguage().toLowerCase().startsWith("pt") ? "pt" : "en");
  const ok = await fetch(`${api.origin}/api/app/organizations/${orgId}/channels/${channelId}/voice`, {
    method: "POST",
    credentials: "include",
    body: form,
  })
    .then((res) => res.ok)
    .catch(() => false);
  if (!ok) voiceFailed(clientId, t("voiceFailed"));
}

function voiceFailed(clientId: string, why: string) {
  const node = state.pending.get(clientId);
  if (!node) return;
  if (!state.root) setRoot(null);
  state.pending.delete(clientId);
  node.classList.remove("msg--pending");
  node.classList.add("msg--failed");
  node.title = why;
  node.append(el("span", { className: "msg__why" }, why));
  setWorking(false, null);
}

/**
 * The agent's AI beside its name, as the app's picker (`GET …/models`, `PATCH …/agents/{id}`): Automático or a model
 * the workspace can use, kept on a key of the model's provider. Only for an agent on an API model that this person
 * may change; a computer's brain is changed in the app.
 */
/** The agent's AI under its name: its model and effort in words, the app's picker on a click. */
async function drawModelPick() {
  const button = ui.modelPick;
  const a = agent;
  if (!button || !api || !orgId || !a) return;
  const brain = await brainOf(api, orgId, a.id).catch(() => null);
  if (agent !== a) return;
  if (!brain) {
    button.hidden = true;
    return;
  }
  const models = await modelsOf(api, orgId).catch(() => [] as ModelChoice[]);
  if (agent !== a) return;
  const words =
    driver === "doug" ? { model: t("panelDougAuto"), effort: null, maker: null } : aiWords(brain, a, models);
  button.replaceChildren(
    driver === "doug" ? dougMark() : logo(words.maker),
    el("span", { className: "model-pick__model" }, driver === "doug" ? t("panelModelAuto") : shortModel(words.model)),
    ...(words.effort ? [el("span", { className: "model-pick__effort" }, words.effort)] : []),
  );
  if (!button.querySelector(".logo")) button.prepend(icon("auto", 18));
  const label = words.effort ? `${words.model} · ${words.effort}` : words.model;
  // "Doug Automático" is the person's own choice; a model is the agent's, changed by who the server says
  // (`canEdit` of `GET …/brain`), the Doug's AI for an admin too.
  const mayChange = brain.canEdit === true;
  button.append(icon("down", 12));
  button.disabled = false;
  button.title = `${t("panelModel")}: ${label}`;
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.onclick = () => showMenu(button, aiMenu(a, brain, models, mayChange), "right");
  button.hidden = false;
}

const BRAIN_NAMES: Record<string, string> = {
  claude_code: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  cursor: "Cursor",
  grok: "Grok",
  antigravity: "Gemini",
};
const EFFORTS = ["low", "medium", "high", "max"] as const;

/**
 * A model's name beside its maker's mark, the mark saying whose it is: "GPT-6.2 Astra" reads "Astra 6.2", "Claude
 * Opus 5.5" reads "Opus 5.5". A name that is only its maker and a version ("GPT-5"), and other makers' names, stay
 * whole.
 */
export function shortModel(label: string): string {
  // Only where the maker's word is a prefix and the rest still names the model: GPT's and Claude's lines.
  const rest = label.replace(/^(gpt|claude)[-\s]+/i, "").trim();
  if (!rest || rest === label) return label;
  const m = /^(\d[\w.]*)\s+(.+)$/.exec(rest);
  return m ? `${m[2]} ${m[1]}` : /^\d/.test(rest) ? label : rest;
}

/**
 * The AI in words: its model ("Opus 5.5") and, quieter, its effort ("Médio") or "Auto". On Automático the model is the
 * one it starts from: a computer brain's default, else the newest model of the maker its API models come from.
 */
function aiWords(
  brain: AgentBrain,
  a: Agent,
  models: ModelChoice[],
): { model: string; effort: string | null; maker: string | null } {
  if (brain.brain === "model") {
    const id = a.model || "auto";
    if (id !== "auto") {
      const m = models.find((x) => x.id === id);
      return { model: m?.label ?? id, effort: null, maker: m?.provider ?? null };
    }
    const maker = a.brain?.maker ?? models[0]?.provider ?? null;
    const lead = models.find((m) => m.provider === maker);
    return { model: lead?.label ?? t("panelModelAutoShort"), effort: lead ? t("panelModelAutoShort") : null, maker };
  }
  const option = brain.options?.find((o) => o.kind === brain.brain);
  const fixed = brain.model && brain.model !== "auto" ? brain.model : null;
  const value = fixed ?? brain.effectiveModel ?? option?.defaultModel ?? null;
  const label = value ? (option?.models.find((m) => m.value === value)?.label ?? value) : t("panelModelAutoShort");
  const effort = !fixed
    ? value
      ? t("panelModelAutoShort")
      : null
    : brain.effort && brain.effort !== "auto"
      ? t(`effort_${brain.effort}`)
      : null;
  return { model: label, effort, maker: brain.brain };
}

/** The maker's official mark (packages/ui `PROVIDER_MARKS`), drawn as provided; nothing when there is none. */
function logo(id: string | null | undefined): Node {
  const key = markOf(id);
  const mark = key ? PROVIDER_MARKS[key] : null;
  if (!mark || !("path" in mark)) return document.createTextNode("");
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "logo");
  svg.setAttribute("aria-hidden", "true");
  const dark = document.documentElement.dataset.theme !== "light";
  const main = document.createElementNS(ns, "path");
  main.setAttribute("d", mark.path);
  main.setAttribute("fill", mark.color ?? "currentColor");
  svg.append(main);
  for (const part of mark.parts ?? []) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", part.path);
    p.setAttribute("fill", dark && part.dark ? part.dark : part.color);
    svg.append(p);
  }
  return svg;
}

/** The Doug's own mark, for "Doug Automático". */
function dougMark(): SVGSVGElement {
  const namespace = "http://www.w3.org/2000/svg";
  const mark = document.createElementNS(namespace, "svg");
  mark.setAttribute("class", "logo logo--doug");
  mark.setAttribute("viewBox", "12 12 96 96");
  mark.setAttribute("aria-hidden", "true");
  const outline = document.createElementNS(namespace, "path");
  outline.setAttribute("d", DOUG_OUTLINE_PATH);
  outline.setAttribute("fill", "none");
  outline.setAttribute("stroke", "currentColor");
  outline.setAttribute("stroke-width", "8");
  const star = document.createElementNS(namespace, "path");
  star.setAttribute("d", "M60 49Q63 66 80 69Q63 72 60 89Q57 72 40 69Q57 66 60 49Z");
  star.setAttribute("fill", "currentColor");
  mark.append(outline, star);
  return mark;
}

const MAKER_NAMES: Record<string, string> = {
  anthropic: "Claude",
  openai: "OpenAI",
  gemini: "Gemini",
  google: "Gemini",
  deepseek: "DeepSeek",
  moonshot: "Kimi",
  kimi: "Kimi",
  zai: "Z.ai",
  minimax: "MiniMax",
  openrouter: "OpenRouter",
  xai: "xAI",
  mistral: "Mistral",
  commandcode: "Command Code",
};
const makerName = (id: string) => MAKER_NAMES[id.toLowerCase()] ?? id.charAt(0).toUpperCase() + id.slice(1);

/**
 * The AI menu: "Doug Automático" first (the navigator with Jev drives the tab), then a search, then the models by
 * maker: each AI the agent may think with (its computer's brains, then the workspace's API models), any of which
 * drives with the agent's own steps. Models only for who may change the agent's AI.
 */
function aiMenu(a: Agent, brain: AgentBrain, models: ModelChoice[], mayChange: boolean): HTMLElement {
  const save = async (body: () => Promise<void>) => {
    closeMenu();
    try {
      await body();
      await setDriver("agent");
    } catch {
      showStatus(t("panelModelFailed"));
    }
    void drawModelPick();
  };
  const onApi = brain.brain === "model";
  const agentDrives = driver === "agent";
  const currentModel = brain.model && brain.model !== "auto" ? brain.model : "auto";
  const pickComputer = (kind: string, value: string) =>
    save(async () => {
      if (!api || !orgId) return;
      const fromAuto = currentModel === "auto" || kind !== brain.brain;
      const effort = value === "auto" ? "auto" : fromAuto ? (kind === "claude_code" ? "high" : "medium") : undefined;
      await setBrain(api, orgId, a.id, { brain: kind, model: value, ...(effort ? { effort } : {}) });
    });
  const pickApi = (id: string) =>
    save(async () => {
      if (!api || !orgId) return;
      if (!onApi) await setBrain(api, orgId, a.id, { brain: "model" });
      const chosen = models.find((m) => m.id === id);
      const keys = chosen ? await keysOf(api, orgId).catch(() => null) : null;
      const key = chosen && keys ? keys.find((k) => k.provider === chosen.provider) : undefined;
      await api.send("PATCH", `/organizations/${orgId}/agents/${a.id}`, {
        model: id,
        ...(key ? { credentialId: key.id } : {}),
      });
      a.model = id;
    });

  const doug = menuRow({
    face: el("span", { className: "menu__mark" }, dougMark()),
    label: t("panelDougAuto"),
    sub: t("panelDougAutoSub"),
    on: !agentDrives,
    onclick: () => {
      closeMenu();
      void setDriver("doug").then(() => drawModelPick());
    },
  });
  const rows: Node[] = [doug];
  if (!mayChange) return menu(rows, "menu--ai");

  // The models by maker, each group under its mark; what the agent thinks with now first.
  const groups: { head: HTMLElement; rows: HTMLElement[] }[] = [];
  const computers = (brain.options ?? []).filter((o) => o.kind !== "model" && (o.available || o.kind === brain.brain));
  computers.sort((x, y) => Number(y.kind === brain.brain) - Number(x.kind === brain.brain));
  const computerGroups = computers.map((o) => {
    const here = agentDrives && o.kind === brain.brain;
    const name = BRAIN_NAMES[o.kind] ?? o.kind;
    return {
      head: menuHead(name, o.kind),
      rows: [
        menuRow({
          label: t("panelModelAuto"),
          sub: t("panelModelAutoSub", name),
          on: here && currentModel === "auto",
          find: `${name} ${t("panelModelAuto")}`.toLowerCase(),
          onclick: () => pickComputer(o.kind, "auto"),
        }),
        ...o.models.map((m) =>
          menuRow({
            label: m.label,
            on: here && m.value === currentModel,
            find: `${name} ${m.label}`.toLowerCase(),
            onclick: () => pickComputer(o.kind, m.value),
          }),
        ),
      ],
    };
  });
  const apiModel = a.model || "auto";
  const apiGroups = [...new Set(models.map((m) => m.provider))].map((provider) => ({
    head: menuHead(makerName(provider), provider),
    rows: models
      .filter((x) => x.provider === provider)
      .map((m) =>
        menuRow({
          label: m.label,
          on: agentDrives && onApi && m.id === apiModel,
          find: `${makerName(provider)} ${m.label}`.toLowerCase(),
          onclick: () => pickApi(m.id),
        }),
      ),
  }));
  groups.push(...(onApi ? [...apiGroups, ...computerGroups] : [...computerGroups, ...apiGroups]));
  if (!groups.length) return menu(rows, "menu--ai");

  if (agentDrives && !onApi && currentModel !== "auto") {
    const seg = el("div", { className: "menu__seg", role: "group" });
    for (const e of EFFORTS) {
      const b = el(
        "button",
        {
          type: "button",
          className: "menu__segbtn",
          onclick: () =>
            save(async () =>
              api && orgId ? setBrain(api, orgId, a.id, { brain: brain.brain, effort: e }) : undefined,
            ),
        },
        t(`effort_${e}`),
      );
      b.setAttribute("aria-pressed", String(brain.effort === e));
      seg.append(b);
    }
    rows.push(menuHead(t("panelEffort")), seg);
  }

  const search = el("input", { className: "menu__search", type: "search", placeholder: t("panelFindModel") });
  search.setAttribute("aria-label", t("panelFindModel"));
  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    doug.hidden = Boolean(q) && !`${t("panelDougAuto")} doug`.toLowerCase().includes(q);
    for (const g of groups) {
      for (const r of g.rows) r.hidden = Boolean(q) && !(r.dataset.find ?? "").includes(q);
      g.head.hidden = g.rows.every((r) => r.hidden);
    }
  });
  rows.push(search);
  for (const g of groups) rows.push(g.head, ...g.rows);
  return menu(rows, "menu--ai");
}

/** The "···" menu: the conversation in the app, the extension's settings, its language and the light mode. */
function moreMenu(): HTMLElement {
  const openApp = menuRow({
    label: t("panelOpenApp"),
    onclick: () => {
      closeMenu();
      if (api && orgId)
        void chrome.tabs.create({ url: `${api.origin}/org/${orgId}${channelId ? `/c/${channelId}` : ""}` });
    },
  });
  openApp.prepend(icon("open", 16));
  const settings = menuRow({
    label: t("panelExtensionSettings"),
    onclick: () => {
      closeMenu();
      void chrome.runtime.openOptionsPage();
    },
  });
  settings.prepend(icon("settings", 16));
  const language = menuRow({ label: t("panelLanguage"), onclick: () => void showLanguages(node) });
  language.prepend(icon("globe", 16));
  language.append(icon("right", 16));
  language.setAttribute("aria-haspopup", "menu");
  const light = document.documentElement.dataset.theme === "light";
  const toggle = el("span", { className: "switch" }, el("span", { className: "switch__knob" }));
  const theme = menuRow({
    label: t("panelLightMode"),
    onclick: () => {
      const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
      void chrome.storage.local.set({ [THEME_KEY]: next });
      toggle.dataset.on = String(next === "light");
      theme.setAttribute("aria-checked", String(next === "light"));
    },
  });
  theme.setAttribute("role", "menuitemcheckbox");
  theme.setAttribute("aria-checked", String(light));
  toggle.dataset.on = String(light);
  theme.prepend(icon("sun", 16));
  theme.append(toggle);
  const node = menu([openApp, settings, language, theme], "menu--more");
  return node;
}

/** Idioma: the browser's, or one of the extension's; the pages draw again in it. */
async function showLanguages(node: HTMLElement) {
  const stored = await chrome.storage.local.get(LANG_KEY).catch((): Record<string, unknown> => ({}));
  const current = languageOf(stored[LANG_KEY]);
  const pick = (value: string) => () => {
    closeMenu();
    if (value === "auto") void chrome.storage.local.remove(LANG_KEY);
    else void chrome.storage.local.set({ [LANG_KEY]: value });
  };
  const back = menuRow({ label: t("panelLanguage"), onclick: () => node.replaceChildren(...moreMenu().childNodes) });
  back.prepend(icon("back", 16));
  node.replaceChildren(
    back,
    menuRow({ label: t("panelLanguageAuto"), on: current === "auto", onclick: pick("auto") }),
    menuRow({ label: "Português (Brasil)", on: current === "pt_BR", onclick: pick("pt_BR") }),
    menuRow({ label: "English", on: current === "en", onclick: pick("en") }),
  );
}

/** The agent menu: the workspace on top, the agents with their faces, the other workspaces at the end. */
function agentMenu(orgs: Org[], org: Org, list: Agent[]): HTMLElement {
  const rows: HTMLElement[] = list.map((a) =>
    menuRow({
      face: face(a, "s"),
      label: a.name,
      sub: [`@${a.handle}`, a.role?.trim()].filter(Boolean).join(" · "),
      on: a.id === agent?.id,
      onclick: () => void pickAgent(a),
      find: `${a.name} @${a.handle} ${a.role ?? ""}`.toLowerCase(),
    }),
  );
  const top = el(
    "div",
    { className: "menu__ws" },
    orgTile(org),
    el(
      "span",
      { className: "menu__text" },
      el("span", { className: "menu__sub" }, t("panelWorkspace")),
      el("span", { className: "menu__label" }, org.name),
    ),
  );
  const parts: Node[] = [top];
  if (list.length > 7) {
    const search = el("input", { className: "menu__search", type: "search", placeholder: t("panelFindAgent") });
    search.addEventListener("input", () => {
      const q = search.value.trim().toLowerCase();
      for (const r of rows) r.hidden = Boolean(q) && !(r.dataset.find ?? "").includes(q);
    });
    parts.push(search);
  }
  parts.push(...rows);
  const others = orgs.filter((o) => o.id !== org.id);
  if (others.length) {
    parts.push(menuHead(t("panelOtherWorkspaces")));
    for (const o of others)
      parts.push(
        menuRow({
          face: orgTile(o),
          label: o.name,
          onclick: async () => {
            closeMenu();
            await savePrefs({ ...(await prefs()), orgId: o.id });
            void start();
          },
        }),
      );
  }
  return menu(parts, "menu--agents");
}

async function pickAgent(found: Agent, keepRoot = false) {
  closeMenu();
  if (!orgId || found.id === agent?.id) return;
  openCard?.cancel();
  retryOpened = undefined;
  // Another agent is another conversation, and each tab holds one session: with one here, its draft (sent in a tab of
  // its own); else this tab starts it (unless one of its is opened here).
  if (!keepRoot && holdsSession()) return openDraft(found);
  if (!keepRoot) setRoot(null);
  state.title = "";
  agent = found;
  const nextFace = face(found, "s");
  ui.headFace?.replaceWith(nextFace);
  ui.headFace = nextFace;
  if (ui.whoName) ui.whoName.textContent = found.name;
  void drawModelPick();
  void openChat(startSeq);
  const p = await prefs();
  await savePrefs({ ...p, agentId: { ...(p.agentId ?? {}), [orgId]: found.id } });
  void tellWorkerSession();
}

/** A workspace's tile: its initial on the quiet plate, as the app's workspace switcher draws one without a logo. */
function orgTile(o: Org): HTMLElement {
  return el(
    "span",
    { className: "face face--s face--org", ariaHidden: "true" },
    (o.name.trim()[0] ?? "?").toUpperCase(),
  );
}

// ── Menus over the head: one at a time, glass, closed by a click away or Escape (ui-polish rules 12 and 39) ─────────

let shown: { node: HTMLElement; anchor: HTMLElement } | null = null;

function colorDot(hex: string): HTMLElement {
  const dot = el("span", { className: "menu__color" });
  dot.style.background = hex;
  return dot;
}

function menu(parts: Node[], extra = ""): HTMLElement {
  return el("div", { className: `menu ${extra}`.trim(), role: "menu" }, ...parts);
}

function menuHead(text: string, mark?: string): HTMLElement {
  return el("p", { className: "menu__head" }, ...(mark ? [logo(mark)] : []), el("span", {}, text));
}

function menuRow(o: {
  label: string;
  sub?: string;
  face?: HTMLElement;
  mark?: string;
  on?: boolean;
  find?: string;
  /** Its agent is at work: a ring after its name. */
  working?: boolean;
  /** It waits on the person (an approval, a sign-in): a dot after its name. */
  waiting?: boolean;
  /** The colour of the tab group holding it, as a dot before its name. */
  color?: string | null;
  /** One line each, cut at the end, the whole name on hover (a list of work, as the task manager's rows). */
  line?: boolean;
  onclick: () => void;
}): HTMLElement {
  const row = el(
    "button",
    {
      type: "button",
      className: `menu__row${o.sub ? " menu__row--two" : ""}`,
      role: "menuitemradio",
      onclick: o.onclick,
    },
    ...(o.face ? [o.face] : []),
    ...(o.mark ? [el("span", { className: "menu__mark" }, logo(o.mark))] : []),
    el(
      "span",
      { className: "menu__text" },
      el(
        "span",
        { className: "menu__label" },
        ...(o.color ? [colorDot(o.color)] : []),
        o.line ? el("span", { className: "menu__line" }, o.label) : o.label,
      ),
      ...(o.sub ? [el("span", { className: "menu__sub" }, o.sub)] : []),
    ),
    // Whether its agent works or waits on the person, at the row's end where a long name can't push it out.
    ...(o.working ? [el("span", { className: "ring ring--s menu__working", title: t("sessionWorking") })] : []),
    ...(o.waiting ? [el("span", { className: "menu__waiting", title: t("sessionWaiting") })] : []),
    ...(o.on ? [icon("check", 16)] : []),
  );
  if (o.line) {
    row.classList.add("menu__row--line");
    row.title = o.label;
  }
  row.setAttribute("aria-checked", String(Boolean(o.on)));
  if (o.find) row.dataset.find = o.find;
  return row;
}

function closeMenu() {
  if (!shown) return;
  shown.node.remove();
  shown.anchor.setAttribute("aria-expanded", "false");
  shown = null;
  document.removeEventListener("mousedown", awayFromMenu);
  document.removeEventListener("keydown", escapeMenu);
}

function awayFromMenu(e: MouseEvent) {
  if (shown && !shown.node.contains(e.target as Node) && !shown.anchor.contains(e.target as Node)) closeMenu();
}

function escapeMenu(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  shown?.anchor.focus();
  closeMenu();
}

function showMenu(anchor: HTMLElement, node: HTMLElement, side: "left" | "right") {
  const same = shown?.anchor === anchor;
  closeMenu();
  if (same) return;
  const head = anchor.closest(".head");
  if (!head) return;
  node.classList.add(`menu--${side}`);
  head.append(node);
  anchor.setAttribute("aria-expanded", "true");
  shown = { node, anchor };
  node.querySelector<HTMLElement>("input, button:enabled")?.focus({ preventScroll: true });
  document.addEventListener("mousedown", awayFromMenu);
  document.addEventListener("keydown", escapeMenu);
}

/**
 * "@" in the composer lists the workspace's agents the person may talk to, as the app's composer does: typing
 * narrows it, arrows and Enter or Tab pick, Escape closes. The pick writes "@handle ", which the server reads as a
 * mention when the message is posted.
 */
function mentionPicker(input: HTMLTextAreaElement, box: HTMLElement) {
  let found: Agent[] = [];
  let active = 0;
  let start = -1;
  const close = () => {
    box.hidden = true;
    box.replaceChildren();
    found = [];
    start = -1;
  };
  const pick = (a: Agent) => {
    const caret = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, start);
    const after = input.value.slice(caret).replace(/^\S*/, "");
    const word = `@${a.handle} `;
    input.value = `${before}${word}${after.replace(/^ /, "")}`;
    const at = before.length + word.length;
    input.setSelectionRange(at, at);
    close();
    input.focus();
    fitInput();
    drawSendButton();
  };
  const draw = () => {
    box.replaceChildren(
      ...found.map((a, i) => {
        // One line each (a face, the name, its @), so more of the team shows in the short list.
        const row = menuRow({ face: face(a, "s"), label: a.name, onclick: () => pick(a) });
        row.querySelector(".menu__text")?.append(el("span", { className: "menu__handle" }, `@${a.handle}`));
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(i === active));
        row.classList.toggle("is-active", i === active);
        row.addEventListener("mousedown", (e) => e.preventDefault());
        return row;
      }),
    );
    box.hidden = found.length === 0;
    box.querySelector(".is-active")?.scrollIntoView({ block: "nearest" });
  };
  const update = () => {
    const caret = input.selectionStart ?? input.value.length;
    const m = /(^|\s)@([\p{L}\p{N}._-]*)$/u.exec(input.value.slice(0, caret));
    if (!m) return close();
    const typed = m[2] ?? "";
    start = caret - typed.length - 1;
    const q = typed.toLowerCase();
    found = agentList
      .filter((a) => a.canTalk !== false)
      .filter((a) => !q || a.handle.toLowerCase().includes(q) || a.name.toLowerCase().includes(q))
      .sort((x, y) => Number(y.handle.toLowerCase().startsWith(q)) - Number(x.handle.toLowerCase().startsWith(q)));
    active = 0;
    draw();
  };
  const key = (e: KeyboardEvent): boolean => {
    if (box.hidden || !found.length || e.isComposing) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length;
      draw();
      return true;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      const a = found[active];
      if (a) pick(a);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return true;
    }
    return false;
  };
  return { update, key, close };
}

/** The field's words with each teammate's @handle marked, drawn behind the field (its own letters stay on top). */
function drawMentions() {
  const input = ui.input;
  const mirror = ui.mirror;
  if (!input || !mirror) return;
  const handles = new Set(agentList.map((a) => a.handle.toLowerCase()));
  const text = input.value;
  const parts: Node[] = [];
  let at = 0;
  for (const m of text.matchAll(/(^|\s)@([\p{L}\p{N}._-]+)/gu)) {
    const handle = m[2] ?? "";
    if (!handles.has(handle.toLowerCase())) continue;
    const start = (m.index ?? 0) + (m[1]?.length ?? 0);
    parts.push(document.createTextNode(text.slice(at, start)));
    parts.push(el("mark", { className: "input-mention" }, `@${handle}`));
    at = start + handle.length + 1;
  }
  // A last line break needs a character after it to take its height, as the field gives it.
  parts.push(document.createTextNode(`${text.slice(at)}\u200b`));
  mirror.replaceChildren(...parts);
  mirror.scrollTop = input.scrollTop;
}

function fitInput() {
  const input = ui.input;
  if (!input) return;
  drawMentions();
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
}

/** Each opening of a conversation: a later one (another agent, another session) wins over one still on its way. */
let chatSeq = 0;

async function openChat(seq: number) {
  if (!api || !orgId || !agent) return;
  closeDraft();
  const mine = ++chatSeq;
  channelId = null;
  state.messages.clear();
  state.pending.clear();
  state.draft = null;
  state.trail = null;
  ui.files?.clear();
  setWorking(false, null);
  ui.list?.replaceChildren();
  scrollDown(true);
  try {
    const dm = await dmWith(api, orgId, agent.id);
    if (mine !== chatSeq || seq !== startSeq) return;
    channelId = dm;
    drawSendButton();
  } catch (error) {
    if (mine !== chatSeq || seq !== startSeq) return;
    return showFailed(api.origin, error);
  }
  if (seq !== startSeq) return;
  if (!live) {
    const org = orgId;
    live = openLive(api, org, {
      channel: (id, event) => {
        if (id === channelId) onChannelEvent(event);
      },
      user: (event) => onUserEvent(event),
      state: (up) => {
        if (ui.conn) ui.conn.hidden = up;
      },
      reopened: () => void catchUp(),
    });
  }
  live.watch(channelId);
  await catchUp();
}

/** Reads this session again (first open, back after a gap) and draws what isn't drawn yet. */
async function catchUp() {
  if (!api || !orgId || !channelId) return;
  const at = channelId;
  const root = state.root;
  const list = root ? await threadOf(api, orgId, at, root).catch(() => null) : [];
  if (at !== channelId || root !== state.root) return;
  if (!list) {
    // The session isn't in this conversation any more (deleted, or another agent's): this tab starts a new one.
    setRoot(null);
    state.title = "";
    void tellWorkerSession();
  } else {
    for (const m of list) addMessage(m);
  }
  if (state.messages.size === 0 && ui.list && agent && !ui.list.querySelector(".empty")) {
    ui.list.replaceChildren(emptyState(agent));
  }
  if (root && list?.length) void followSessionState(root);
  scrollDown();
}

/** A session opened here again may still be at work: its working line comes back. */
async function followSessionState(root: string) {
  if (!api || !orgId) return;
  const list = await panelSessionsOf(api, orgId).catch(() => null);
  const mine = list?.find((x) => x.id === root);
  if (mine?.state === "working" && root === state.root && !state.working) setWorking(true, null);
}

// ── Sessions: "Nova sessão" here or in another tab, and every session of the person's (addendum 2026-12-11) ─────────

/** A new session in this tab: the conversation empties and the next message starts it. */
function freshHere() {
  closeDraft();
  if (channelId) ++chatSeq;
  openCard?.cancel();
  retryOpened = undefined;
  state.messages.clear();
  state.pending.clear();
  state.draft = null;
  state.task = "";
  state.title = "";
  setRoot(null);
  closeSessions();
  endTrail(false);
  setWorking(false, null);
  if (ui.list && agent) ui.list.replaceChildren(emptyState(agent));
  ui.files?.clear();
  scrollDown(true);
  void tellWorkerSession();
  ui.input?.focus();
}

/**
 * "Nova sessão": a draft in this same tab whenever this tab already holds a session, at work or not: the person writes
 * the new task on the page they are on, and only sending it opens a tab of the same page beside this one, where the
 * new session starts with its own colour. A session keeps its tab, so a new one never acts in an older one's page
 * (addendum 2026-12-11). A tab with no session yet starts it here.
 */
async function startSession() {
  if (!api || !orgId || !agent) return;
  closeSessions();
  if (!holdsSession()) return freshHere();
  openDraft();
}

/** This tab already holds a session (begun, at work or with words in it): a new one goes to a tab of its own. */
function holdsSession(): boolean {
  return Boolean(state.root) || state.working || state.messages.size > 0 || state.pending.size > 0;
}

/** The draft of a new session over this tab's conversation, which stays as it is underneath. */
let draft: HTMLElement | null = null;
/** A draft's send is opening its tab: a second Enter does nothing. */
let draftSending = false;
/** Who the draft's session is with: another agent picked while this tab holds a session, else this tab's. */
let draftAgent: Agent | null = null;

function openDraft(withAgent?: Agent) {
  if (!ui.list || !agent) return;
  closeDraft();
  draftAgent = withAgent ?? null;
  const back = el(
    "button",
    { type: "button", className: "draft__back", onclick: () => closeDraft() },
    t("sessionDraftBack"),
  );
  const empty = emptyState(draftAgent ?? agent, t("sessionDraftNote"));
  empty.append(back);
  draft = el("div", { className: "chat chat--draft" }, empty);
  ui.list.hidden = true;
  ui.list.after(draft);
  drawSendButton();
  ui.input?.focus();
}

function closeDraft() {
  if (!draft) return;
  draft.remove();
  draft = null;
  draftSending = false;
  draftAgent = null;
  if (ui.list) ui.list.hidden = false;
  drawSendButton();
  scrollDown(true);
}

/** Sends the draft: a tab of this page beside this one, whose panel starts the session with it. */
async function sendDraft() {
  const input = ui.input;
  const who = draftAgent ?? agent;
  if (!input || !who || draftSending) return;
  const body = input.value.trim();
  if (!body) return;
  draftSending = true;
  const qa = qaOn;
  const here = tabId !== undefined ? await chrome.tabs.get(tabId).catch(() => undefined) : undefined;
  const url = here?.url && /^https?:\/\//.test(here.url) ? here.url : undefined;
  const opened = await openSessionTabs(
    [
      {
        agentId: who.id,
        task: body,
        ...(qa ? { qa: true } : {}),
        ...(url ? { url } : {}),
        ...(here ? { index: here.index + 1 } : {}),
      },
    ],
    { stay: false },
  );
  draftSending = false;
  if (!opened.length) {
    draft?.querySelector(".draft__failed")?.remove();
    draft?.querySelector(".empty")?.append(el("p", { className: "session-note draft__failed" }, t("sessionTabFailed")));
    return;
  }
  input.value = "";
  fitInput();
  if (qa) setQa(false);
  closeDraft();
}

/**
 * Opens a tab per session with the panel open beside it. Chrome opens a side panel only on the person's click, and
 * this runs inside one (checked in a real Chrome: the click still counts after the tab is made). Each tab's panel
 * reads what it is for from `panelOpen:<tab>` and starts there. `stay`: back to this tab after (an agent's sessions,
 * watched from here); else the last new tab stays in front.
 */
async function openSessionTabs(
  items: {
    agentId: string;
    root?: string;
    task?: string;
    token?: string;
    qa?: boolean;
    url?: string;
    index?: number;
  }[],
  options: { stay: boolean },
): Promise<number[]> {
  if (!orgId) return [];
  const org = orgId;
  // First every tab and its panel, one right after the other while the person's click still counts (Chrome opens a
  // panel only in answer to a gesture, and only for a short while after it): no waiting on any panel here.
  const tabs: { at: number; tab: number }[] = [];
  for (const [at, item] of items.entries()) {
    let tab: number | undefined;
    try {
      tab = (
        await chrome.tabs.create({
          active: true,
          ...(item.url ? { url: item.url } : {}),
          ...(item.index !== undefined ? { index: item.index } : {}),
        })
      ).id;
      if (tab === undefined) continue;
      const opening: Opening = {
        orgId: org,
        agentId: item.agentId,
        ...(item.root ? { root: item.root } : {}),
        ...(item.task ? { task: item.task } : {}),
        ...(item.token ? { token: item.token } : {}),
        ...(item.qa ? { qa: true } : {}),
      };
      await chrome.storage.session.set({ [openingKey(tab)]: opening });
      await chrome.sidePanel.setOptions({ tabId: tab, path: `panel.html?tab=${tab}`, enabled: true });
      await chrome.sidePanel.open({ tabId: tab });
      tabs.push({ at, tab });
    } catch {
      // Chrome refused this one: its tab goes, nothing of it is left to start later, and the rest are tried.
      if (tab !== undefined) {
        await chrome.storage.session.remove(openingKey(tab)).catch(() => undefined);
        await chrome.tabs.remove(tab).catch(() => undefined);
      }
    }
  }
  // Then each one in front in turn: a panel loads while its tab is in front, and takes what it is for.
  const opened: number[] = [];
  for (const [i, { at, tab }] of tabs.entries()) {
    if (i > 0 || tabs.length > 1) await chrome.tabs.update(tab, { active: true }).catch(() => undefined);
    if (await panelTook(tab)) opened.push(at);
  }
  if (options.stay && tabId !== undefined) await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
  return opened;
}

/**
 * Until the new tab's panel took its opening: true once it did, false when its tab closed or 6 s went by (its panel
 * still takes it when it loads, so the session starts all the same).
 */
async function panelTook(tab: number): Promise<boolean> {
  const key = openingKey(tab);
  for (let i = 0; i < 30; i++) {
    const got = await chrome.storage.session.get(key).catch((): Record<string, unknown> => ({}));
    if (!got[key]) return (await chrome.tabs.get(tab).catch(() => undefined)) !== undefined;
    await new Promise((r) => setTimeout(r, 200));
  }
  return (await chrome.tabs.get(tab).catch(() => undefined)) !== undefined;
}

/** A quiet line at the conversation's end: what didn't work, in words. */
function showStatus(text: string) {
  ui.list?.append(el("p", { className: "session-note" }, text));
  scrollDown(true);
}

function closeSessions() {
  if (shown?.node.classList.contains("menu--sessions")) closeMenu();
}

/** The tabs holding a session now, from the service worker: root → its tab and colour. */
async function openTabs(): Promise<Map<string, { tabId: number; color: string | null }>> {
  const res = (await chrome.runtime
    .sendMessage({ __dougbotWorkerRpc: 1, op: "sessions-open" })
    .catch(() => undefined)) as
    | { ok?: boolean; sessions?: { tabId: number; root: string | null; color?: string }[] }
    | undefined;
  const out = new Map<string, { tabId: number; color: string | null }>();
  for (const x of res?.sessions ?? []) if (x.root) out.set(x.root, { tabId: x.tabId, color: x.color ?? null });
  return out;
}

/**
 * "Sessões": a new one here or in another tab, then every session of the person's in this workspace, newest activity
 * first, each with its agent, a ring while its agent works, a dot when it waits on them, and its tab's colour when a
 * tab holds it. A click goes to its tab, else opens it here (or in a new tab while this one works).
 */
async function toggleSessions(anchor: HTMLElement) {
  if (shown?.anchor === anchor) return closeMenu();
  if (!api || !orgId) return;
  const [list, tabs] = await Promise.all([panelSessionsOf(api, orgId).catch(() => null), openTabs()]);
  if (!list) return showStatus(t("sessionFailed"));
  const lang = t("taskLang") === "en" ? "en" : "pt";
  const rows = list.map((s) => {
    const who = agentList.find((a) => a.id === s.agentId) ?? null;
    const held = tabs.get(s.id);
    const here = s.id === state.root;
    return menuRow({
      label: taskTitle(s.title, { lang }) || t("sessionUntitled"),
      sub: `${who?.name ?? t("sessionNoAgent")} · ${here ? t("sessionHere") : sessionWhen(s.lastAt)}`,
      ...(who ? { face: face(who, "s") } : {}),
      on: here,
      working: s.state === "working",
      waiting: s.state === "waiting",
      color: held?.color ? (GROUP_HEX[held.color] ?? null) : null,
      line: true,
      onclick: () => void goToSession(s, held?.tabId),
    });
  });
  const fresh = menuRow({ label: t("sessionNew"), onclick: () => void startSession() });
  fresh.prepend(icon("compose", 16));
  const elsewhere = menuRow({
    label: t("sessionNewTab"),
    onclick: () => {
      closeMenu();
      if (agent) void openSessionTabs([{ agentId: agent.id }], { stay: false });
    },
  });
  elsewhere.prepend(icon("tabPlus", 16));
  showMenu(
    anchor,
    menu(
      [
        fresh,
        elsewhere,
        menuHead(t("sessionList")),
        ...(rows.length ? rows : [el("p", { className: "menu__none" }, t("sessionNone"))]),
      ],
      "menu--sessions",
    ),
    "right",
  );
}

async function goToSession(s: PanelSession, heldBy: number | undefined) {
  closeMenu();
  if (s.id === state.root) return;
  if (heldBy !== undefined && heldBy !== tabId) {
    // Its panel may have been closed since: opened again, straight from the click (Chrome needs the gesture).
    void chrome.sidePanel.setOptions({ tabId: heldBy, path: `panel.html?tab=${heldBy}`, enabled: true });
    void chrome.sidePanel.open({ tabId: heldBy }).catch(() => undefined);
    await chrome.runtime.sendMessage({ __dougbotWorkerRpc: 1, op: "focus-tab", tabId: heldBy }).catch(() => undefined);
    return;
  }
  const who = (s.agentId ? agentList.find((a) => a.id === s.agentId) : agent) ?? null;
  if (!who) return showStatus(t("sessionFailed"));
  // This tab holds a session: the other one opens in a tab of its own (one session per tab).
  if (holdsSession()) {
    await openSessionTabs([{ agentId: who.id, root: s.id }], { stay: false });
    return;
  }
  openCard?.cancel();
  retryOpened = undefined;
  endTrail(false);
  setRoot(s.id);
  state.task = "";
  state.title = "";
  if (who.id !== agent?.id) return pickAgent(who, true);
  void tellWorkerSession();
  await openChat(startSeq);
}

function sessionWhen(at: string): string {
  const d = new Date(at);
  const lang = document.documentElement.lang;
  return new Date().toDateString() === d.toDateString()
    ? d.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(lang, { day: "numeric", month: "short" });
}

function sessionButtons(): HTMLElement[] {
  const fresh = el(
    "button",
    { type: "button", className: "head__btn", title: t("sessionNew"), onclick: () => void startSession() },
    icon("compose", 19),
  );
  fresh.setAttribute("aria-label", t("sessionNew"));
  const past = el("button", { type: "button", className: "head__btn", title: t("sessionList") }, icon("history", 19));
  past.setAttribute("aria-label", t("sessionList"));
  past.setAttribute("aria-expanded", "false");
  past.onclick = () => void toggleSessions(past);
  return [fresh, past];
}

// ── An agent's sessions in new tabs: a card, opened on Abrir (addendum 2026-12-11) ──────────────────────────────────

/**
 * How long the card waits for Abrir before it counts as "not now". The server waits 180 s (`TAB_ACT_MS`): this plus the
 * opening of four tabs (about 6 s each at worst, `panelTook`) stays under it, so the agent always hears what opened.
 */
const OPEN_CARD_MS = 145_000;

/** The card on screen now, closed as "not now" when another comes or the person leaves this session. */
let openCard: { cancel(): void } | null = null;

interface OfferedSession {
  token: string;
  task: string;
  url?: string;
  agent: { id: string; name: string };
}

function offeredSessions(raw: unknown): OfferedSession[] | null {
  const list = (raw as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(list) || list.length === 0 || list.length > 4) return null;
  const out: OfferedSession[] = [];
  for (const x of list as Record<string, unknown>[]) {
    const a = x.agent as Record<string, unknown> | undefined;
    if (typeof x.token !== "string" || typeof x.task !== "string" || typeof a?.id !== "string") return null;
    let url: string | undefined;
    if (typeof x.url === "string") {
      try {
        const u = new URL(x.url);
        if (u.protocol === "https:" || u.protocol === "http:") url = u.toString();
      } catch {}
    }
    out.push({
      token: x.token,
      task: x.task.slice(0, 2000),
      ...(url ? { url } : {}),
      agent: { id: a.id, name: typeof a.name === "string" ? a.name.slice(0, 80) : "" },
    });
  }
  return out;
}

/**
 * The card an agent's `person_browser_open_sessions` shows: who asks, each session (its agent, its task, its site),
 * Abrir and Agora não. Abrir is the person's click Chrome needs to open the panels, and their yes to the tasks.
 */
function askOpenSessions(
  asker: string,
  sessions: OfferedSession[],
): Promise<{ ok: true; opened: number; openedAt: number[] }> {
  openCard?.cancel();
  return new Promise((resolve) => {
    const card = el("div", { className: "bar bar--open" } as Partial<HTMLDivElement>);
    card.dataset.tone = "waiting";
    card.setAttribute("role", "alertdialog");
    let done = false;
    let opening = false;
    const finish = (openedAt: number[]) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (openCard === mine) openCard = null;
      card.remove();
      resolve({ ok: true, opened: openedAt.length, openedAt });
    };
    const timer = setTimeout(() => finish([]), OPEN_CARD_MS);
    // Once Abrir is pressed the tabs it opens are the answer, whatever happens to this panel meanwhile.
    const mine = { cancel: () => (opening ? undefined : finish([])) };
    openCard = mine;
    const items = sessions.map((x) => {
      let host = "";
      try {
        host = x.url ? new URL(x.url).hostname : "";
      } catch {}
      const who = agentList.find((a) => a.id === x.agent.id);
      return el(
        "li",
        { className: "open__item" },
        ...(who ? [face(who, "s")] : []),
        el(
          "span",
          { className: "open__text" },
          el("strong", {}, who?.name ?? x.agent.name),
          el("span", {}, x.task.length > 160 ? `${x.task.slice(0, 160)}…` : x.task),
          ...(host ? [el("span", { className: "open__host" }, host)] : []),
        ),
      );
    });
    const yes = el(
      "button",
      {
        type: "button",
        className: "primary small",
        onclick: () => {
          if (done) return;
          opening = true;
          clearTimeout(timer);
          yes.disabled = true;
          no.disabled = true;
          void openSessionTabs(
            sessions.map((x) => ({
              agentId: x.agent.id,
              task: x.task,
              token: x.token,
              ...(x.url ? { url: x.url } : {}),
            })),
            { stay: true },
          ).then(finish);
        },
      },
      t(sessions.length === 1 ? "openOne" : "openMany", String(sessions.length)),
    );
    const no = el(
      "button",
      { type: "button", className: "secondary small", onclick: () => finish([]) },
      t("openNotNow"),
    );
    card.append(
      el("span", { className: "bar__dot" }),
      el(
        "span",
        { className: "bar__text" },
        t(sessions.length === 1 ? "openAskOne" : "openAskMany", [asker, String(sessions.length)]),
        el("ul", { className: "open__list" }, ...items),
      ),
      el("span", { className: "bar__actions" }, yes, no),
    );
    const composer = root.querySelector(".composer");
    if (!composer) return finish([]);
    composer.prepend(card);
    yes.focus();
  });
}

/** Notices to the agent (`meta.notice`) are its own reading, not the conversation. */
function isNotice(m: Message): boolean {
  return Boolean(m.meta?.notice);
}

function addMessage(m: Message) {
  if (!ui.list || !api || !orgId || !agent || state.messages.has(m.id)) return;
  // A session this panel started without knowing its id yet (a voice message, transcribed on the server) is this tab's.
  if (!state.root && !m.threadId && m.meta?.panelSession === true && m.meta?.tabLink === linkId) {
    setRoot(m.id);
    void tellWorkerSession();
  }
  // Only this session: its first message and the thread under it.
  if (!state.root || (m.id !== state.root && m.threadId !== state.root)) return;
  if (m.author.type === "system" || isNotice(m)) return;
  const standIn = standInNote(m);
  if (standIn) {
    state.messages.set(m.id, m);
    ui.list.append(standIn);
    keepTrailLast();
    scrollDown();
    return;
  }
  const files = fileCards(m.meta, artifactBase(api, orgId));
  const mine = m.author.type === "person";
  const streamed = !mine && state.draft && (m.agentRunId === state.draft.runId || !m.agentRunId) ? state.draft : null;
  const sender = agentList.find((candidate) => candidate.id === m.author.id) ?? agent;
  const previous = streamed ? streamed.node.previousElementSibling : ui.list.lastElementChild;
  const reply = mine ? null : agentReply(sender, () => face(sender, "s"), previous, m.createdAt);
  const node = reply?.node ?? outgoing(m.body, files, Boolean(m.meta?.voice));
  if (reply ? !setReply(reply.body, m.body, files) : !m.body.trim() && !files) {
    if (streamed) {
      streamed.node.remove();
      state.draft = null;
    }
    return;
  }
  state.messages.set(m.id, m);
  ui.list.querySelector(".empty")?.remove();
  if (mine && !m.meta?.voice) nameTask(m.body || files?.querySelector(".file-name")?.textContent || t("filesUntitled"));
  const pending = m.clientId ? state.pending.get(m.clientId) : undefined;
  if (pending) {
    pending.replaceWith(node);
    if (m.clientId) state.pending.delete(m.clientId);
  } else if (streamed) {
    streamed.node.replaceWith(node);
    state.draft = null;
  } else {
    ui.list.append(node);
  }
  keepTrailLast();
  scrollDown();
}

const STAND_IN_WORDS: Record<string, string> = {
  needsComputer: "standInNeedsComputer",
  away: "standInAway",
  notShared: "standInNotShared",
  limit: "standInLimit",
  cant: "standInCant",
};

/**
 * The line the server posts when another AI answered for the agent's own (`meta.noAi.standIn`, `postStandInLine`):
 * a quiet note under the reply in the reader's words, as the apps draw it, never an agent's bubble in English.
 */
function standInNote(m: Message): HTMLElement | null {
  const s = (
    m.meta?.noAi as { standIn?: { via?: unknown; plan?: unknown; why?: unknown; house?: unknown } } | undefined
  )?.standIn;
  if (!s || typeof s.via !== "string" || typeof s.plan !== "string") return null;
  const key = STAND_IN_WORDS[typeof s.why === "string" ? s.why : ""] ?? "standInCant";
  const via = s.house === true ? t("standInHouse") : s.via;
  return el("p", { className: "session-note stand-in" }, t(key, [via, s.plan]));
}

function artifactBase(server: Api, workspace: string) {
  return `${server.origin}/api/app/organizations/${workspace}/artifacts`;
}

function scrollDown(force = false) {
  ui.chat?.scrollDown(force);
}

// ── Live events ──────────────────────────────────────────────────────────────────────────────────────────────────────

function onChannelEvent(event: LiveEvent) {
  const mine = (id: unknown) => !agent || id === agent.id;
  // Only this session's work: its runs answer in its thread (another tab's session, or the app's conversation, aren't).
  const elsewhere = !state.root || event.threadId !== state.root;
  switch (event.type) {
    case "message.created": {
      const m = event.message as Message | undefined;
      if (m) addMessage(m);
      else void catchUp();
      return;
    }
    case "agent.thinking":
      if (!event.background && mine(event.agentId) && !elsewhere) setWorking(true, (event.runId as string) ?? null);
      return;
    case "agent.run":
      if (event.background || !mine(event.agentId) || elsewhere) return;
      if (event.status === "running" || event.status === "queued") setWorking(true, event.runId as string);
      return;
    case "agent.draft": {
      if (!mine(event.agentId) || elsewhere) return;
      const text = String(event.text ?? "");
      if (!ui.list || !agent) return;
      if (!state.draft || state.draft.runId !== event.runId) {
        const sender = agent;
        const { node, body } = agentReply(sender, () => face(sender, "s"), ui.list.lastElementChild);
        node.classList.add("msg--live");
        node.ariaBusy = "true";
        ui.list.append(node);
        keepTrailLast();
        state.draft = { runId: event.runId as string, node, body };
      }
      if (!setReply(state.draft.body, text)) {
        state.draft.node.remove();
        state.draft = null;
      }
      scrollDown();
      return;
    }
    case "agent.tool":
    case "agent.step": {
      if (!mine(event.agentId) || elsewhere) return;
      if (event.tool === null) return;
      setWorking(true, event.runId as string);
      addStep(stepWords(event));
      return;
    }
    case "agent.idle":
    case "run.finished":
    case "run.canceled":
      if (event.background || !mine(event.agentId) || elsewhere) return;
      if (!state.runId || !event.runId || event.runId === state.runId) {
        endTrail(event.type === "run.canceled");
        setWorking(false, null);
      }
      return;
  }
}

/** What the agent does now, in a few words: its own line before the call, else the step's label. */
/** Tools a step names in the person's words (the rest show no line of their own: no tool names on this screen). */
const STEP_TOOLS = new Set([
  "person_browser_task",
  "person_browser_read",
  "person_browser_devtools",
  "person_browser_do",
  "person_browser_hand_over",
  "web_search",
  "web_fetch",
  "image_search",
  "vault_list",
  "read_artifact",
  "create_artifact",
  "ask_agent",
]);

function stepWords(event: LiveEvent): string {
  const said = typeof event.said === "string" ? event.said.trim() : "";
  if (said) return said;
  const tool = String(event.tool ?? "");
  return STEP_TOOLS.has(tool) ? t(`step_${tool}`) : "";
}

// ── What the agent does, step by step ───────────────────────────────────────────────────────────────────────────────

interface Trail {
  node: HTMLElement;
  head: HTMLElement;
  mark: HTMLElement;
  count: HTMLElement;
  steps: HTMLElement;
  words: string[];
}

/** The person's request, one line, as the work's name; a message sent while the agent works doesn't rename it. */
function nameTask(body: string, url: string | null = null, qa = false) {
  if (state.trail) return;
  let host: string | null = null;
  try {
    host = url ? new URL(url).hostname : null;
  } catch {}
  state.task = taskTitle(body, { host, qa, lang: t("taskLang") === "en" ? "en" : "pt" });
  if (!state.title) state.title = state.task;
  renameGroup();
}

/** The session's name on its tab's group: the work it does, else the agent's. */
function sessionName(): string {
  return state.title || state.task || agent?.name || "Doug";
}

/** The tab group's name says whether its agent works, as the session's row does. */
function renameGroup() {
  if (tabId === undefined) return;
  const title = `${state.working ? "⏳ " : ""}${sessionName()}`;
  void chrome.runtime
    .sendMessage({ __dougbotWorkerRpc: 1, op: "session-rename", tabId, session: { key: colorKey(), title } })
    .catch(() => undefined);
}

/** Chrome's group colours as the tab strip draws them, for the dot that matches this session's group. */
const GROUP_HEX: Record<string, string> = {
  grey: "#5f6368",
  blue: "#1a73e8",
  red: "#d93025",
  yellow: "#f9ab00",
  green: "#188038",
  pink: "#d01884",
  purple: "#a142f4",
  cyan: "#007b83",
  orange: "#fa903e",
};

/** This session's colour (doug-0079, addendum 2026-12-11), shown beside the agent's name as on its tab's group. */
async function drawSessionColor() {
  if (tabId === undefined) return;
  const res = (await chrome.runtime
    .sendMessage({ __dougbotWorkerRpc: 1, op: "session-color", tabId, key: colorKey() })
    .catch(() => undefined)) as { ok?: boolean; color?: string } | undefined;
  if (!res?.ok || !res.color) return;
  state.color = res.color;
  const dot = root.querySelector<HTMLElement>(".head__session");
  if (dot) {
    dot.style.background = GROUP_HEX[res.color] ?? "#188038";
    dot.title = t("sessionColor");
    dot.hidden = false;
  }
}

/**
 * The run as a task and its steps, the way a task list shows sub-tasks: the request on top, each step a row hung
 * from it, a check when it is done. Folded under the answer when the run ends, opened again from its head.
 */
function startTrail(): Trail | null {
  if (state.trail) return state.trail;
  if (!ui.list || !agent) return null;
  const mark = el("span", { className: "trail__mark", ariaHidden: "true" }, el("span", { className: "ring" }));
  const count = el("span", { className: "trail__count" });
  const head = el(
    "button",
    { type: "button", className: "trail__head" },
    mark,
    el("span", { className: "trail__title" }, state.task || t("panelWorking", agent.name)),
    count,
    el("span", { className: "trail__chev", ariaHidden: "true" }, icon("right", 14)),
  );
  const steps = el("ol", { className: "trail__steps" });
  const node = el("div", { className: "trail trail--open" }, head, steps);
  head.setAttribute("aria-expanded", "true");
  head.onclick = () => {
    const open = node.classList.toggle("trail--open");
    head.setAttribute("aria-expanded", String(open));
  };
  ui.list.querySelector(".empty")?.remove();
  ui.list.append(node);
  state.trail = { node, head, mark, count, steps, words: [] };
  scrollDown();
  return state.trail;
}

/** While the agent works, its steps card stays under the newest message: what it said first, then what it is doing. */
function keepTrailLast() {
  const trail = state.trail;
  if (trail && ui.list && trail.node.nextElementSibling) ui.list.append(trail.node);
}

function stepDone(li: Element) {
  if (li.classList.contains("done")) return;
  li.classList.add("done");
  li.querySelector(".trail__state")?.replaceChildren(icon("check", 12));
}

function addStep(words: string) {
  const trail = startTrail();
  if (!trail || !words || trail.words.at(-1) === words) return;
  trail.words.push(words);
  for (const li of trail.steps.querySelectorAll("li")) stepDone(li);
  trail.steps.append(
    el(
      "li",
      {},
      el("span", { className: "trail__step" }, words),
      el("span", { className: "trail__state", ariaHidden: "true" }, el("span", { className: "ring ring--s" })),
    ),
  );
  trail.count.textContent = String(trail.words.length);
  scrollDown();
}

function endTrail(stopped = false) {
  const trail = state.trail;
  state.trail = null;
  state.task = "";
  if (!trail) return;
  if (trail.words.length === 0) {
    trail.node.remove();
    return;
  }
  for (const li of trail.steps.querySelectorAll("li")) stepDone(li);
  const n = String(trail.words.length);
  const one = trail.words.length === 1;
  trail.head.setAttribute(
    "aria-label",
    `${trail.head.querySelector(".trail__title")?.textContent ?? ""} · ${t(stopped ? (one ? "panelStepStopped" : "panelStepsStopped") : one ? "panelStepDone" : "panelStepsDone", n)}`,
  );
  trail.mark.replaceChildren(icon(stopped ? "stop" : "check", 14));
  trail.mark.classList.toggle("trail__mark--stop", stopped);
  trail.node.classList.remove("trail--open");
  trail.head.setAttribute("aria-expanded", "false");
  trail.node.classList.add("trail--done");
}

function setWorking(on: boolean, runId: string | null) {
  const was = state.working;
  state.working = on;
  if (was !== on) renameGroup();
  if (runId) state.runId = runId;
  if (!on) state.runId = null;
  if (on) startTrail();
  drawSendButton();
}

function drawSendButton() {
  const b = ui.send;
  if (!b) return;
  if (ui.files) {
    ui.files.button.hidden = Boolean(take.rec || draft);
    ui.files.tray.hidden = Boolean(draft);
  }
  const ready = Boolean(ui.input?.value.trim() || (!draft && ui.files?.count));
  const busy = Boolean(ui.files?.busy);
  const stop = !take.rec && !draft && state.working && !ready;
  b.disabled = !take.rec && (!channelId || (!ready && !stop) || busy);
  if (ui.mic) ui.mic.disabled = !channelId || Boolean(draft || ui.files?.count);
  if (ui.qaButton) ui.qaButton.disabled = busy;
  if (ui.markButton) ui.markButton.disabled = busy;
  b.replaceChildren(icon(stop ? "stop" : "send", stop ? 16 : 18));
  b.title = take.rec ? t("voiceSend") : stop ? t("panelStop") : busy ? t("filesSending") : t("panelSend");
  b.setAttribute("aria-label", b.title);
  b.dataset.stop = stop ? "1" : "";
}

function onSendButton() {
  if (take.rec) endTake(true);
  else if (ui.send?.dataset.stop) void stopRun();
  else void sendMessage();
}

async function stopRun() {
  void agents.stop();
  if (api && orgId && state.runId) {
    await api.send("POST", `/organizations/${orgId}/runs/${state.runId}/cancel`, {}).catch(() => undefined);
  }
  setWorking(false, null);
}

// ── Sending ──────────────────────────────────────────────────────────────────────────────────────────────────────────

async function pageOfTab(): Promise<Record<string, unknown> | null> {
  if (tabId === undefined) return null;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const info = tabInfo(tab);
  if (!info) return null;
  const page: Record<string, unknown> = { url: info.url, title: info.title.slice(0, PAGE_MAX.title) };
  // What the person asks here is about this page: its words go with the request, so the agent starts from them
  // instead of spending its first turns reading the tab (docs/adr/doug-0079-person-browser.md).
  const read = cleanRead(await readTab(tabId));
  if (read?.url === info.url) {
    if (read.text) page.text = read.text;
    if (read.selection) page.selection = read.selection;
  }
  if (marking.annotations.length > 0 && marking.url === info.url) {
    page.annotations = marking.annotations;
    if (marking.viewport) page.viewport = marking.viewport;
  }
  return page;
}

/** How long a request waits for the tab's words before it goes with the address alone. */
const READ_TAB_MS = 800;

/** The tab's address, title, selection and readable text, or null where Chrome lets no script in or it's slow. */
async function readTab(id: number): Promise<unknown> {
  const read = chrome.scripting
    .executeScript({ target: { tabId: id }, world: "ISOLATED", func: readPage, args: [PAGE_MAX.text] })
    .then((results) => results[0]?.result ?? null)
    .catch(() => null);
  const late = new Promise<null>((done) => setTimeout(() => done(null), READ_TAB_MS));
  return Promise.race([read, late]);
}

/** QA mode, on until the request is sent: the composer asks what to test, the message carries `qa`. */
let qaOn = false;
function setQa(on: boolean) {
  qaOn = on;
  ui.qaButton?.setAttribute("aria-pressed", String(on));
  if (ui.input) {
    ui.input.placeholder = on ? t("panelQaAsk") : t("panelAsk");
    ui.input.ariaLabel = ui.input.placeholder;
    if (on) ui.input.focus();
  }
}

/**
 * A first message of this tab's session is on its way (typed, or a voice clip being written down): another one sent
 * meanwhile waits for the session's id, so the two make one session, never two at work in one tab.
 */
let startingSession = false;
const rootWaiters: (() => void)[] = [];

function setRoot(root: string | null) {
  state.root = root;
  startingSession = false;
  for (const go of rootWaiters.splice(0)) go();
}

/**
 * The session this message goes in: its id, or null when this message starts it (and holds the start until it lands
 * or fails). Waits while another first message is on its way; the check and the claim happen in one step, so two
 * messages woken together never both start one.
 */
async function claimSessionStart(): Promise<string | null | undefined> {
  const conversation = chatSeq;
  const until = Date.now() + 60_000;
  while (startingSession && !state.root && Date.now() < until) {
    await new Promise<void>((resolve) => {
      rootWaiters.push(resolve);
      setTimeout(resolve, Math.max(0, until - Date.now()));
    });
    if (conversation !== chatSeq) return undefined;
  }
  if (state.root) return state.root;
  startingSession = true;
  return null;
}

/** The offer's token a refused first message carried, for the retry. */
let retryOpened: string | undefined;

async function sendMessage(
  openedSession?: string,
  retry?: { clientId: string; body: string; files: ArtifactRef[]; qa: boolean },
) {
  const input = ui.input;
  if (!input || !api || !orgId || !channelId || ui.files?.busy) return;
  if (draft && openedSession === undefined) return sendDraft();
  const conversation = chatSeq;
  const body = retry?.body ?? input.value.trim();
  const qa = retry?.qa ?? qaOn;
  const base = artifactBase(api, orgId);
  let files = retry?.files ?? [];
  if (!retry && !openedSession && ui.files?.count) {
    const uploaded = await ui.files.upload(base, channelId, state.root);
    if (!uploaded || conversation !== chatSeq) return;
    files = uploaded;
    ui.files.clear();
  }
  if (!body && !files.length) return;
  agents.personAsked();
  const clientId = retry?.clientId ?? crypto.randomUUID();
  const node = outgoing(body, fileCards({ artifacts: files }, base));
  node.classList.add("msg--pending");
  ui.list?.querySelector(".empty")?.remove();
  const previous = state.pending.get(clientId);
  if (previous) previous.replaceWith(node);
  else ui.list?.append(node);
  state.pending.set(clientId, node);
  if (!retry) {
    input.value = "";
    fitInput();
    if (qa) setQa(false);
    drawSendButton();
    input.focus();
  }
  scrollDown(true);
  const page = await pageOfTab();
  if (conversation !== chatSeq) return;
  nameTask(body || files[0]?.title || t("filesUntitled"), typeof page?.url === "string" ? page.url : null, qa);
  setWorking(true, null);
  // The first message starts this tab's session (its thread); the rest go in it.
  const root = await claimSessionStart();
  if (root === undefined || conversation !== chatSeq) return;
  const offer = root ? undefined : (openedSession ?? retryOpened);
  if (!root) retryOpened = undefined;
  try {
    const m = await api.send<Message>("POST", `/organizations/${orgId}/channels/${channelId}/messages`, {
      body,
      clientId,
      ...(files.length ? { attachments: files.map((file) => file.id) } : {}),
      fromBrowser: true,
      tabLink: linkId,
      ...(root ? { threadId: root } : { panelSession: true, ...(offer ? { openedSession: offer } : {}) }),
      ...(qa ? { qa: true } : {}),
      ...(page ? { page } : {}),
    });
    if (conversation !== chatSeq) return;
    if (page?.annotations) void clearMarks();
    const started = !root && !state.root;
    if (started) {
      setRoot(m.id);
      void tellWorkerSession();
    }
    addMessage(m);
    // What came for this session before the server said its id (a quick first line) is read again.
    if (started) void catchUp();
  } catch {
    if (conversation !== chatSeq) return;
    if (!root) {
      retryOpened = offer;
      setRoot(state.root);
    }
    if (!state.pending.has(clientId)) return;
    node.classList.remove("msg--pending");
    node.classList.add("msg--failed");
    const again = el("button", { type: "button", className: "msg__retry" }, t("retry"));
    again.onclick = () => void sendMessage(offer, { clientId, body, files, qa });
    node.append(el("div", { className: "msg__why", role: "alert" }, t("panelSendFailed"), again));
    if (!state.runId) endTrail(true);
    setWorking(false, null);
    scrollDown();
  }
}

// ── The link: this panel is the browser agents may use ───────────────────────────────────────────────────────────────

/**
 * Says to the server that this panel is open, in front or not (addendum 2026-12-11): every open panel keeps its own
 * link, so an agent at work in a tab the person left keeps it, and a run acts in the panel its message came from.
 */
async function sendLink() {
  if (!api || !orgId) return;
  const tab = tabId !== undefined ? await chrome.tabs.get(tabId).catch(() => undefined) : undefined;
  await api
    .send("PUT", `/organizations/${orgId}/tab-link`, {
      linkId,
      allowed: agents.allowed,
      mode: agents.mode,
      driver,
      front: tab?.active === true,
    })
    .catch(() => undefined);
}

/** Starts the link's heartbeat; resolves once the server has it, so a first message's run finds this panel. */
function startLink(): Promise<void> {
  clearInterval(beat);
  beat = setInterval(() => void sendLink(), 25_000);
  return sendLink();
}

function dropLink() {
  // A panel with no tab of its own frees its colour as it closes; a tab's stays with the tab (freed when it closes).
  if (tabId === undefined)
    void chrome.runtime
      .sendMessage({ __dougbotWorkerRpc: 1, op: "session-forget", key: linkId })
      .catch(() => undefined);
  if (!api || !orgId) return;
  void fetch(`${api.origin}/api/app/organizations/${orgId}/tab-link`, {
    method: "DELETE",
    credentials: "include",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ linkId }),
  }).catch(() => undefined);
}

function stopSession() {
  ++chatSeq;
  ui.chat?.disconnect();
  ui.files?.clear();
  root.ondragover = root.ondragleave = root.ondrop = null;
  clearInterval(beat);
  live?.close();
  live = null;
}

/** An agent's call to this browser (`tab.call`): done on this tab, and its answer sent back. */
function onUserEvent(event: LiveEvent) {
  if (event.type === "voice.dropped" && typeof event.clientId === "string") {
    voiceFailed(event.clientId, t("voiceDropped"));
    return;
  }
  if (event.type !== "tab.call" || event.linkId !== linkId || typeof event.id !== "string") return;
  const id = event.id;
  // Answered where the call came from, even if this panel changed workspace meanwhile.
  const callApi = api;
  const callOrg = orgId;
  const reply = (out: unknown) =>
    callApi && callOrg
      ? callApi.send("POST", `/organizations/${callOrg}/tab-calls/${id}`, { reply: out }).catch(() => undefined)
      : undefined;
  const run = (raw: unknown) => {
    // An agent's new sessions (addendum 2026-12-11): a card here, since only the person's click opens panels.
    if ((raw as { op?: unknown } | null)?.op === "open_sessions") {
      const sessions = offeredSessions(raw);
      const asker = (raw as { agent?: { name?: unknown } }).agent?.name;
      if (!sessions) return void reply({ ok: false, error: "the panel didn't understand the call" });
      void askOpenSessions(
        typeof asker === "string" && asker.trim() ? asker.slice(0, 80) : (sessions[0]?.agent.name ?? ""),
        sessions,
      ).then((out) => reply(out));
      return;
    }
    const call = callOf(raw);
    if (!call) return void reply({ ok: false, error: "the panel didn't understand the call" });
    void agents.answer(call).then((out) => reply(out));
  };
  if (event.call && typeof event.call === "object") run(event.call);
  else if (api && orgId)
    void api
      .get<{ call: unknown }>(`/organizations/${orgId}/tab-calls/${id}`)
      .then((out) => run(out.call))
      .catch(() => undefined);
}

// ── Marking spots on the page (docs/adr/doug-0087-browser-annotation-mode.md) ───────────────────────────────────────

const ANNOTATE_MSG_TAG = "__talosAnnotate";
const marking = {
  on: false,
  url: "",
  annotations: [] as PageAnnotation[],
  viewport: undefined as ReturnType<typeof cleanViewport>,
};

function annotatorLabels() {
  return {
    banner: t("annotateBanner"),
    done: t("annotateDone"),
    clear: t("annotateClear"),
    exit: t("annotateExit"),
    notePlaceholder: t("annotateNotePlaceholder"),
    save: t("annotateSave"),
    remove: t("annotateRemove"),
    limitReached: t("annotateLimit"),
  };
}

async function toggleMarking() {
  if (tabId === undefined) return;
  if (marking.on) return finishMarking();
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const info = tabInfo(tab);
  if (!info) return;
  const run = () =>
    chrome.scripting.executeScript({
      target: { tabId: tabId as number },
      world: "ISOLATED",
      func: installAnnotator,
      args: [{ maxPins: PAGE_MAX.maxAnnotations, labels: annotatorLabels(), logoSvg: DOUG_LOGO_SVG }],
    });
  try {
    await run();
  } catch {
    // The site isn't allowed yet: asked on this click.
    const granted = await chrome.permissions.request({ origins: [originPattern(info.url)] }).catch(() => false);
    if (!granted) return;
    try {
      await run();
    } catch {
      return;
    }
  }
  marking.on = true;
  marking.url = info.url;
  agents.setAnnotateState(tabId, marking.annotations.length);
  drawMarks();
}

async function finishMarking() {
  marking.on = false;
  agents.setAnnotateState(null, 0);
  if (tabId !== undefined) {
    const prepared = (await chrome.tabs
      .sendMessage(tabId, { [ANNOTATE_MSG_TAG]: 1, type: "prepare-capture" })
      .catch(() => null)) as { annotations?: unknown; viewport?: unknown } | null;
    const fresh = prepared?.annotations ? cleanAnnotations(prepared.annotations) : undefined;
    if (fresh) marking.annotations = fresh;
    marking.viewport = cleanViewport(prepared?.viewport) ?? marking.viewport;
    await chrome.tabs.sendMessage(tabId, { [ANNOTATE_MSG_TAG]: 1, type: "stop" }).catch(() => undefined);
  }
  drawMarks();
  ui.input?.focus();
}

async function clearMarks() {
  if (marking.on && tabId !== undefined) {
    await chrome.tabs.sendMessage(tabId, { [ANNOTATE_MSG_TAG]: 1, type: "stop" }).catch(() => undefined);
  }
  marking.on = false;
  marking.annotations = [];
  agents.setAnnotateState(null, 0);
  drawMarks();
}

function drawMarks() {
  ui.markButton?.setAttribute("aria-pressed", String(marking.on));
  const box = ui.marks;
  if (!box) return;
  const n = marking.annotations.length;
  if (!marking.on && n === 0) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  box.replaceChildren(
    el("span", {}, marking.on && n === 0 ? t("annotateBanner") : t("panelMarked", String(n))),
    marking.on
      ? el("button", { type: "button", className: "link", onclick: () => void finishMarking() }, t("annotateDone"))
      : el("button", { type: "button", className: "link", onclick: () => void clearMarks() }, t("panelUnmark")),
  );
}

chrome.runtime.onMessage.addListener((raw, sender) => {
  if (!raw || typeof raw !== "object" || sender.tab?.id !== tabId) return;
  const msg = raw as Record<string, unknown>;
  if (msg[ANNOTATE_MSG_TAG] !== 1) return;
  if (msg.type === "exited") {
    marking.on = false;
    agents.setAnnotateState(null, 0);
    drawMarks();
    return;
  }
  if (msg.type === "request-capture") {
    void finishMarking();
    return;
  }
  const vp = cleanViewport(msg.viewport);
  if (vp) marking.viewport = vp;
  if (
    msg.type === "pin-added" ||
    msg.type === "pin-updated" ||
    msg.type === "pin-removed" ||
    msg.type === "pins-cleared"
  ) {
    marking.annotations = cleanAnnotations(msg.annotations) ?? [];
    agents.setAnnotateState(tabId ?? null, marking.annotations.length);
    drawMarks();
  }
});

// ── Replies on X that call TALOS (docs/adr/doug-0148-x-replies.md) ──────────────────────────────────────────────

const isX = (url: string) => /^https:\/\/(www\.)?(x|twitter)\.com\//.test(url);

/**
 * On x.com, in a workspace with the X agent and before the person allowed it: one bar that asks to see their replies
 * that mention TALOS there. Allowed, the script on x.com starts on this tab at once and on every X tab from then on.
 */
async function drawXOffer() {
  const bar = ui.xBar;
  if (!bar || tabId === undefined || !api || !orgId) return;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const allowed = await chrome.permissions.contains({ origins: [...X_ORIGINS] }).catch(() => false);
  if (!tab?.url || !isX(tab.url) || allowed) {
    bar.hidden = true;
    return;
  }
  const view = await api
    .get<{ agent: { id: string } | null; handles: string[] }>(`/organizations/${orgId}/x-replies`)
    .catch(() => null);
  if (!view?.agent) {
    bar.hidden = true;
    return;
  }
  const allow = el("button", { type: "button", className: "primary small" }, t("xAllow"));
  allow.onclick = async () => {
    const granted = await chrome.permissions.request({ origins: [...X_ORIGINS] }).catch(() => false);
    if (!granted) return;
    if (tabId !== undefined)
      await chrome.scripting
        .executeScript({ target: { tabId }, files: ["x-replies.js"], world: "ISOLATED" })
        .catch(() => undefined);
    bar.hidden = true;
  };
  bar.dataset.tone = "neutral";
  bar.replaceChildren(
    el("span", { className: "bar__dot" }),
    el("span", { className: "bar__text" }, t("xAllowAsk", `@${view.handles[0] ?? "talosapp"}`)),
    el("span", { className: "bar__actions" }, allow),
  );
  bar.hidden = false;
}

/** A reply on X just went to the X agent from this tab: the panel turns to that conversation. */
async function followXReply(sent: XReplySent | undefined) {
  if (!sent || sent.tabId !== tabId || Date.now() - sent.at > 60_000) return;
  if (sent.notSetUp) return showXNote(t("xNotSetUp"));
  if (sent.failed) return showXNote(t("xFailed"));
  if (!sent.orgId || !sent.agentId) return;
  const found = agentList.find((a) => a.id === sent.agentId);
  if (!api || orgId !== sent.orgId || !found) return void start();
  if (agent?.id === found.id) return;
  agent = found;
  const nextFace = face(found, "s");
  ui.headFace?.replaceWith(nextFace);
  ui.headFace = nextFace;
  if (ui.whoName) ui.whoName.textContent = found.name;
  void drawModelPick();
  void openChat(startSeq);
}

function showXNote(text: string) {
  const bar = ui.xBar;
  if (!bar) return;
  bar.dataset.tone = "waiting";
  bar.replaceChildren(el("span", { className: "bar__dot" }), el("span", { className: "bar__text" }, text));
  bar.hidden = false;
}

// ── The tab ──────────────────────────────────────────────────────────────────────────────────────────────────────────

chrome.tabs.onActivated.addListener((info) => {
  // This panel's tab came to the front, or left it for another in its window: the server knows which panel is in
  // front, the one a run from elsewhere (the app, a phone) acts in.
  if (info.tabId === tabId) return void sendLink();
  if (tabId !== undefined) {
    void chrome.tabs.get(tabId).then(
      (mine) => {
        if (mine.windowId === info.windowId) void sendLink();
      },
      () => undefined,
    );
  }
});

chrome.tabs.onRemoved.addListener((closed) => {
  if (closed === tabId) {
    dropLink();
    stopSession();
  }
});

chrome.tabs.onUpdated.addListener((updated, change, tab) => {
  // Signed in, in the tab the panel opened for it: the panel goes on.
  if (api === null && change.status === "complete" && tab.url) {
    void savedServer().then((server) => {
      if (
        server &&
        tab.url?.startsWith(`${server}/`) &&
        !/^\/(login|signup|sign-up|register)/.test(new URL(tab.url).pathname)
      )
        void start();
    });
  }
  if (updated !== tabId) return;
  if (change.url !== undefined) void drawXOffer();
  if (change.url && marking.url && change.url !== marking.url && marking.annotations.length > 0) void clearMarks();
});

window.addEventListener("pagehide", () => dropLink());

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && SERVER_KEY in changes) void start();
  if (area === "local" && X_REPLY_KEY in changes) void followXReply(changes[X_REPLY_KEY]?.newValue as XReplySent);
});

void start();
