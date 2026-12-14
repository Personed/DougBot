import type { PubSub } from "@talos/adapters";
import { and, eq, isNull, schema } from "@talos/db";
import { getAgentCached } from "../agents";
import { ACCESS_COLUMNS, canTalkTo, type Speaker, speakerFor } from "../audience";
import { CONTACT_STEP_PROPS, MAX_PLAN_STEPS, wrapPage } from "../browser/tools";
import { BROWSER_SCOPE } from "../browser/types";
import { createLookScreen, hiddenData, hiddenResult, screenPageText } from "../hidden-instructions";
import type { Judge } from "../judge";
import { personBehindCall } from "../requester";
import {
  createLookMemory,
  createTargetCache,
  FRESH_LOOK_MS,
  findInPage,
  formatPlanReport,
  KNOWN_LOOK_MS,
  MAX_WAIT_MS,
  runPlan,
  type ScreenStep,
  type ScreenVerb,
  screenStepOf,
  type TargetCache,
} from "../screen";
import { createReadDeliveries, readAsDelta } from "../screen/read-delivery";
import type { JsonSchema } from "../tools/json-schema";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../tools/types";
import { contactForPlan, type VaultDeps } from "../vault";
import type { Navigator } from "../web-task";
import {
  callTab,
  type OpenSession,
  TAB_ACT_MS,
  TAB_ASK_MS,
  TAB_LOOK_MS,
  type TabCall,
  type TabDevtools,
  type TabLink,
  TabLinkError,
  type TabReply,
  tabLinkOf,
} from "./link";
import { dropOpenedSessions, OPEN_SESSIONS_MAX, offerOpenedSessions } from "./sessions";
import { observationOfTab, type PersonTabLink, personTabSurface } from "./surface";

export interface PersonBrowserDeps {
  pubsub?: PubSub;
  /** Targets in words, checks and finds (ADR 0054), as on the agent's own browser. */
  judge?: Judge;
  vision?: (orgId: string) => boolean;
  targets?: TargetCache;
  now?: () => number;
  /** The Vault (ADR 0144 §12): a `fill_contact` step fills a saved contact. Without it, those steps are refused. */
  vault?: VaultDeps;
  /**
   * The fast navigator with Jev (docs/adr/doug-0079-person-browser.md, addendum 2026-12-09): `person_browser_task`
   * does a whole task in the person's tab, offered while the navigator answers for the workspace. Absent: not offered.
   */
  navigator?: Navigator | null;
}

const TASK_MAX = 2000;

const VERBS: readonly ScreenVerb[] = [
  "open",
  "click",
  "double_click",
  "right_click",
  "fill",
  "type",
  "select",
  "check",
  "uncheck",
  "press",
  "scroll",
  "hover",
  "wait",
  "back",
  "read",
  "fill_contact",
];

const targetProp = {
  type: "string",
  description:
    "What to act on: its number from the page (`e7`) or plain words (`the Save button`, `the Email field`). For something that can't be undone (pay, delete, send), give its number.",
  maxLength: 500,
} as const;

const STEP_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    do: { type: "string", enum: [...VERBS] },
    target: targetProp,
    url: { type: "string", description: "`open`: the full address (https://…).", maxLength: 2048 },
    text: {
      type: "string",
      description:
        "`fill`: what to write. `type`: what to type where the focus is. `wait`: wait until this text shows.",
      maxLength: 10_000,
    },
    value: { type: "string", description: "`select`: the option's value or visible text.", maxLength: 1000 },
    key: { type: "string", description: "`press`: `Enter`, `Tab`, `Escape`, `Control+a`…", maxLength: 64 },
    ...CONTACT_STEP_PROPS,
    direction: { type: "string", enum: ["up", "down", "left", "right"] },
    pixels: { type: "integer", minimum: 50, maximum: 10_000 },
    until: { type: "string", description: "`wait`: until this is true on the page, in words.", maxLength: 500 },
    seconds: { type: "integer", minimum: 1, maximum: MAX_WAIT_MS / 1000, description: "`wait`: at most this long." },
    find: {
      type: "string",
      description: "`read`: what to get from the page: only the lines that answer it.",
      maxLength: 500,
    },
    expect: {
      type: "string",
      description: "After this step the page should show this. It is checked; the plan stops there when it isn't true.",
      maxLength: 500,
    },
  },
  required: ["do"],
  additionalProperties: false,
};

