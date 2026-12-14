import type { ChatPrefs } from "../lib/chat-look";
import { humanCheckHeaders } from "../lib/human-check";
import { withoutTrailingSlashes } from "../lib/server";
import { getRealtimeSeedHooks } from "../realtime/seed-hooks";
import type { HttpApi } from "./client";
import {
  ApiError,
  ASK_AGAIN_MS,
  createFileRequester,
  createRequester,
  enc,
  type Requester,
  type TransportOptions,
} from "./http";
import type { createFeatureApis } from "./http-client-features";
import type {
  ActiveRun,
  Agent,
  AgentBrain,
  AgentChannel,
  AgentDetail,
  AgentStatus,
  AgentStyle,
  AgentUsage,
  AiStatus,
  AppNotification,
  AuthConfig,
  BillingPlansResponse,
  Channel,
  ChannelCategory,
  ChannelMember,
  Credential,
  DeviceAccount,
  DirectMessage,
  DmRead,
  FormerAgent,
  Health,
  Instance,
  InvitationPreview,
  InvitationState,
  LegalFacts,
  Me,
  Member,
  Message,
  MessageCards,
  Model,
  NotificationCount,
  NotificationPage,
  OpenConsult,
  Organization,
  Person,
  PixPaymentOrder,
  RosterMember,
  ServerTelemetry,
  ServerUpdate,
  SidebarView,
  SignInOptions,
  StartChoice,
  SubscriptionPlan,
  ThreadFilters,
  ThreadInfo,
  ThreadPage,
  WaitingList,
  WorkspaceBoot,
  WorkspaceLimits,
  WorkspaceSubscription,
  YouTubeVideo,
} from "./types";

const org = (orgId: string) => `/api/app/organizations/${enc(orgId)}`;

export const HEALTH_PATH = "/api/health";

const threadQuery = (f: Partial<ThreadFilters>) => ({
  tab: f.tab,
  channelId: f.channelId,
  agentId: f.agentId,
  needsYou: f.needsYou ? "true" : undefined,
  mine: f.mine ? "true" : undefined,
  q: f.q?.trim() || undefined,
  cursor: f.cursor,
  limit: f.limit,
});

export interface FeatureApiDeps {
  request: Requester;
  files: ReturnType<typeof createFileRequester>;
  base: string;
  nullOn: <T>(status: number, run: () => Promise<T>) => Promise<T | null>;
  fetch?: TransportOptions["fetch"];
}

type FeatureApis = ReturnType<typeof createFeatureApis>;
type MethodMap = Record<string, (...args: unknown[]) => unknown>;

function lazyNamespace<K extends keyof FeatureApis & keyof HttpApi>(
  load: () => Promise<FeatureApis>,
  name: K,
  sync?: Partial<NonNullable<HttpApi[K]>>,
): HttpApi[K] {
  const cache = new Map<string | symbol, unknown>();
  return new Proxy((sync ?? {}) as object, {
    get(target, prop, receiver) {
      if (Reflect.has(target, prop)) return Reflect.get(target, prop, receiver);
      if (typeof prop !== "string") return undefined;
      let fn = cache.get(prop);
      if (!fn) {
        fn = (...args: unknown[]) =>
          load().then((all) => {
            const ns = all[name] as MethodMap;
            const impl = ns?.[prop];
            if (typeof impl !== "function") throw new TypeError(`Unknown API method ${String(name)}.${prop}`);
            return impl(...args);
          });
        cache.set(prop, fn);
      }
      return fn;
    },
  }) as unknown as HttpApi[K];
}

/**
 * The real backend: `/api/health` and `/api/app/*` (apps/server/src/routes/app).
 * Core/boot namespaces and methods stay eager while non-boot namespaces/methods load on demand.
 */
