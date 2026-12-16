import { orgHasAi } from "./ai-status";
import type { JevKey, JevKeySource } from "./jev-key";
import type { JobDeps } from "./job-handlers";
import { platformCapReached } from "./limits";
import { outOfOfficeIds } from "./out-of-office";
import type { JobHandlers } from "./outbox";
import { PermanentJobError } from "./outbox";
import { createLlmRouterStrategy, DEFAULT_ROUTER_POLICY, type RouterDeps, smallModelFor } from "./router";
import { createJevRouterStrategy, routeChain } from "./router-jev";
import { createPlanRouterStrategy } from "./router-plan";
import { isAgentesCloud } from "./telemetry";

export type { JobDeps } from "./job-handlers";

/**
 * The router of messages nobody mentioned (`message.posted`, and "Responder agora" routing one again): the
 * chain of ADR 0074 (Jev when configured, the organization's small model, the author's own plan where it is
 * on, then rules in `routeMessage`), with the organization's AI checked first. Null when routing is off.
 */
export function messageRouter(deps: JobDeps): RouterDeps | null {
  const router = deps.router;
  if (!router?.enabled) return null;
  const perProvider = { anthropic: router.model, ...router.cheapModels };
  const smallModel = (orgId: string) => smallModelFor(deps, orgId, perProvider);
  const jev = router.jev;
  const plans = router.plans && !isAgentesCloud(router.plans.publicUrl) ? router.plans.hub : null;
  const steps = [
    ...(jev
      ? [
          createJevRouterStrategy({
            key: jev.key,
            timeoutMs: jev.timeoutMs,
            fetch: jev.fetch,
            baseURL: jev.baseURL,
            recordUsage: async (u) => {
              await deps.gateway.recordExternalUsage({
                orgId: u.orgId,
                kind: "router",
                provider: "typesafe",
                model: u.model,
                inputTokens: u.inputTokens,
                outputTokens: u.outputTokens,
                costNanoUsd: u.costNanoUsd,
                ...(u.billedTo ? { billedTo: u.billedTo } : {}),
              });
            },
          }),
        ]
      : []),
    router.strategy ?? createLlmRouterStrategy({ gateway: deps.gateway, resolveModel: smallModel }),
    ...(plans ? [createPlanRouterStrategy({ db: deps.db, hub: plans, pubsub: deps.pubsub })] : []),
  ];
  return {
    db: deps.db,
    strategy: routeChain(steps, { onTiming: deps.onTiming }),
    policy: {
      ...DEFAULT_ROUTER_POLICY,
      minScore: router.minScore ?? DEFAULT_ROUTER_POLICY.minScore,
      maxHops: deps.maxHops,
    },
    hasAi: (orgId) => orgHasAi({ db: deps.db, gateway: deps.gateway, machines: deps.machines }, orgId),
    ai: { gateway: deps.gateway, machines: deps.machines ?? null },
    outOfOffice: (orgId, ids) => outOfOfficeIds(deps.db, orgId, ids),
    routing: { jev: (orgId) => jevPicks(jev?.key, orgId), smallModel, plans },
    quietMs: router.quietMs,
    quietByTyping: router.quietByTyping,
    pubsub: deps.pubsub,
    // Jev bills the platform: past the workspace's platform AI for the month, only @mentions start agents, unless its
    // Doug Wallet pays its Jev from there (docs/adr/doug-0135-doug-wallet.md §8.4).
    ...(jev
      ? {
          platformCapReached: async (orgId: string) =>
            (await platformCapReached(deps.db, orgId)) && !(await paysPastCap(jev.key, orgId)),
        }
      : {}),
  };
}

/**
 * Whether Jev picks for the workspace now: a key its owner sees working (a limit, an outage or a slow answer don't
 * count), else its Doug Wallet paying it (docs/adr/doug-0135-doug-wallet.md §8.4).
 */
async function jevPicks(key: JevKeySource | undefined, orgId: string): Promise<boolean> {
  if (!key) return false;
  if (typeof key === "string") return true;
  if (!("view" in key)) return (await key.key()) !== null;
  const view = await (key as JevKey).view();
  if (view.source !== null) return view.state === "ok";
  return key.forOrg ? (await key.forOrg(orgId).way()) !== null : false;
}