const NO_JUDGE: Judge = {
  name: "none",
  ask() {
    return Promise.reject(new Error("name it by its number from person_browser_read: this server can't match words"));
  },
};

/** What every description says: whose browser it is, and what that asks of the agent. */
const WHOSE =
  "The browser of the person you work for in this run, in their own Chrome beside their TALOS panel, signed in to their accounts. They see every step and can stop you at any time. When their message came from that panel, or they ask you to do something in their browser or on a site where they are signed in, this is the browser for the web work: open the site here (an `open` step navigates the tab beside their panel), read it, fill it, click it. Your own browser is only for background reading nobody asked to watch. Never pay, send something to other people, delete or publish there without their clear yes in this conversation first. Passwords are never typed: they sign in themselves. At a sign-in, a code, a captcha or anything only they can do, hand them the tab with person_browser_hand_over and go on when they tap Continuar.";

const MODE_APPROVE =
  "The person's panel is in \"Aprovar envios\": the step that can't be undone (a form's submit, send, pay, buy, delete, publish, Enter that sends a form) waits for their Aprovar in the panel, up to about three minutes. Plan the whole task anyway; if they say no, that step fails and says so: don't try it again, ask them in the chat.";
const MODE_AUTO =
  'The person\'s panel is in "Automático": your steps run without asking them, final clicks included, so still get their clear yes in this conversation before paying, sending to other people, deleting or publishing.';

/**
 * The person's own browser as tools (docs/adr/doug-0079-person-browser.md): `person_browser_read` and
 * `person_browser_do` (plans on the screen layer, ADR 0054), under `browser:use`. Offered only in a run a person is
 * behind, and only while that person's TALOS panel is open in their Chrome (`tabLinkOf`); the first call asks them
 * there ("Ana quer usar suas abas"), and Parar ends it. The page reaches the model only as untrusted content.
 */