export function createHttpApi(options: TransportOptions = {}): HttpApi {
  const request = createRequester(options);
  const files = createFileRequester(options);
  const base = withoutTrailingSlashes(options.baseUrl ?? "");
  const nullOn = async <T>(status: number, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ApiError && error.status === status) return null;
      throw error;
    }
  };
  let featuresPromise: Promise<FeatureApis> | null = null;
  const loadFeatures = () => {
    featuresPromise ??= import("./http-client-features").then((m) =>
      m.createFeatureApis({ request, files, base, nullOn, fetch: options.fetch }),
    );
    return featuresPromise;
  };

  return {
    system: lazyNamespace(loadFeatures, "system", {
      health: async () => {
        try {
          return await request<Health>(HEALTH_PATH);
        } catch (error) {
          // 503 still carries the edition; anything else: assume Cloud.
          if (error instanceof ApiError) return { status: "degraded", version: "", edition: "cloud" };
          throw error;
        }
      },
      instance: () => request<Instance>("/api/instance"),
      legal: () => request<LegalFacts>("/api/app/legal"),
      telemetry: () => nullOn(404, () => request<ServerTelemetry>("/api/app/telemetry")),
      reportVitals: (report) => request<void>("/api/app/client-vitals", { method: "POST", json: report }),
      serverUpdate: () => nullOn(404, () => request<ServerUpdate>("/api/app/server-update")),
    }),
    account: lazyNamespace(loadFeatures, "account", {
      authConfig: () => request<AuthConfig>("/api/app/auth-config"),
      signInOptions: (input, humanCheck) =>
        request<SignInOptions>("/api/app/sign-in-options", { json: input, headers: humanCheckHeaders(humanCheck) }),
      me: () => nullOn(401, () => request<Me>("/api/app/me", { askAgainAfterMs: ASK_AGAIN_MS })),
      unread: () =>
        nullOn(401, () =>
          request<{ organizations: { orgId: string; unread: number; waiting: number }[] }>("/api/app/me/unread"),
        ),
      deviceAccounts: async () =>
        (await nullOn(404, () => request<{ accounts: DeviceAccount[] }>("/api/app/device-accounts")))?.accounts ?? [],
      switchDeviceAccount: (userId) =>
        request<void>("/api/app/device-accounts/switch", { method: "POST", json: { userId } }),
      signOutDeviceAccount: (userId) =>
        request<{ signedIn: boolean }>("/api/app/device-accounts/sign-out", {
          method: "POST",
          json: userId ? { userId } : {},
        }),
      updateMe: (input) => request<void>("/api/app/me", { method: "PATCH", json: input }),
      setWorkArea: (area) => request<void>("/api/app/me/work-area", { method: "PUT", json: { area } }),
    }),
    push: lazyNamespace(loadFeatures, "push", {
      webKey: async () =>
        (await nullOn(404, () => request<{ publicKey: string }>("/api/app/push/web")))?.publicKey ?? null,
      register: (input) => request<void>("/api/app/push/devices", { json: input }),
      unregister: (token) => request<void>("/api/app/push/devices/forget", { json: { token } }),
      stale: async (ids) => (await request<{ stale: string[] }>("/api/app/push/stale", { json: { ids } })).stale,
    }),
    orgs: lazyNamespace(loadFeatures, "orgs", {
      get: (orgId) => request<Organization>(org(orgId)),
      boot: (orgId, parts) =>
        request<WorkspaceBoot>(`${org(orgId)}/boot`, {
          query: parts?.length ? { parts: parts.join(",") } : undefined,
          askAgainAfterMs: ASK_AGAIN_MS,
        }),
      members: async (orgId) => (await request<{ members: Member[] }>(`${org(orgId)}/members`)).members,
      people: async (orgId) => (await request<{ people: Person[] }>(`${org(orgId)}/people`)).people,
      limits: (orgId) => request<WorkspaceLimits>(`${org(orgId)}/limits`),
      sidebarView: async (orgId) => (await request<{ view: SidebarView }>(`${org(orgId)}/me/sidebar/view`)).view,
      setSidebarView: async (orgId, view) =>
        (await request<{ view: SidebarView }>(`${org(orgId)}/me/sidebar/view`, { method: "PUT", json: { view } })).view,
      updateMe: (orgId, input) => request<Person>(`${org(orgId)}/me`, { method: "PATCH", json: input }),
      setStatus: (orgId, input) => request<Person>(`${org(orgId)}/me/status`, { method: "PUT", json: input }),
      setStart: (orgId, input) => request<StartChoice>(`${org(orgId)}/me/start`, { method: "PUT", json: input }),
      setShowActivity: async (orgId, show) =>
        (await request<{ show: boolean }>(`${org(orgId)}/me/activity`, { method: "PUT", json: { show } })).show,
      setAgentStyle: async (orgId, style) =>
        (await request<{ style: AgentStyle }>(`${org(orgId)}/me/agent-style`, { method: "PUT", json: { style } }))
          .style,
      setChatPrefs: (orgId, patch) => request<ChatPrefs>(`${org(orgId)}/me/chat`, { method: "PUT", json: patch }),
      previewInvitation: (token) => nullOn(404, () => request<InvitationPreview>(`/api/app/invitations/${enc(token)}`)),
      invitationState: (token) =>
        nullOn(404, () => request<InvitationState>(`/api/app/invitations/${enc(token)}/state`)),
      acceptInvitation: (token, mail) =>
        request<{ orgId: string }>(
          `/api/app/invitations/${enc(token)}/accept${mail ? `?${new URLSearchParams({ mail })}` : ""}`,
          { json: {} },
        ),
      billingLink: (orgId, from, returnTo, plan) =>
        request<{ url: string; expiresAt: string }>(`${org(orgId)}/billing-link`, {
          json: { from, returnTo, ...(plan ? { plan } : {}) },
        }),
      billingPlans: () => request<BillingPlansResponse>("/api/billing/plans"),
      pixCheckout: (orgId: string, planType: SubscriptionPlan) =>
        request<PixPaymentOrder>("/api/billing/checkout", { json: { orgId, planType } }),
      pixOrder: (orderId: string) =>
        request<{ order: PixPaymentOrder; subscription: WorkspaceSubscription | null }>(
          `/api/billing/orders/${enc(orderId)}`,
        ),
      subscription: (orgId: string) =>
        request<{ subscription: WorkspaceSubscription | null }>(`/api/billing/subscriptions/${enc(orgId)}`),
      peopleUsageCsvUrl: (orgId, period = {}) => {
        const qs = new URLSearchParams(Object.entries(period).filter((e): e is [string, string] => !!e[1]));
        return `${base}${org(orgId)}/usage/people.csv${qs.size ? `?${qs}` : ""}`;
      },
      auditExportUrl: (orgId, query = {}) => {
        const qs = new URLSearchParams();
        const put = (k: string, v: string | undefined) => {
          if (v) qs.set(k, v);
        };
        put("format", query.format);
        put("actorType", query.actorType);
        put("actorId", query.actorId);
        put("via", query.via);
        put("outcome", query.outcome?.length ? query.outcome.join(",") : undefined);
        put("waiting", query.waiting ? "true" : undefined);
        put("kind", query.kind);
        put("q", query.q?.trim() || undefined);
        put("from", query.from);
        put("to", query.to);
        put("guardrailsOnly", query.guardrailsOnly ? "true" : undefined);
        return `${base}${org(orgId)}/audit/export${qs.size ? `?${qs}` : ""}`;
      },
      auditEvidencePackUrl: (orgId, { from, to, locale }) => {
        const qs = new URLSearchParams({ from, to, ...(locale ? { locale } : {}) });
        return `${base}${org(orgId)}/audit/evidence-pack?${qs}`;
      },
    }),
    agents: lazyNamespace(loadFeatures, "agents", {
      list: async (orgId) => (await request<{ agents: Agent[] }>(`${org(orgId)}/agents`)).agents,
      former: async (orgId) => (await request<{ agents: FormerAgent[] }>(`${org(orgId)}/former-agents`)).agents,
      statuses: async (orgId) => (await request<{ agents: AgentStatus[] }>(`${org(orgId)}/agent-status`)).agents,
      models: () => request<{ models: Model[]; defaultModel: string }>("/api/app/models"),
      refreshModels: () => request<{ models: Model[]; defaultModel: string }>("/api/app/models/refresh", { json: {} }),
      aiStatus: (orgId) => request<AiStatus>(`${org(orgId)}/ai-status`),
      usage: async (orgId) => {
        const res = await nullOn(403, () => request<{ usage: AgentUsage[] }>(`${org(orgId)}/usage`));
        return res ? res.usage : null;
      },
      activeRuns: async (orgId, channelId) => {
        const askedAt = Date.now();
        const res = await nullOn(404, () =>
          request<{ runs: ActiveRun[]; consults?: OpenConsult[] }>(
            `${org(orgId)}/channels/${enc(channelId)}/active-runs`,
          ),
        );
        // What the agents working here haven't read yet ("lê na próxima pausa" after a reload).
        if (res) getRealtimeSeedHooks().reconcileRuns?.(channelId, res.runs, askedAt);
        // Questions agents asked from here still out (the "asking…" line after a reload).
        if (res?.consults) getRealtimeSeedHooks().publishConsults?.(channelId, res.consults, askedAt);
        return res ? res.runs : null;
      },
      detail: (orgId, agentId) => request<AgentDetail>(`${org(orgId)}/agents/${enc(agentId)}`),
      credentials: async (orgId) =>
        (await request<{ credentials: Credential[] }>(`${org(orgId)}/credentials`)).credentials,
      brain: (orgId, agentId, scope) =>
        request<AgentBrain>(`${org(orgId)}/agents/${enc(agentId)}/brain${scope ? `?scope=${scope}` : ""}`),
      channels: async (orgId, agentId) =>
        (await request<{ channels: AgentChannel[] }>(`${org(orgId)}/agents/${enc(agentId)}/channels`)).channels,
    }),
    chat: lazyNamespace(loadFeatures, "chat", {
      channels: async (orgId) => (await request<{ channels: Channel[] }>(`${org(orgId)}/channels`)).channels,
      categories: async (orgId) =>
        (await request<{ categories: ChannelCategory[] }>(`${org(orgId)}/channel-categories`)).categories,
      roster: async (orgId, channelId) =>
        (await request<{ members: RosterMember[] }>(`${org(orgId)}/channels/${enc(channelId)}/roster`)).members,
      members: async (orgId, channelId) =>
        (await request<{ members: ChannelMember[] }>(`${org(orgId)}/channels/${enc(channelId)}/members`)).members,
      messages: async (orgId, channelId, options = {}) => {
        const path = `${org(orgId)}/channels/${enc(channelId)}/messages`;
        const include = options.onCards ? "cards" : undefined;
        const query = {
          threadId: options.threadId,
          before: options.before,
          after: options.after,
          limit: options.limit,
          include,
        };
        const { messages, cards } = await request<{ messages: Message[]; cards?: MessageCards }>(path, {
          query,
          askAgainAfterMs: ASK_AGAIN_MS,
        });
        getRealtimeSeedHooks().seedMessages?.(channelId, messages);
        if (cards) options.onCards?.(cards);
        return messages;
      },
      post: async (orgId, channelId, input) => {
        const message = await request<Message>(`${org(orgId)}/channels/${enc(channelId)}/messages`, { json: input });
        getRealtimeSeedHooks().seedMessages?.(channelId, [message]);
        return message;
      },
    }),
    dms: {
      list: async (orgId) => (await request<{ dms: DirectMessage[] }>(`${org(orgId)}/dms`)).dms,
      open: (orgId, target) =>
        request<{ channelId: string; dm?: DirectMessage }>(`${org(orgId)}/dms`, { json: target }),
      markRead: (orgId, channelId) => request<void>(`${org(orgId)}/channels/${enc(channelId)}/read`, { json: {} }),
      reads: async (orgId, channelId) =>
        (await request<{ reads: DmRead[] }>(`${org(orgId)}/channels/${enc(channelId)}/reads`)).reads,
    },
    threads: lazyNamespace(loadFeatures, "threads", {
      list: (orgId, filters = {}) => request<ThreadPage>(`${org(orgId)}/threads`, { query: threadQuery(filters) }),
      inChannel: (orgId, channelId, filters = {}) =>
        request<ThreadPage>(`${org(orgId)}/channels/${enc(channelId)}/threads`, { query: threadQuery(filters) }),
      get: (orgId, threadId) => request<ThreadInfo>(`${org(orgId)}/threads/${enc(threadId)}`),
    }),
    notifications: lazyNamespace(loadFeatures, "notifications", {
      list: (orgId, query = {}) =>
        request<NotificationPage>(`${org(orgId)}/notifications`, {
          query: { filter: query.filter, cursor: query.cursor, limit: query.limit },
        }),
      count: (orgId) => request<NotificationCount>(`${org(orgId)}/notifications/count`),
      waiting: (orgId, channelId) => request<WaitingList>(`${org(orgId)}/waiting`, { query: { channelId } }),
      read: (orgId, id, read) =>
        request<AppNotification>(`${org(orgId)}/notifications/${enc(id)}/read`, { json: { read } }),
      done: (orgId, id, done) =>
        request<AppNotification>(`${org(orgId)}/notifications/${enc(id)}/done`, { json: { done } }),
      snooze: (orgId, id, until) =>
        request<AppNotification>(`${org(orgId)}/notifications/${enc(id)}/snooze`, { json: { until } }),
    }),
    actions: lazyNamespace(loadFeatures, "actions"),
    actionCards: lazyNamespace(loadFeatures, "actionCards"),
    agentForYou: lazyNamespace(loadFeatures, "agentForYou"),
    pins: lazyNamespace(loadFeatures, "pins"),
    safety: lazyNamespace(loadFeatures, "safety"),
    threadFollows: lazyNamespace(loadFeatures, "threadFollows"),
    reads: lazyNamespace(loadFeatures, "reads"),
    working: lazyNamespace(loadFeatures, "working"),
    mail: lazyNamespace(loadFeatures, "mail"),
    databases: lazyNamespace(loadFeatures, "databases"),
    browser: lazyNamespace(loadFeatures, "browser"),
    browserProfiles: lazyNamespace(loadFeatures, "browserProfiles"),
    desktop: lazyNamespace(loadFeatures, "desktop"),
    vault: lazyNamespace(loadFeatures, "vault"),
    sessions: lazyNamespace(loadFeatures, "sessions"),
    phoneCalls: lazyNamespace(loadFeatures, "phoneCalls", {
      recordingUrl: (orgId, callId) => `${base}${org(orgId)}/phone-calls/${enc(callId)}/recording`,
    }),
    meetings: lazyNamespace(loadFeatures, "meetings"),
    videoReviews: lazyNamespace(loadFeatures, "videoReviews", {
      videoUrl: (orgId, reviewId, version, opts = {}) =>
        `${base}${org(orgId)}/video-reviews/${enc(reviewId)}/versions/${version}/video${opts.original ? "?quality=original" : ""}`,
      pageUrl: (orgId, reviewId, version, page, opts) => {
        const w = opts?.w && opts.w > 0 ? `?w=${Math.round(opts.w)}` : "";
        return `${base}${org(orgId)}/video-reviews/${enc(reviewId)}/versions/${version}/pages/${page}${w}`;
      },
      pagesZipUrl: (orgId, reviewId, version, opts) => {
        const name = opts?.name ? `?name=${encodeURIComponent(opts.name)}` : "";
        return `${base}${org(orgId)}/video-reviews/${enc(reviewId)}/versions/${version}/pages.zip${name}`;
      },
    }),
    whatsapp: lazyNamespace(loadFeatures, "whatsapp"),
    gifs: lazyNamespace(loadFeatures, "gifs"),
    youtube: {
      video: (orgId, videoId) => request<YouTubeVideo>(`${org(orgId)}/youtube/${enc(videoId)}`),
    },
    reminders: lazyNamespace(loadFeatures, "reminders"),
    roles: lazyNamespace(loadFeatures, "roles"),
    agentGroups: lazyNamespace(loadFeatures, "agentGroups"),
    imports: lazyNamespace(loadFeatures, "imports", { exportUrl: (orgId) => `${base}${org(orgId)}/export` }),
    fixedIp: lazyNamespace(loadFeatures, "fixedIp"),
    houseAi: lazyNamespace(loadFeatures, "houseAi"),
    liveVoice: lazyNamespace(loadFeatures, "liveVoice"),
    voice: lazyNamespace(loadFeatures, "voice"),
    approvals: lazyNamespace(loadFeatures, "approvals"),
    connectors: lazyNamespace(loadFeatures, "connectors"),
    carry: lazyNamespace(loadFeatures, "carry"),
    githubApp: lazyNamespace(loadFeatures, "githubApp"),
    search: lazyNamespace(loadFeatures, "search"),
    memory: lazyNamespace(loadFeatures, "memory"),
    sandbox: lazyNamespace(loadFeatures, "sandbox"),
    devices: lazyNamespace(loadFeatures, "devices"),
    machines: lazyNamespace(loadFeatures, "machines"),
    apps: lazyNamespace(loadFeatures, "apps"),
    integrationApps: lazyNamespace(loadFeatures, "integrationApps"),
    skills: lazyNamespace(loadFeatures, "skills"),
    access: lazyNamespace(loadFeatures, "access"),
    invites: lazyNamespace(loadFeatures, "invites"),
    joinRequests: lazyNamespace(loadFeatures, "joinRequests"),
    storage: lazyNamespace(loadFeatures, "storage"),
    artifacts: lazyNamespace(loadFeatures, "artifacts", {
      fileUrl: (orgId, id, opts = {}) => {
        const params = new URLSearchParams();
        if (opts.version) params.set("version", String(opts.version));
        if (opts.format) params.set("format", opts.format);
        const qs = params.toString();
        return `${base}${org(orgId)}/artifacts/${enc(id)}/file${qs ? `?${qs}` : ""}`;
      },
      pictureUrl: (orgId, id, opts) => {
        const params = new URLSearchParams({ size: opts.size });
        if (opts.version) params.set("version", String(opts.version));
        return `${base}${org(orgId)}/artifacts/${enc(id)}/picture?${params.toString()}`;
      },
    }),
    issues: lazyNamespace(loadFeatures, "issues"),
    dashboards: lazyNamespace(loadFeatures, "dashboards"),
    kanban: lazyNamespace(loadFeatures, "kanban"),
    marketplace: lazyNamespace(loadFeatures, "marketplace"),
    localApps: lazyNamespace(loadFeatures, "localApps"),
    crm: lazyNamespace(loadFeatures, "crm"),
    calibration: lazyNamespace(loadFeatures, "calibration"),
    cliMcps: lazyNamespace(loadFeatures, "cliMcps"),
    media: lazyNamespace(loadFeatures, "media"),
    wallet: lazyNamespace(loadFeatures, "wallet"),
    aiGovernance: lazyNamespace(loadFeatures, "aiGovernance"),
    portal: lazyNamespace(loadFeatures, "portal", {
      pictureUrl: (orgId, fileId) => `${base}${org(orgId)}/portal/pictures/${enc(fileId)}`,
      noteFileUrl: (orgId, noteId, fileId) => `${base}${org(orgId)}/portal/notes/${enc(noteId)}/files/${enc(fileId)}`,
    }),
    live: lazyNamespace(loadFeatures, "live", {
      assetUrl: (orgId, fileId, assetId) => `${base}${org(orgId)}/artifacts/${enc(fileId)}/assets/${enc(assetId)}`,
      previewMediaUrl: (orgId, fileId, name, version) =>
        `${base}${org(orgId)}/artifacts/${enc(fileId)}/preview/media/${enc(name)}${version ? `?version=${version}` : ""}`,
    }),
    missions: lazyNamespace(loadFeatures, "missions"),
    routines: lazyNamespace(loadFeatures, "routines"),
    wiki: lazyNamespace(loadFeatures, "wiki"),
    calendar: lazyNamespace(loadFeatures, "calendar"),
    customConnectors: lazyNamespace(loadFeatures, "customConnectors"),
    questions: lazyNamespace(loadFeatures, "questions"),
    secrets: lazyNamespace(loadFeatures, "secrets"),
    proposals: lazyNamespace(loadFeatures, "proposals"),
    repositories: lazyNamespace(loadFeatures, "repositories"),
    scopes: lazyNamespace(loadFeatures, "scopes"),
  };
}