/** Whether the workspace's Jev is still paid past its platform cap (`JevKey.paysPastCap`). */
const paysPastCap = (key: JevKeySource, orgId: string) =>
  typeof key !== "string" && "paysPastCap" in key ? (key as JevKey).paysPastCap(orgId) : Promise.resolve(false);

/**
 * Every outbox job kind the core knows. The implementation is loaded on the first job a process runs: booting the
 * API doesn't parse the executor, the connectors and every delivery path only to listen for work.
 */
export function createJobHandlers(deps: JobDeps): JobHandlers {
  let loading: Promise<JobHandlers> | null = null;
  const load = () => {
    loading ??= import("./job-handlers").then((m) => m.createJobHandlers(deps));
    return loading;
  };
  const lazy = async (
    kind: string,
    job: Parameters<JobHandlers[string]>[0],
    ctx: Parameters<JobHandlers[string]>[1],
  ) => {
    const handlers = await load();
    const handler = handlers[kind];
    if (!handler) throw new PermanentJobError(`no handler for job kind ${kind}`);
    await handler(job, ctx);
  };
  // Keep every kind enumerable without parsing the executor and every delivery path at API boot: tests and the
  // apps may copy this object, and a copy must still route each kind through the lazy loader.
  const laneKeys = [
    "autonomy.later",
    "message.posted",
    "message.route_released",
    "agent_run.execute",
    "agent_inbox.deliver",
    "mention.report_once",
    "stretch.paused",
    "poll.close",
    "catch_up.check",
    "agent.follow_up",
    "agent_work.check_in",
    "agent_work.follow_up",
    "secret.activate",
    "secret.discard",
    "search.index",
    "search.reindex",
    "context.reflect",
    "session.compact",
    "agents.learned",
    "cli_session.review",
    "memory.review",
    "context.learn",
    "threads.assess",
    "context.summarize_ahead",
    "context.feedback",
    "routine.run",
    "whatsapp.agent_reply",
    "whatsapp.ask_member",
    "whatsapp.link_confirm",
    "whatsapp.group_autopilot",
    "review_round.notify",
    "video_review.light",
    "design_review.deliver",
    "editor_delivery.send",
    "editor_delivery.final",
    "voice.transcribe",
    "storage.migrate",
    "storyboard.render",
    "org.files.purge",
    "user.files.purge",
    "channel.delete",
    "org.delete",
    "org.reset",
    "account.delete",
    "email.send",
    "team.hello",
    "doug_team.skills",
    "feedback.send",
    "feedback.file.purge",
    "plan.waiting",
    "portal.notify",
    "agent.plan_opened",
    "agent.plan_lent",
    "waitlist.contact",
    "partner_waitlist.contact",
    "account.contact",
    "machine.task_done",
    "mission.sync_files",
    "mission.check_done",
    "mission.keep_going",
    "machine.access_decided",
    "connection.requests_check",
    "connection.request_expired",
    "device.wait_expired",
    "machine.tasks_offline",
    "machine.task_start_check",
    "join_request.file",
    "agents.media",
    "team_week.post",
    "team_day.post",
    "usage.person_limit",
    "usage.cap_reached",
    "notifications.message",
    "browser.handoff_remind",
    "push.send",
    "skills.update",
    "marketplace.sync_listing",
    "marketplace.feed_submit",
    "connector.forget_accounts",
    "vault.sync",
    "context.consolidate",
    "approvals_digest.post",
    "live.checkpoint",
    "live.compact",
    "right_hand.decide",
    "right_hand.first_task",
    "right_hand.task_check",
    "right_hand.task_end",
    "right_hand.welcome",
    "team_watch.check",
    "ops.autonomy_report",
    "github_app.event",
  ];
  const target = Object.fromEntries(laneKeys.map((kind) => [kind, lazy.bind(null, kind)])) as JobHandlers;
  return new Proxy(target, {
    get(target, kind) {
      if (kind === "then" || typeof kind !== "string") return undefined;
      return target[kind] ?? lazy.bind(null, kind);
    },
  });
}

/** The message opens by addressing `handle` ("@ada …", after any other leading mentions). */
export function opensWith(body: string, handle: string): boolean {
  const lead = /^\s*((?:@[\w.-]+[\s,]*)+)/.exec(body)?.[1] ?? "";
  return (lead.match(/@([\w.-]+)/g) ?? []).some((m) => m.slice(1).toLowerCase() === handle.toLowerCase());
}
