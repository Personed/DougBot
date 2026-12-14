import { icon } from "./icons";
import { webUrl } from "./protocol";
import {
  AGENT_MODE_KEY,
  AGENTS_PORT,
  type AgentMode,
  type FromPanelPort,
  parseAgentMode,
  type ToPanelPort,
} from "./settings";
import { el, t } from "./setup";
import { capture, devtools, finalStep, forgetTab, look, onPoint, perform, type TabAction } from "./tab-driver";

/*
 * Agents acting in the person's tabs (docs/adr/doug-0079-person-browser.md), the panel's side.
 * Coordinates with the service worker's debugger-hub, tab-cleanup, grouping, agent-window,
 * toolbar badges, and in-page top-layer status/approval card so the user always sees what an
 * agent is doing and can approve or stop from either the page or the side panel.
 */

export interface AgentCall {
  agent: { id: string; name: string };
  op: "ask" | "look" | "act" | "capture" | "handoff" | "devtools";
  action?: TabAction & { kind: string };
  /** `devtools`: only requests and console lines containing this; `bodies`: the answers of data requests too. */
  filter?: string;
  bodies?: boolean;
  /** `handoff`: what the person should do before Continuar. */
  message?: string;
  settle?: boolean;
}

export type CallReply =
  | { ok: true; allowed?: boolean; look?: unknown; image?: unknown; done?: boolean; devtools?: unknown }
  | { ok: false; error: string; code?: "stopped" | "refused" | "no_tab" | "busy" | "declined" };

export type { AgentMode };

/** How long the panel waits for Aprovar before the step is taken as a no (the server waits a little longer). */
const CONFIRM_MS = 170_000;

export function callOf(v: unknown): AgentCall | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  const agent = c.agent as Record<string, unknown> | undefined;
  if (!agent || typeof agent.id !== "string" || typeof agent.name !== "string") return null;
  if (
    c.op !== "ask" &&
    c.op !== "look" &&
    c.op !== "act" &&
    c.op !== "capture" &&
    c.op !== "handoff" &&
    c.op !== "devtools"
  )
    return null;
  const out: AgentCall = { agent: { id: agent.id, name: agent.name.slice(0, 80) }, op: c.op };
  if (c.op === "devtools") {
    if (typeof c.filter === "string" && c.filter.trim()) out.filter = c.filter.trim().slice(0, 200);
    out.bodies = c.bodies === true;
  }
  if (c.op === "handoff") {
    const message = typeof c.message === "string" ? c.message.trim().slice(0, 300) : "";
    if (!message) return null;
    out.message = message;
  }
  if (c.op === "act") {
    const a = c.action as { kind?: unknown } | undefined;
    if (!a || typeof a !== "object" || typeof a.kind !== "string") return null;
    out.action = a as AgentCall["action"];
    out.settle = c.settle === true;
  }
  return out;
}

interface Deps {
  /** The panel's bar for agents (its own element, beside the one that asks to read a site). */
  bar(): HTMLElement | null;
  /** The tab this panel belongs to (one panel per tab, background.ts): every agent acts there. */
  tabId(): number | undefined;
  /** The person's yes, Parar or a new mode: the app is told, and through it the server. */
  changed(): void;
  /** This panel's session: its key and name, for its tab's group of its own colour (addendum 2026-12-11). */
  session(): { key: string; title: string };
}

async function workerRpc<T = { ok: boolean; error?: string }>(
  op: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const res = (await chrome.runtime.sendMessage({ __talosWorkerRpc: 1, op, ...payload })) as
    | ({ ok?: boolean; error?: string } & T)
    | undefined;
  if (res && res.ok === false) throw new Error(res.error || "worker request failed");
  return res as T;
}

/** The glide's length, as `.c`'s transition in content/page-status.ts: quick, the click landing as it arrives. */
const CURSOR_GLIDE_MS = 160;

const PRESSES = new Set<TabAction["kind"]>(["click", "double_click", "right_click", "check", "uncheck"]);

/** The words beside the agent's cursor on the page, by what it is about to do there. */
const CURSOR_WORDS: Partial<Record<TabAction["kind"], string>> = {
  click: "cursorClick",
  double_click: "cursorClick",
  right_click: "cursorClick",
  check: "cursorClick",
  uncheck: "cursorClick",
  hover: "cursorHover",
  fill: "cursorFill",
  type: "cursorType",
};