export function createPersonBrowserToolSource(deps: PersonBrowserDeps): ToolSource {
  const pubsub = deps.pubsub;
  const judge = deps.judge ?? NO_JUDGE;
  const targets = deps.targets ?? createTargetCache();
  const now = deps.now ?? Date.now;
  const seen = createLookMemory(now);
  /** The page each run was last given by person_browser_read: a read again sends only what changed. */
  const delivered = createReadDeliveries(now);

  /** The person's tab for this call, asking them first when they haven't let agents act there yet. */
  async function linkFor(ctx: ToolContext): Promise<
    | {
        ok: true;
        link: PersonTabLink;
        key: string;
        handOver: (message: string) => Promise<Extract<TabReply, { ok: true }>>;
        openSessions: (sessions: OpenSession[]) => Promise<Extract<TabReply, { ok: true }>>;
        devtools: (filter: string | undefined, bodies: boolean) => Promise<Extract<TabReply, { ok: true }>>;
      }
    | { ok: false; text: string }
  > {
    if (!pubsub) return { ok: false, text: "The person's browser isn't available on this server." };
    const person = await personBehindCall(ctx);
    if (!person) {
      return { ok: false, text: "Nobody is behind this run, so there is no person's browser to use: use your own." };
    }
    let link: TabLink | null = await runTabLink(ctx, person);
    if (!link) {
      return {
        ok: false,
        text: "The person's TALOS panel isn't open in their Chrome now. Use your own browser, or ask them to open the panel (the TALOS button in Chrome's toolbar).",
      };
    }
    const agent = await getAgentCached(ctx.db, ctx.orgId, ctx.agentId);
    const who = { id: ctx.agentId, name: agent?.name ?? "Agent" };
    const call = (c: TabCall, timeoutMs: number) =>
      callTab(
        { db: ctx.db, pubsub },
        { orgId: ctx.orgId, userId: person, link: link as TabLink, call: c, timeoutMs, signal: ctx.signal },
      );
    if (!link.allowed) {
      try {
        const answer = await call({ agent: who, op: "ask" }, TAB_ASK_MS);
        if (answer.allowed !== true) throw new TabLinkError("refused", "refused");
      } catch (error) {
        if (error instanceof TabLinkError && error.code === "timeout") {
          return {
            ok: false,
            text: "You asked to use the person's browser and they didn't answer in two minutes. Say in the chat what you'd do there, and ask them to tap Permitir in the TALOS panel.",
          };
        }
        return {
          ok: false,
          text:
            error instanceof Error && error.message !== "refused"
              ? error.message
              : "The person didn't let you use their browser now. Do it another way, or ask them.",
        };
      }
      link = { ...link, allowed: true };
    }
    return {
      ok: true,
      // Per panel too: two sessions of one agent on two tabs never read each other's page as known (addendum 2026-12-11).
      key: `${ctx.orgId}:${person}:${ctx.agentId}:${link.linkId}`,
      handOver: (message) => call({ agent: who, op: "handoff", message }, TAB_ACT_MS),
      openSessions: (sessions) => call({ agent: who, op: "open_sessions", sessions }, TAB_ACT_MS),
      devtools: (filter, bodies) =>
        call({ agent: who, op: "devtools", ...(filter ? { filter } : {}), bodies }, TAB_LOOK_MS),
      link: {
        look: () => call({ agent: who, op: "look" }, TAB_LOOK_MS),
        act: (action, settle) => call({ agent: who, op: "act", action, settle }, TAB_ACT_MS),
        capture: () => call({ agent: who, op: "capture" }, TAB_LOOK_MS),
      },
    };
  }

  async function plan(ctx: ToolContext, steps: ScreenStep[]): Promise<ToolOutput> {
    const linked = await linkFor(ctx);
    if (!linked.ok) return { content: linked.text, isError: true };
    // Pages the plan looked at that hid instructions for agents (ADR 0117, addendum).
    const screened = createLookScreen();
    const report = await runPlan(
      {
        judge,
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        runId: ctx.runId,
        surface: personTabSurface({
          link: linked.link,
          onLook: (o) => {
            seen.remember(linked.key, o);
            screened.look(o);
          },
        }),
        cache: targets,
        scope: `person:${linked.key}`,
        signal: ctx.signal,
        last: seen.within(linked.key, FRESH_LOOK_MS),
        before: seen.within(linked.key, KNOWN_LOOK_MS),
        vision: deps.vision?.(ctx.orgId) === true,
        // A dialog in the person's own browser may be theirs ("Leave this page?"): never closed on a guess.
        dismiss: false,
        contact: (id) => contactForPlan(deps.vault, ctx, id),
        now,
      },
      steps,
    );
    // Somewhere else: the next read gives the whole page again.
    if (report.steps.some((s) => s.status === "done" && (s.step.do === "open" || s.step.do === "back")))
      delivered.forget(ctx.runId, linked.key);
    const f = formatPlanReport(report);
    const shown = f.screen ? screenPageText(report.after?.url, f.screen).text : null;
    const content = `${f.summary}${shown ? `\n${wrapPage(shown)}` : ""}`;
    const nothingDone = report.steps.every((s) => s.status !== "done" && !s.ran);
    return {
      content,
      ...(f.failed && nothingDone ? { isError: true } : {}),
      data: {
        personBrowser: true,
        ...hiddenData(screened.found),
        trail: report.steps
          .filter((s) => s.status !== "skipped")
          .map((s) => ({
            tool: `person_browser_${s.step.do === "fill_contact" ? "fill" : s.step.do}`,
            ...(s.status === "failed" && !s.ran ? { failed: true } : {}),
          })),
      },
    };
  }

  const taskTool: ToolDefinition = {
    name: "person_browser_task",
    description: `The default way to do web work in the person's own browser: write the whole task in words (the site, what to find, fill or click, what to bring back) and it is done there in one call, fast, each step found and checked on the page, and you get the answer. ${WHOSE} It stops at a sign-in, a code or a captcha and says so: hand the tab over with person_browser_hand_over, then call it again. Use person_browser_do only for a step you already know by its number, and person_browser_read to look. It never pays, deletes, publishes or sends anything unless your task says exactly that. When a form asks for the person's name, company, tax id, email, phone or address, look in vault_list (kind "contact") first and give that contact's id in \`contact\`.`,
    inputSchema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "The task in words, with everything it needs, in the person's language.",
          maxLength: TASK_MAX,
        },
        url: { type: "string", description: "Where to start (https://…), when you know it.", maxLength: 2048 },
        contact: {
          type: "string",
          description: "A Vault contact's id (from vault_list) whose details the task's forms are filled with.",
          maxLength: 64,
        },
      },
      required: ["task"],
      additionalProperties: false,
    },
    scope: BROWSER_SCOPE,
    readsOutside: true,
    describe: (input) => ({
      title: "Do a task in the person's browser",
      detail: String(input.task ?? "").slice(0, 600),
    }),
    execute: async (input, ctx) => {
      const navigator = deps.navigator;
      if (!navigator) return { content: "Use person_browser_do: this server has no navigator.", isError: true };
      const task = typeof input.task === "string" ? input.task.trim() : "";
      if (!task) return { content: "Write the task (`task`).", isError: true };
      if (task.length > TASK_MAX) return { content: `The task has at most ${TASK_MAX} characters.`, isError: true };
      const url = typeof input.url === "string" && input.url.trim() ? input.url.trim() : null;
      if (url && !/^https?:\/\//i.test(url)) return { content: "`url` is an http or https address.", isError: true };
      const contact = typeof input.contact === "string" && input.contact.trim() ? input.contact.trim() : null;
      const linked = await linkFor(ctx);
      if (!linked.ok) return { content: linked.text, isError: true };
      const out = await navigator.run(
        ctx,
        { task, url, contact },
        {
          surface: (onLook) =>
            personTabSurface({
              link: linked.link,
              onLook: (o) => {
                seen.remember(linked.key, o);
                onLook(o);
              },
            }),
          scope: `person:${linked.key}`,
          where: "the person's browser",
          // A dialog in the person's own browser may be theirs: never closed on a guess.
          dismiss: false,
        },
      );
      // The page moved under the task: the next read gives it whole.
      delivered.forget(ctx.runId, linked.key);
      return { ...out, data: { ...(out.data ?? {}), personBrowser: true } };
    },
  };

  /**
   * New sessions in new tabs (doug-0079, addendum 2026-12-11): several agents testing side by side, each in a tab of
   * its own colour. Only from a session the person typed in the panel, never from one an agent opened (no chains), at
   * most `OPEN_SESSIONS_MAX`, and only when the person taps Abrir on the card that lists them: Chrome opens a side
   * panel only on a click, and the tasks are the person's to approve, since the run may have read outside pages.
   */
  const openSessionsTool: ToolDefinition = {
    name: "person_browser_open_sessions",
    description: `Opens new sessions of the DougBot panel in new tabs of the person's Chrome, each one an agent working on its own task in its own tab, side by side with this one (for example the same test with two agents, or one site per tab). The panel shows the person a card with the tasks and opens them only when they tap Abrir; each new session starts with its task as their message. At most ${OPEN_SESSIONS_MAX}, all in one call: one card with every session they asked for. Sessions opened before, here or elsewhere, are not these: each time they ask, call it again. Use it only when they ask for work in parallel or in several tabs.`,
    inputSchema: {
      type: "object",
      properties: {
        sessions: {
          type: "array",
          minItems: 1,
          maxItems: OPEN_SESSIONS_MAX,
          items: {
            type: "object",
            properties: {
              task: {
                type: "string",
                description: "The whole task for that session, in the person's language, as they would type it.",
                maxLength: 2000,
              },
              url: { type: "string", description: "The page the new tab opens on (http or https)." },
              agent: {
                type: "string",
                description: "The @handle of the agent that does it; you when absent.",
                maxLength: 80,
              },
            },
            required: ["task"],
            additionalProperties: false,
          },
        },
      },
      required: ["sessions"],
      additionalProperties: false,
    },
    scope: BROWSER_SCOPE,
    sensitive: false,
    execute: async (input, ctx) => {
      const raw = Array.isArray(input.sessions) ? input.sessions.slice(0, OPEN_SESSIONS_MAX) : [];
      if (!raw.length) return { content: "Give at least one session with its `task`.", isError: true };
      if (!(await mayOpenSessions(ctx))) {
        return {
          content:
            "Sessions open only from a session the person typed in their DougBot panel, never from one an agent opened.",
          isError: true,
        };
      }
      const person = await personBehindCall(ctx);
      if (!person) return { content: "Nobody is behind this run.", isError: true };
      const self = await getAgentCached(ctx.db, ctx.orgId, ctx.agentId);
      const planned: Omit<OpenSession, "token">[] = [];
      let speaker: Speaker | undefined;
      for (const item of raw as Record<string, unknown>[]) {
        const task = typeof item.task === "string" ? item.task.trim().slice(0, 2000) : "";
        if (!task) return { content: "Every session needs its `task`.", isError: true };
        let url: string | undefined;
        if (typeof item.url === "string" && item.url.trim()) {
          try {
            const u = new URL(item.url.trim());
            if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("scheme");
            url = u.toString();
          } catch {
            return { content: `Not a web address: ${String(item.url).slice(0, 200)}`, isError: true };
          }
        }
        const handle = typeof item.agent === "string" ? item.agent.trim().replace(/^@/, "") : "";
        let agent = { id: ctx.agentId, name: self?.name ?? "Agent" };
        if (handle) {
          const [found] = await ctx.db
            .select({ ...ACCESS_COLUMNS, id: schema.agents.id, name: schema.agents.name })
            .from(schema.agents)
            .where(
              and(
                eq(schema.agents.orgId, ctx.orgId),
                eq(schema.agents.handle, handle.toLowerCase()),
                isNull(schema.agents.archivedAt),
              ),
            )
            .limit(1);
          // The person talks to it in that session, so it must be one they may talk to (ADR 0085): else it is no agent.
          speaker ??= await speakerFor(ctx.db, ctx.orgId, person);
          if (!found || !canTalkTo(found, person, speaker)) {
            return { content: `No agent @${handle} in this workspace.`, isError: true };
          }
          agent = { id: found.id, name: found.name };
        }
        planned.push({ task, ...(url ? { url } : {}), agent });
      }
      const linked = await linkFor(ctx);
      if (!linked.ok) return { content: linked.text, isError: true };
      const tokens = await offerOpenedSessions(ctx.db, {
        orgId: ctx.orgId,
        userId: person,
        agentId: ctx.agentId,
        runId: ctx.runId,
        count: planned.length,
      });
      let reply: Extract<TabReply, { ok: true }>;
      try {
        reply = await linked.openSessions(planned.map((p, i) => ({ ...p, token: tokens[i] as string })));
      } catch (error) {
        await dropOpenedSessions(ctx.db, { orgId: ctx.orgId, userId: person, tokens });
        if (error instanceof TabLinkError && error.code === "timeout") {
          return { content: "They didn't tap Abrir in three minutes. Ask in the chat if they still want them." };
        }
        return { content: error instanceof Error ? error.message : String(error), isError: true };
      }
      // The panel says which sessions it opened, by their place in the list (older panels say only how many).
      const openedAt = reply.openedAt
        ? reply.openedAt.filter((i) => i < planned.length)
        : planned.map((_, i) => i).slice(0, reply.opened ?? 0);
      const opened = openedAt.length;
      await dropOpenedSessions(ctx.db, {
        orgId: ctx.orgId,
        userId: person,
        tokens: tokens.filter((_, i) => !openedAt.includes(i)),
      });
      if (opened === 0) return { content: "They said not now: no tab was opened. Go on here, or ask them." };
      return {
        content: `Opened ${opened} new session${opened === 1 ? "" : "s"} in new tabs, each with its own colour; each agent works there on its own and answers in that session. Don't do their tasks here.`,
        // What it delivered, for proof on delivery (doug-0040): each session started, its agent and its task.
        data: {
          sessionsOpened: openedAt
            .map((i) => planned[i] as (typeof planned)[number])
            .map((p) => ({ agent: p.agent.name, task: p.task.slice(0, 200) })),
        },
      };
    },
  };

  const definitions: ToolDefinition[] = [
    {
      name: "person_browser_read",
      description: `Reads the page in the person's own browser: the tab you work in there, or the one in front of them when you haven't opened one. ${WHOSE} Each button, field and link has a number (\`e7\`). To get one thing, say it in \`find\`.`,
      inputSchema: {
        type: "object",
        properties: {
          find: { type: "string", description: "What you're looking for (`the order total`).", maxLength: 500 },
          full: {
            type: "boolean",
            description:
              "The whole page, even when you read it before (a second read of the same page otherwise sends only what changed), and all of it even with `find`.",
          },
        },
        additionalProperties: false,
      },
      scope: BROWSER_SCOPE,
      readsOutside: true,
      execute: async (input, ctx) => {
        const linked = await linkFor(ctx);
        if (!linked.ok) return { content: linked.text, isError: true };
        let look: Awaited<ReturnType<PersonTabLink["look"]>>;
        try {
          look = await linked.link.look();
        } catch (error) {
          return { content: error instanceof Error ? error.message : String(error), isError: true };
        }
        if (!look.look) return { content: "The person's browser didn't return the page.", isError: true };
        const page = observationOfTab(look.look);
        seen.remember(linked.key, page);
        const read = screenPageText(look.look.url, `${look.look.title ?? ""}\n${look.look.snapshot}`);
        const hidden = hiddenResult([read.report]);
        const question = typeof input.find === "string" ? input.find.trim() : "";
        // Asked for the whole page, it gets the whole page: a `find` beside it only narrowed it to the wrong lines.
        if (question && deps.judge && input.full !== true) {
          const found = await findInPage({
            judge,
            orgId: ctx.orgId,
            agentId: ctx.agentId,
            runId: ctx.runId,
            question,
            observation: page,
          }).catch(() => null);
          if (found && found.answered !== "no") {
            return { content: wrapPage(screenPageText(look.look.url, found.text).text), ...hidden };
          }
          if (found) {
            return { content: `Nothing on the page answers "${question}". Read it whole (no \`find\`).`, ...hidden };
          }
        }
        const head = `Now in ${look.look.url ?? "a page"}${look.look.title ? ` — ${look.look.title}` : ""}`;
        const snapshot = screenPageText(look.look.url, look.look.snapshot.trim()).text;
        // Read again: only what changed since this run was given the page, when that is shorter.
        const delta = readAsDelta({
          page,
          fullText: snapshot,
          before: delivered.last(ctx.runId, linked.key),
          full: input.full === true,
          narrowed: false,
        });
        delivered.remember(ctx.runId, linked.key, page);
        if (delta) {
          const changed = screenPageText(look.look.url, delta.body);
          return {
            content: `${delta.lead}\n${wrapPage(`${head}\n${changed.text}`)}`,
            ...hiddenResult([read.report, changed.report]),
          };
        }
        return { content: wrapPage(`${head}\n${snapshot || "(the page is empty)"}`), ...hidden };
      },
    },
    {
      name: "person_browser_devtools",
      description: `Reads what the DevTools of the person's tab shows since you began to work in it: console errors and warnings, uncaught exceptions, and the page's requests (method, address, status, time, failure). With \`bodies\`, also what the newest API calls sent and got back (JSON and text, cut, secrets masked). For testing what happens behind the page: after an action, look for a server error, a failed or slow request, a wrong value in an answer, an exception. ${WHOSE}`,
      inputSchema: {
        type: "object",
        properties: {
          filter: {
            type: "string",
            description: "Only requests and console lines containing this (`/api/cart`, `checkout`).",
            maxLength: 200,
          },
          bodies: { type: "boolean", description: "Also the answers of the newest API calls (and what they sent)." },
          errors_only: {
            type: "boolean",
            description: "Only console errors and requests that failed or answered 4xx or 5xx.",
          },
        },
        additionalProperties: false,
      },
      scope: BROWSER_SCOPE,
      readsOutside: true,
      execute: async (input, ctx) => {
        const linked = await linkFor(ctx);
        if (!linked.ok) return { content: linked.text, isError: true };
        const filter = typeof input.filter === "string" && input.filter.trim() ? input.filter.trim() : undefined;
        let reply: Extract<TabReply, { ok: true }>;
        try {
          reply = await linked.devtools(filter, input.bodies === true);
        } catch (error) {
          return { content: error instanceof Error ? error.message : String(error), isError: true };
        }
        if (!reply.devtools) {
          return {
            content: "The person's TALOS panel is older and can't read the tab's DevTools: ask them to update it.",
            isError: true,
          };
        }
        const text = devtoolsText(reply.devtools, input.errors_only === true);
        const read = screenPageText(null, text);
        return { content: wrapPage(read.text), ...hiddenResult([read.report]) };
      },
    },
    {
      name: "person_browser_hand_over",
      description: `Hands the tab in the person's own browser to them for what only they can do there: sign in, type a code they got, solve a captcha, pick a file, confirm a payment in their bank's app. Their panel and the page show your \`message\` with Continuar; this waits until they tap it (up to about three minutes) and then you go on, reading the page again first. ${WHOSE}`,
      inputSchema: {
        type: "object",
        properties: {
          message: {
            type: "string",
            description:
              "What they should do, in their language and in one short sentence (`Entre na sua conta e toque em Continuar`).",
            maxLength: 300,
          },
        },
        required: ["message"],
        additionalProperties: false,
      },
      scope: BROWSER_SCOPE,
      readsOutside: true,
      execute: async (input, ctx) => {
        const message = typeof input.message === "string" ? input.message.trim().slice(0, 300) : "";
        if (!message) return { content: "Say in `message` what they should do.", isError: true };
        const linked = await linkFor(ctx);
        if (!linked.ok) return { content: linked.text, isError: true };
        let reply: Extract<TabReply, { ok: true }>;
        try {
          reply = await linked.handOver(message);
        } catch (error) {
          if (error instanceof TabLinkError && error.code === "timeout") {
            return {
              content:
                "They haven't tapped Continuar in three minutes. Say in the chat what's waiting for them there, and go on when they answer.",
            };
          }
          return { content: error instanceof Error ? error.message : String(error), isError: true };
        }
        if (reply.done === false) {
          return { content: "They said they can't do it now. Ask them in the chat how to go on, without that step." };
        }
        delivered.forget(ctx.runId, linked.key);
        return {
          content:
            "They tapped Continuar: the tab is yours again. Read the page before the next step, it may have changed.",
        };
      },
    },
    openSessionsTool,
    {
      name: "person_browser_do",
      description: `Does steps in the person's own browser in one go (open, fill, click, wait), checking each one. ${WHOSE} An \`open\` step navigates the tab beside their panel, the one they are looking at. Name each target in words or by its number; give \`expect\` on steps whose result matters. Each step waits for the page to settle and the answer says what changed. A form that asks for a name, company, tax id, email, phone or address: look in vault_list (kind "contact") first, fill it with one \`fill_contact\` step, and ask the person only for what it says is missing.`,
      inputSchema: {
        type: "object",
        properties: { steps: { type: "array", minItems: 1, maxItems: MAX_PLAN_STEPS, items: STEP_SCHEMA } },
        required: ["steps"],
        additionalProperties: false,
      },
      scope: BROWSER_SCOPE,
      readsOutside: true,
      execute: async (input, ctx) => {
        const raw = Array.isArray(input.steps) ? input.steps : [];
        const steps = raw.map((s) => screenStepOf(s, VERBS));
        if (steps.length === 0 || steps.some((s) => s === null)) {
          return { content: "Give `steps`, each with a known `do`.", isError: true };
        }
        return plan(ctx, steps as ScreenStep[]);
      },
    },
  ];

  return {
    name: "person_browser",
    async tools(ctx) {
      if (!pubsub) return [];
      const person = await personBehindCall(ctx).catch(() => null);
      if (!person) return [];
      const link = await runTabLink(ctx, person);
      if (!link) return [];
      // The person's mode, said where the agent plans: a final click waits for their yes, or doesn't.
      const note = link.mode === "auto" ? MODE_AUTO : MODE_APPROVE;
      // The navigator with Jev is the default way in, offered while it answers for the workspace (its key or wallet).
      const navigator = deps.navigator;
      // Only on "Doug Automático", the panel's default: a model the person picked there drives with its own steps.
      const task =
        link.driver !== "agent" && navigator && (await navigator.ready(ctx.orgId).catch(() => false)) ? [taskTool] : [];
      const offers = (await mayOpenSessions(ctx).catch(() => false))
        ? definitions
        : definitions.filter((t) => t !== openSessionsTool);
      return [...task, ...offers].map((t) =>
        t.name === "person_browser_do" || t.name === "person_browser_task"
          ? { ...t, description: `${t.description} ${note}` }
          : t,
      );
    },
  };
}