export function createAgents(deps: Deps) {
  // The agent's cursor glides to each point before the click lands there, so the person sees where it goes.
  onPoint(async (tabId, at, kind) => {
    await workerRpc("page-status", {
      tabId,
      payload: {
        mode: "cursor",
        x: at.x,
        y: at.y,
        label: t(CURSOR_WORDS[kind] ?? "cursorClick"),
        press: PRESSES.has(kind),
      },
    });
    await new Promise((r) => setTimeout(r, CURSOR_GLIDE_MS));
  });

  let allowed = false;
  // "Automático" lets agents in without asking (docs/adr/doug-0079-person-browser.md, addendum 2026-12-09), until the
  // person says Parar: from then on the next agent asks again, so a stop is never undone by the agent itself.
  let stoppedByPerson = false;
  let mode: AgentMode = "auto";
  let currentWorking: string | null = null;
  let currentAnnotate: { tabId: number | null; count: number } = { tabId: null, count: 0 };

  void chrome.storage.local.get(AGENT_MODE_KEY).then((v) => {
    mode = parseAgentMode(v[AGENT_MODE_KEY]);
    deps.changed();
  });

  /** What the bar shows when nothing else is asked: refreshed when the mode changes. */
  let resting: (() => void) | null = null;
  /** Each agent's tab in this session. */
  const tabs = new Map<string, number>();
  const attached = new Set<number>();
  let pendingAsk: ((r: CallReply) => void) | null = null;
  let pendingApproval: { tabId: number; finish: (yes: boolean) => void } | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let idle: ReturnType<typeof setTimeout> | undefined;

  // Persistent reconnecting port to the service worker.
  let port: chrome.runtime.Port | null = null;
  const postToWorker = (msg: FromPanelPort) => {
    try {
      port?.postMessage(msg);
    } catch {
      // Reconnect will re-sync state.
    }
  };

  const connectWorker = () => {
    const next = chrome.runtime.connect({ name: AGENTS_PORT });
    port = next;
    postToWorker({ type: "agent-state", allowed, workingAgent: currentWorking });
    postToWorker({ type: "annotate-state", tabId: currentAnnotate.tabId, count: currentAnnotate.count });
    next.onMessage.addListener((raw) => {
      const msg = raw as ToPanelPort;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "stop-requested") {
        // Parar on one tab's notch is that tab's session alone; the debugging bar's Cancel and Parar todos are all.
        if (msg.tabId === undefined || msg.tabId === deps.tabId() || attached.has(msg.tabId)) void stop(false);
      } else if (msg.type === "approval-decision") {
        if (pendingApproval && pendingApproval.tabId === msg.tabId) {
          pendingApproval.finish(msg.approved);
        }
      }
    });
    next.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === next) setTimeout(connectWorker, 300);
    });
  };
  connectWorker();

  const show = (tone: "neutral" | "working" | "waiting", text: string | Node, ...actions: HTMLElement[]) => {
    const b = deps.bar();
    if (!b) return;
    b.dataset.tone = tone;
    b.classList.remove("bar--line");
    const dot = el("span", { className: "bar__dot" });
    b.replaceChildren(
      dot,
      el("span", { className: "bar__text" }, text),
      el("span", { className: "bar__actions" }, ...actions),
    );
    b.hidden = false;
  };
  const hide = () => {
    const b = deps.bar();
    if (b) {
      b.hidden = true;
      delete b.dataset.tone;
      b.replaceChildren();
    }
  };

  /** The mode, as a button that switches it: "Aprovar envios" ⇄ "Automático". */
  const modeButton = () =>
    el(
      "button",
      {
        type: "button",
        className: "secondary small",
        title: t(mode === "approve" ? "modeApproveHint" : "modeAutoHint"),
        onclick: () => {
          mode = mode === "approve" ? "auto" : "approve";
          void chrome.storage.local.set({ [AGENT_MODE_KEY]: mode });
          deps.changed();
          resting?.();
        },
      },
      t(mode === "approve" ? "modeApprove" : "modeAuto"),
    );

  /** The mode and Parar as two icons on the words' line: the bar stays one line while the agent works. */
  const modeIcon = () => {
    const hint = t(mode === "approve" ? "modeApproveHint" : "modeAutoHint");
    const b = el(
      "button",
      {
        type: "button",
        className: `secondary small icon-btn${mode === "auto" ? " icon-btn--on" : ""}`,
        title: `${t(mode === "approve" ? "modeApprove" : "modeAuto")}: ${hint}`,
        onclick: () => {
          mode = mode === "approve" ? "auto" : "approve";
          void chrome.storage.local.set({ [AGENT_MODE_KEY]: mode });
          deps.changed();
          resting?.();
        },
      },
      icon(mode === "approve" ? "approve" : "auto", 16),
    );
    b.setAttribute("aria-label", t(mode === "approve" ? "modeApprove" : "modeAuto"));
    return b;
  };
  const stopIcon = () => {
    const b = el(
      "button",
      { type: "button", className: "secondary small icon-btn", title: t("agentStop"), onclick: () => void stop() },
      icon("stop", 16),
    );
    b.setAttribute("aria-label", t("agentStop"));
    return b;
  };

  const rest = (tone: "neutral" | "working", text: () => string | Node) => {
    resting = () => {
      show(tone, text(), modeIcon(), stopIcon());
      deps.bar()?.classList.add("bar--line");
    };
    resting();
  };

  /** What the notch on the page says while the agent works there, in the panel's language. */
  const workingStatus = (name: string) => ({
    mode: "working" as const,
    agentName: name,
    // The notch says the name in bold, then only what it does: "Doug ● is using your tabs."
    statusText: t("agentOnTabs"),
    stopText: t("agentStop"),
  });

  const working = (name: string, tabId?: number) => {
    currentWorking = name;
    postToWorker({ type: "agent-state", allowed, workingAgent: name });
    if (tabId !== undefined) {
      void workerRpc("page-status", { tabId, payload: workingStatus(name) }).catch(() => undefined);
    }
    // One short line on a glass pill: "Doug is working in auto mode", the name in bold, the two icons beside it.
    rest("working", () => {
      const words = t(mode === "approve" ? "agentWorkingApprove" : "agentWorkingAuto", name);
      return words.startsWith(name)
        ? el("span", {}, el("strong", {}, name), words.slice(name.length))
        : el("span", {}, words);
    });
    quietAfter(tabId);
  };

  /** 15 s with no step: the agent is done for now. Never while a question waits on the person (Aprovar or Não). */
  const quietAfter = (tabId?: number) => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      if (!allowed || pendingApproval) return;
      currentWorking = null;
      postToWorker({ type: "agent-state", allowed, workingAgent: null });
      if (tabId !== undefined) {
        void workerRpc("page-status", { tabId, payload: { mode: "clear" } }).catch(() => undefined);
      }
      rest("neutral", () => t("agentAllowedShort"));
    }, 15_000);
  };

  /**
   * "Aprovar envios": asks the person in BOTH the side panel bar and the in-page top-layer card.
   * Whichever button they click (with `event.isTrusted` on the page) resolves the step immediately.
   */
  function confirmStep(
    tabId: number,
    name: string,
    promptText: string,
    yesText = t("agentApprove"),
    noText = t("agentDecline"),
  ): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (yes: boolean) => {
        if (done) return;
        done = true;
        if (pendingApproval?.finish === finish) pendingApproval = null;
        clearTimeout(timer);
        postToWorker({ type: "approval-state", waiting: null });
        void workerRpc("page-status", { tabId, payload: workingStatus(name) }).catch(() => undefined);
        resting?.();
        // The quiet count starts again from the answer: it never ran out under the question.
        if (allowed) quietAfter(tabId);
        resolve(yes);
      };
      pendingApproval = { tabId, finish };
      const timer = setTimeout(() => finish(false), CONFIRM_MS);
      resting = null;

      postToWorker({ type: "approval-state", waiting: { agentName: name, label: promptText, tabId } });
      void workerRpc("page-status", {
        tabId,
        payload: {
          mode: "approval",
          agentName: name,
          label: promptText,
          approveText: yesText,
          declineText: noText,
        },
      }).catch(() => undefined);

      show(
        "waiting",
        promptText,
        el("button", { type: "button", className: "primary small", onclick: () => finish(true) }, yesText),
        el("button", { type: "button", className: "secondary small", onclick: () => finish(false) }, noText),
      );
    });
  }

  async function stop(notifyWorker = true) {
    allowed = false;
    stoppedByPerson = true;
    currentWorking = null;
    if (idle) clearTimeout(idle);
    if (pendingApproval) pendingApproval.finish(false);
    const mine = [...attached];
    for (const tabId of attached) forgetTab(tabId);
    attached.clear();
    tabs.clear();
    resting = null;
    hide();
    postToWorker({ type: "approval-state", waiting: null });
    postToWorker({ type: "agent-state", allowed: false, workingAgent: null });
    // Only this panel's tabs: another tab's session goes on (addendum 2026-12-11).
    if (notifyWorker) {
      for (const tabId of mine) await workerRpc("detach", { tabId }).catch(() => undefined);
    }
    deps.changed();
  }

  /** The person's yes, given by Allow or, in "Automático", by the mode itself. */
  function allow() {
    ensureDebuggerDetachListener();
    allowed = true;
    stoppedByPerson = false;
    postToWorker({ type: "agent-state", allowed: true, workingAgent: null });
    deps.changed();
    rest("neutral", () => t("agentAllowedShort"));
  }

  function ask(name: string): Promise<CallReply> {
    if (allowed) return Promise.resolve({ ok: true, allowed: true });
    if (mode === "auto" && !stoppedByPerson) {
      allow();
      return Promise.resolve({ ok: true, allowed: true });
    }
    pendingAsk?.({ ok: false, error: "asked again", code: "refused" });
    return new Promise((resolve) => {
      pendingAsk = resolve;
      const answer = (r: CallReply) => {
        if (pendingAsk === resolve) pendingAsk = null;
        resolve(r);
      };
      show(
        "waiting",
        t("agentAsk", name),
        el(
          "button",
          {
            type: "button",
            className: "primary small",
            // Chrome takes "debugger" only as an install-time permission (never an optional one), so Allow is the
            // person's yes inside the extension: nothing to ask Chrome, and nothing that can fail silently.
            onclick: () => {
              allow();
              answer({ ok: true, allowed: true });
            },
          },
          t("allow"),
        ),
        el(
          "button",
          {
            type: "button",
            className: "secondary small",
            onclick: () => {
              hide();
              answer({ ok: true, allowed: false });
            },
          },
          t("notNow"),
        ),
        modeButton(),
      );
    });
  }

  /**
   * The panel's own tab, for every agent and every call (docs/adr/doug-0079-person-browser.md, addendum 2026-12-07):
   * the person opened the panel there to have the work done there, in front of them. An `open` step navigates it.
   */
  async function tabFor(agent: AgentCall["agent"]): Promise<number> {
    const tabId = deps.tabId();
    if (tabId === undefined || !(await chrome.tabs.get(tabId).catch(() => null))) {
      throw Object.assign(new Error("The tab of the person's TALOS panel is gone: ask them to open the panel again."), {
        code: "no_tab" as const,
      });
    }
    tabs.set(agent.id, tabId);
    return tabId;
  }

  async function isWebTab(tabId: number): Promise<boolean> {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    return /^https?:\/\//.test(tab?.url ?? tab?.pendingUrl ?? "");
  }

  /** Navigates without the debugger and waits for the load (at most 20 s). */
  async function openPlain(tabId: number, url: string) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      };
      const onUpdated = (id: number, change: { status?: string }) => {
        if (id === tabId && change.status === "complete") done();
      };
      const timer = setTimeout(done, 20_000);
      chrome.tabs.onUpdated.addListener(onUpdated);
      void chrome.tabs.update(tabId, { url }).catch(done);
    });
  }

  const hookedDetachEvents = new WeakSet<object>();
  const ensureDebuggerDetachListener = () => {
    const onDetachEvent = chrome.debugger?.onDetach;
    if (!onDetachEvent || hookedDetachEvents.has(onDetachEvent)) return;
    hookedDetachEvents.add(onDetachEvent);
    onDetachEvent.addListener((source, reason) => {
      if (source.tabId === undefined || !attached.has(source.tabId)) return;
      attached.delete(source.tabId);
      forgetTab(source.tabId);
      if (reason === "canceled_by_user") void stop(false);
    });
  };

  async function attach(tabId: number, agent: { id: string; name: string }) {
    if (attached.has(tabId)) return;
    ensureDebuggerDetachListener();
    await workerRpc("attach", { tabId, agent: { id: agent.id, name: agent.name }, session: deps.session() });
    attached.add(tabId);
  }

  ensureDebuggerDetachListener();
  chrome.permissions?.onAdded?.addListener((added) => {
    if (added.permissions?.includes("debugger")) ensureDebuggerDetachListener();
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    attached.delete(tabId);
    forgetTab(tabId);
    for (const [agent, id] of tabs) if (id === tabId) tabs.delete(agent);
  });

  // Stay in sync when the user changes approval mode from the Settings tab.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(AGENT_MODE_KEY in changes)) return;
    const next = parseAgentMode(changes[AGENT_MODE_KEY]?.newValue);
    if (next === mode) return;
    mode = next;
    deps.changed();
    resting?.();
  });

  async function handle(call: AgentCall): Promise<CallReply> {
    if (call.op === "ask") return ask(call.agent.name);
    if (!allowed) return { ok: false, error: "the person stopped agents in this window", code: "stopped" };
    const tabId = await tabFor(call.agent);
    const action0 = call.op === "act" ? (call.action as TabAction) : null;
    if (action0?.kind === "open" && !(await isWebTab(tabId))) {
      // The tab is a Chrome or extension page (the panel opened on the setup page, a new tab): Chrome lets no
      // debugger in there, so the first address goes in through the tabs API and the work goes on from the site.
      const url = webUrl(action0.url);
      if (!url) return { ok: false, error: "only http and https addresses open in the person's browser" };
      working(call.agent.name, tabId);
      await openPlain(tabId, url);
      await attach(tabId, call.agent);
      return { ok: true, ...(call.settle ? { look: await look(tabId) } : {}) };
    }
    await attach(tabId, call.agent);
    working(call.agent.name, tabId);
    if (call.op === "look") return { ok: true, look: await look(tabId) };
    if (call.op === "capture") return { ok: true, image: await capture(tabId) };
    if (call.op === "devtools") {
      return { ok: true, devtools: await devtools(tabId, { filter: call.filter, bodies: call.bodies }) };
    }
    if (call.op === "handoff") {
      // The person's turn on the page (a sign-in, a code): the tab comes to the front and waits for Continuar.
      await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
      const done = await confirmStep(
        tabId,
        call.agent.name,
        t("agentHandoff", [call.agent.name, call.message ?? ""]),
        t("agentContinue"),
        t("agentCantNow"),
      );
      working(call.agent.name, tabId);
      return { ok: true, done };
    }
    const action = call.action as TabAction;
    if (mode === "approve") {
      const label = await finalStep(tabId, action).catch(() => null);
      if (label !== null && !(await confirmStep(tabId, call.agent.name, t("agentConfirm", [call.agent.name, label])))) {
        working(call.agent.name, tabId);
        return {
          ok: false,
          code: "declined",
          error: `The person said no to "${label}" in their browser (Aprovar envios): it wasn't done. Don't try it again; ask them in the chat what to change.`,
        };
      }
      working(call.agent.name, tabId);
    }
    const out = await perform(tabId, action, call.settle === true);
    return { ok: true, ...(out ? { look: out } : {}) };
  }

  return {
    /** The person asked for something new: in "Automático" the next agent comes in again without an Allow. */
    personAsked() {
      stoppedByPerson = false;
    },
    get allowed() {
      return allowed;
    },
    get mode() {
      return mode;
    },
    setAnnotateState(tabId: number | null, count: number) {
      currentAnnotate = { tabId, count };
      postToWorker({ type: "annotate-state", tabId, count });
    },
    /** One call at a time: a plan's steps come in order, and two agents don't type over each other. */
    answer(call: AgentCall): Promise<CallReply> {
      const next = queue.then(() =>
        handle(call).catch((error: unknown) => ({
          ok: false as const,
          error: error instanceof Error ? error.message : String(error),
        })),
      );
      queue = next.catch(() => undefined);
      return next;
    },
    stop,
  };
}