/** The tab's DevTools as lines an agent reads (doug-0079, addendum 2026-12-09): errors first in their own section. */
export function devtoolsText(d: TabDevtools, errorsOnly: boolean): string {
  const bad = (r: TabDevtools["requests"][number]) => Boolean(r.failed) || (r.status !== null && r.status >= 400);
  const consoleLines = d.console.filter((c) => !errorsOnly || c.level === "error");
  const requests = d.requests.filter((r) => !errorsOnly || bad(r));
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
  const lines = [`Watched for ${secs(d.watchedMs)} (nothing before the agent began to work in this tab).`];
  lines.push(`\nConsole (${consoleLines.length}${errorsOnly ? " errors" : " errors and warnings"}):`);
  if (!consoleLines.length) lines.push("  none");
  for (const c of consoleLines)
    lines.push(`  [${c.level}] +${secs(c.at)} ${c.text}${c.source ? `  (${c.source})` : ""}`);
  const failing = requests.filter(bad);
  lines.push(`\nRequests (${requests.length}, ${failing.length} failed or 4xx/5xx):`);
  if (!requests.length) lines.push("  none");
  for (const r of requests) {
    const state = r.failed ? `FAILED ${r.failed}` : r.status === null ? "pending" : String(r.status);
    const size = r.bytes !== undefined ? ` ${r.bytes} B` : "";
    lines.push(`  ${r.method} ${state} ${r.ms !== undefined ? `${r.ms}ms` : ""}${size} [${r.type}] ${r.url}`);
    if (r.sent) lines.push(`    sent: ${r.sent}`);
    if (r.body) lines.push(`    answer: ${r.body}`);
  }
  return lines.join("\n");
}

/**
 * The panel this run belongs to (docs/adr/doug-0079-person-browser.md, addendum 2026-12-11): a message typed in a panel
 * carries that panel's link (`meta.tabLink`), and the run acts only in its tab, so two sessions on two tabs never
 * act in each other's. A message from elsewhere (the app, a phone) takes the panel focused last.
 */
async function runTabLink(ctx: ToolContext, person: string): Promise<TabLink | null> {
  const [trigger] = await ctx.db
    .select({ meta: schema.messages.meta })
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, ctx.orgId), eq(schema.messages.id, ctx.triggerMessageId)))
    .limit(1)
    .catch(() => []);
  const tabLink = (trigger?.meta as Record<string, unknown> | null | undefined)?.tabLink;
  return tabLinkOf(ctx.db, ctx.orgId, person, Date.now(), typeof tabLink === "string" ? tabLink : undefined);
}

/**
 * Whether this run may open sessions in new tabs: its message was typed in a panel session (`meta.panelSession` on its
 * thread's root, `meta.tabLink` on the trigger), and that session wasn't opened by an agent.
 */
async function mayOpenSessions(ctx: ToolContext): Promise<boolean> {
  const rows = await ctx.db
    .select({ id: schema.messages.id, meta: schema.messages.meta, threadId: schema.messages.threadId })
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, ctx.orgId), eq(schema.messages.id, ctx.triggerMessageId)))
    .limit(1);
  const trigger = rows[0];
  const meta = trigger?.meta as Record<string, unknown> | null | undefined;
  if (!trigger || meta?.fromBrowser !== true || typeof meta.tabLink !== "string") return false;
  const rootId = trigger.threadId ?? trigger.id;
  const [root] = await ctx.db
    .select({ meta: schema.messages.meta })
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, ctx.orgId), eq(schema.messages.id, rootId)))
    .limit(1);
  const rootMeta = root?.meta as Record<string, unknown> | null | undefined;
  return rootMeta?.panelSession === true && !rootMeta.openedBy;
}
