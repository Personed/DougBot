import { isIP } from "node:net";
import { join } from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { agentMailRelayServing } from "@talos/config";
import { sharedMarketplaceItem, shareUrl } from "@talos/engine";
import { MisconfiguredError } from "@talos/engine/errors";
import { isHelpSlug } from "@talos/i18n/help/slugs";
import type { ClientOverrides, Edition, ModuleContext, TALOSModule } from "@talos/modules";
import { requestId } from "hono/request-id";
import kiriComposeFile from "../../../deploy/kiri/docker-compose.yml" with { type: "text" };
import updaterScript from "../../../deploy/update/doug-update.sh" with { type: "text" };
import composeFile from "../../../docker-compose.yml" with { type: "text" };
import installScript from "../../../install.sh" with { type: "text" };
import { registerAppLinks } from "./app-links";
import { authHandler, signInPageUrl } from "./auth";
import { apiBodyLimit } from "./http/body-limit";
import { isInternal, requestIp, requestLimitIp } from "./http/client-ip";
import { compressJson } from "./http/compress";
import { errorPages } from "./http/error-page";
import { apiError, domainErrorResponse, routeOf, validationHook } from "./http/errors";
import { publicLanding } from "./http/landing";
import { createLocalizedPage } from "./http/page-lang";
import { createReadCache } from "./http/read-cache";
import type { RouteTimings } from "./http/route-timings";
import { previewLine, withSharedPreview } from "./http/shared-page";
import { createPrecompressedStatic } from "./http/static-assets";
import { createLogger, type Logger, loggedPath } from "./logger";
import { marketplaceFeedSourceOf } from "./marketplace-feed";
import { directPushSenders, relayServeSender } from "./push-senders";
import { agentMailRelayRoutes } from "./routes/agent-mail-relay";
import { accessRoutes } from "./routes/app/access";
import { accountRoutes } from "./routes/app/account";
import { actionRoutes } from "./routes/app/actions";
import { agentImportRoutes } from "./routes/app/agent-imports";
import { agentMailRoutes } from "./routes/app/agent-mail";
import { agentPictureRoutes } from "./routes/app/agent-pictures";
import { agentRoutes } from "./routes/app/agents";
import { aiGovernanceRoutes } from "./routes/app/ai-governance";
import { answerRoutes } from "./routes/app/answers";
import { approvalRoutes } from "./routes/app/approvals";
import { appRoutes } from "./routes/app/apps";
import { artifactRoutes } from "./routes/app/artifacts";
import { auditRoutes } from "./routes/app/audit";
import { auditEvidenceRoutes } from "./routes/app/audit-evidence";
import { billingRoutes } from "./routes/app/billing";
import { blockPipelineRoutes } from "./routes/app/block-pipeline";
import { bootRoutes } from "./routes/app/boot";
import { browserRoutes } from "./routes/app/browser";
import { browserProfileRoutes } from "./routes/app/browser-profiles";
import { bugReportRoutes } from "./routes/app/bug-reports";
import { calendarRoutes } from "./routes/app/calendar";
import { carryRoutes } from "./routes/app/carry";
import { channelLeadRoutes } from "./routes/app/channel-lead";
import { channelRoutes } from "./routes/app/channels";
import { chatRoutes } from "./routes/app/chat";
import { commonInstructionsRoutes } from "./routes/app/common-instructions";
import { companyRequestRoutes, landingPageOn, registerCompanyRequests } from "./routes/app/companies";
import { connectorRoutes } from "./routes/app/connectors";
import { customConnectorRoutes } from "./routes/app/connectors-custom";
import { type AppDeps, agentDetailsGate, readOnlyWhileDeleting } from "./routes/app/context";
import { crmRoutes } from "./routes/app/crm";
import { dashboardRoutes } from "./routes/app/dashboards";
import { databaseRoutes } from "./routes/app/databases";
import { desktopRoutes } from "./routes/app/desktop";
import { deviceWaitRoutes } from "./routes/app/device-waits";
import { dmRoutes } from "./routes/app/dms";
import { feedbackRoutes, registerFeedbackFiles, registerFeedbackInbox } from "./routes/app/feedback";
import { fixedIpRoutes } from "./routes/app/fixed-ip";
import { gifKeyRoutes } from "./routes/app/gif-key";
import { gifRoutes } from "./routes/app/gifs";
import { governanceRoutes } from "./routes/app/governance";
import { houseAiRoutes } from "./routes/app/house-ai";
import { instinctRoutes } from "./routes/app/instinct";
import { integrationAppRoutes } from "./routes/app/integration-apps";
import { inviteRoutes } from "./routes/app/invites";
import { issueRoutes } from "./routes/app/issues";
import { jevRoutes } from "./routes/app/jev";
import { jevRelayAppRoutes } from "./routes/app/jev-relay";
import { kanbanRoutes } from "./routes/app/kanban";
import { knowledgeRoutes } from "./routes/app/knowledge";
import { legalRoutes } from "./routes/app/legal";
import { liveRoutes } from "./routes/app/live";
import { liveVoiceRoutes } from "./routes/app/live-voice";
import { localAppRoutes } from "./routes/app/local-apps";
import { machineAccountRoutes } from "./routes/app/machine-accounts";
import { mailRoutes } from "./routes/app/mail";
import { managementRoutes } from "./routes/app/management";
import { marketplaceRoutes, SHARED_ITEM_PER_IP } from "./routes/app/marketplace";
import { mediaRoutes } from "./routes/app/media";
import { meetingRoutes } from "./routes/app/meetings";
import { memoryRoutes } from "./routes/app/memory";
import { memoryReviewRoutes } from "./routes/app/memory-review";
import { missionRoutes } from "./routes/app/missions";
import { notificationRoutes } from "./routes/app/notifications";
import { personUsageRoutes } from "./routes/app/person-usage";
import { planUsageRoutes } from "./routes/app/plan-usage";
import { portalRoutes } from "./routes/app/portal";
import { pushRoutes } from "./routes/app/push";
import { questionRoutes } from "./routes/app/questions";
import { realtimeTicketRoutes } from "./routes/app/realtime-ticket";
import { roleRoutes } from "./routes/app/roles";
import { routineRoutes } from "./routes/app/routines";
import { safetyRoutes } from "./routes/app/safety";
import { sandboxRoutes } from "./routes/app/sandboxes";
import { secretRoutes } from "./routes/app/secrets";
import { sectorCardRoutes } from "./routes/app/sector-cards";
import { serverUpdateRoutes } from "./routes/app/server-update";
import { sessionsAndCallsRoutes } from "./routes/app/sessions-calls";
import { signatureRoutes } from "./routes/app/signatures";
import { skillRoutes } from "./routes/app/skills";
import { storageRoutes } from "./routes/app/storage";
import { storyboardRoutes } from "./routes/app/storyboards";
import { tabLinkRoutes } from "./routes/app/tab-link";
import { teamWeekRoutes } from "./routes/app/team-week";
import { telemetryRoutes } from "./routes/app/telemetry";
import { threadRoutes } from "./routes/app/threads";
import { usageCapsRoutes } from "./routes/app/usage-caps";
import { usageSummaryRoutes } from "./routes/app/usage-summary";
import { vaultRoutes } from "./routes/app/vault";
import { videoReviewRoutes } from "./routes/app/video-reviews";
import { speechKeyRoutes, voiceRoutes } from "./routes/app/voice";
import { waitingRoutes } from "./routes/app/waiting";
import { walletRoutes } from "./routes/app/wallet";
import { whatsappRoutes } from "./routes/app/whatsapp";
import { wikiRoutes } from "./routes/app/wiki";
import { workspaceRoutes } from "./routes/app/workspace";
import { xRepliesRoutes } from "./routes/app/x-replies";
import { composioRelayRoutes } from "./routes/composio-relay";
import {
  createDesktopReleases,
  createDesktopSource,
  createDownloadMirror,
  createElectronFeed,
  createNativeReleases,
  registerDesktopRoutes,
  registerNativeRoutes,
} from "./routes/desktop";
import { deviceAppRoutes, registerConnectLinkInfo, registerConnectScripts } from "./routes/devices";
import { registerGitProxy } from "./routes/git";
import { githubAppRoutes, registerGitHubAppWebhook } from "./routes/github-app";
import { betterAuthGoogle, googleRelayRoutes } from "./routes/google-relay";
import { registerHealth } from "./routes/health";
import { registerInstance, registerServerLatest } from "./routes/instance";
import { registerIntegrationApi } from "./routes/integration-api";
import { jevRelayRoutes } from "./routes/jev-relay";
import { machineAppRoutes, registerMachinePublicRoutes } from "./routes/machines";
import { marketplaceFeedRoutes } from "./routes/marketplace-feed";
import { type AppsRouteOptions, registerAppsRoot, registerOauthRoutes } from "./routes/oauth";
import { registerPortalPublicRoutes } from "./routes/portal-public";
import { pushRelayRoutes } from "./routes/push-relay";
import { registerWaitlist } from "./routes/waitlist";
import { walletRelayRoutes } from "./routes/wallet-relay";
import { registerRoutineHooks, registerWebhookReceiver, webhookAdminRoutes } from "./routes/webhooks";
import { tenantWhatsAppRoutes } from "./routes/whatsapp-tenant";
import { loadSourceOffer, registerSourceOffer } from "./source-offer";
import { releaseOf } from "./version";

export interface AppOptions {
  edition: Edition;
  /** The package's version; the deploy's (`releaseOf`: `APP_VERSION`, else the image's name) takes its place. */
  version: string;
  modules: TALOSModule[];
  /**
   * This client's customizations (`clients/<code>/config.json`, ADR doug-0032), read at boot from `DOUG_CLIENT_CODE`;
   * null or absent: a server that behaves as the shared code does. The apps read them in `GET /api/instance` and
   * `GET /api/app/me`.
   */
  client?: ClientOverrides | null;
  pingDatabase: () => Promise<void>;
  /** True once the server is shutting down: `/api/health` answers 503. */
  draining?: () => boolean;
  /** A restart announced ahead (ADR doug-0005): `/api/health` says whether anything long still runs here. */
  restart?: () => "waiting" | "ready" | null;
  /** Needed when modules register routes. */
  moduleContext?: ModuleContext;
  /** Database, auth and adapters. Without them only system routes are mounted (some tests). */
  services?: AppDeps;
  /** AI apps (ADR 0119): how an app's metadata document is fetched; swapped in tests. */
  appsFetchDocument?: AppsRouteOptions["fetchDocument"];
  /** Directory with the built web app (Vite SPA). Skipped when absent. */
  webDir?: string;
  log?: Logger;
  /** Each `/api/*` route's time to answer, kept in memory and logged by the server (`http/route-timings.ts`). */
  routeTimings?: RouteTimings;
}

/**
 * Builds the HTTP app without starting a server, so tests can call
 * `app.request(...)` directly. The WebSocket endpoint lives next to it in
 * `Bun.serve` (see `start.ts` and `realtime/ws.ts`).
 *
 * Layout:
 * - `/api/health`         health probe
 * - `/api/instance`       public: what this server is, for the phone and desktop apps choosing a server
 * - `/api/server/latest`  public: the newest TALOS server (TALOS's own site only, docs/adr/doug-0071-outdated-server-notice.md)
 * - `/api/auth/*`         Better Auth (sign-up, sign-in, sessions, OAuth callbacks)
 * - `/api/app/*`          private API of the web and phone apps (cookie session + CSRF, ADR 0035)
 * - `/api/webhooks/*`     incoming webhooks (GitHub, Sentry), signature-checked
 * - `/api/github-app/webhook` our GitHub App's events (installs, suspensions), signature-checked
 * - `/api/git/*`          git proxy for agents' computers (their own credential, ADR 0024)
 * - `/api/machines/*`     connected computers' runner: device-code connection, uploads, install.sh, a connect link's info (ADR 0025, 0036)
 * - `/api/desktop/*`      public: the desktop app's latest build and its download (ADR 0036)
 * - `/api/native/*`       public: the packages that run TALOS without Docker, for the installer (ADR 0060)
 * - `/api/hooks/*`        public: a webhook routine's own address (its chosen methods, ADR 0106)
 * - `/api/waitlist`       public: join the waiting list and confirm the email (the landing page: LANDING_URL's, or this server's own)
 * - `/api/partners/waitlist` public: join the partner program's waiting list (the landing page, only with LANDING_URL)
 * - `/api/oauth/*`        public: the OAuth 2.1 authorization server for AI apps (ADR 0119)
 * - `/api/v1/*`           public: integration apps' API, `agi_` bearer tokens only (ADR 0251)
 * - `/api/composio-relay/v1/*` other installations' apps through Composio, server to server (only with
 *   COMPOSIO_RELAY_SERVE, docs/adr/doug-0072-connectors-via-talos.md)
 * - `/api/wallet-relay/v1/*` other installations' Doug Wallet and its house services, server to server (only with
 *   WALLET_RELAY_SERVE on a server that reaches the wallet service itself, docs/adr/doug-0135-doug-wallet.md)
 * - `/api/push-relay/v1/*` other installations' phone pushes, server to server (only with PUSH_RELAY_SERVE, ADR 0152)
 * - `/api/google-relay/*` other servers' Google sign-in (only with GOOGLE_RELAY_SERVE, docs/adr/doug-0061-google-relay.md)
 * - `/api/jev-relay/v1/*` other installations' courtesy week of Jev (only with JEV_RELAY_SERVE,
 *   docs/adr/doug-0105-jev-courtesy-relay.md)
 * - `/api/marketplace-feed/v1/*` public: the Marketplace's catalog for every server and its review queue (only with
 *   MARKETPLACE_FEED_SERVE, docs/adr/doug-0151-marketplace-feed.md)
 * - `/mcp`                AI apps' MCP endpoint, bearer tokens only (ADR 0119); `/.well-known/oauth-*` its discovery
 * - `/api/ws`             WebSocket (real-time)
 * - `/api/live`           WebSocket: one live file, a spreadsheet, presentation or canvas (ADR 0196)
 * - `/api/openapi.json`   OpenAPI 3.1 document; `/api/reference` interactive docs
 * - `/source/*`           public: this server's source archive, only with SOURCE_ARCHIVE=on (ADR doug-0125)
 * - `/install`            the self-host installer, `install.sh` (`curl -fsSL <server>/install | sh`)
 * - `/i/<code>`           a new computer's installer with a connect link baked in (`/i/<code>/ps` for Windows)
 * - `/install/docker-compose.yml` the compose file of this release, which the setup downloads
 * - `/install/ip`         the caller's public address, which the setup shows to point a domain at
 * - `/install/doug-update.sh` the machine updater script for docker-compose installs (ADR doug-0063)
 * - `/sw.js`              the web app's service worker (browser push, ADR 0071)
 * - everything else       web app (single-page app), when built
 */
/** `youtube-nocookie.com`: a YouTube link's player, opened by a click on its card (docs/adr/doug-0150-youtube-cards.md). */
const APP_CSP_REST =
  "base-uri 'self'; frame-src 'self' blob: data: https://challenges.cloudflare.com https://www.youtube-nocookie.com";
const APP_CSP = `frame-ancestors 'none'; ${APP_CSP_REST}`;

/**
 * The app's pages as the browser extension's side panel shows them (docs/adr/doug-0078-browser-extension.md): framed
 * only by the extensions named in `BROWSER_EXTENSION_IDS` (any extension in development), never by a site. Null when
 * no extension may, and for the API, which is never a page.
 */
export function extensionFrameCsp(ids: readonly string[] | undefined, development: boolean): string | null {
  const ancestors = development ? ["chrome-extension:"] : (ids ?? []).map((id) => `chrome-extension://${id}`);
  return ancestors.length > 0 ? `frame-ancestors ${ancestors.join(" ")}; ${APP_CSP_REST}` : null;
}

export function createApp(options: AppOptions) {
  const log = options.log ?? createLogger("warn");
  const version = options.services ? releaseOf(options.services.config, options.version) : options.version;
  const api = new OpenAPIHono({ defaultHook: validationHook() });
  api.openAPIRegistry.registerComponent("securitySchemes", "session", {
    type: "apiKey",
    in: "cookie",
    name: "better-auth.session_token",
    description: "Session cookie set by `/api/auth/sign-in/*`.",
  });

  // The source of this commit, offered only with SOURCE_ARCHIVE=on (docs/adr/doug-0125-source-offer.md).
  const sourceOffer = options.services ? loadSourceOffer(options.services.config, log) : null;

  registerHealth(api, {
    version,
    edition: options.edition,
    modules: options.modules.map((m) => m.name),
    pingDatabase: options.pingDatabase,
    draining: options.draining,
    ...(options.restart ? { restart: options.restart } : {}),
  });

  if (options.services) {
    const { auth, config, db } = options.services;
    const handleAuth = authHandler(auth, db);
    const serverError = signInPageUrl(config.PUBLIC_URL, { error: "server_error" });
    api.on(["GET", "POST"], "/auth/*", async (c) => {
      const res = await handleAuth(c.req.raw);
      // A browser's own navigation that failed on our side (an OAuth callback): the sign-in page says so, never an
      // empty 500. A request the app made itself keeps its answer.
      if (res.status >= 500 && c.req.method === "GET" && c.req.header("sec-fetch-mode") === "navigate") {
        return c.redirect(serverError, 302);
      }
      return res;
    });
    const deps: AppDeps = {
      log,
      client: options.client ?? null,
      ...options.services,
      sourceDownload: sourceOffer?.url ?? null,
    };
    registerInstance(api, deps, version, sourceOffer?.url);
    registerServerLatest(api, deps, { fetch: deps.extras?.updateFetch });
    registerFeedbackFiles(api, deps);
    registerFeedbackInbox(api, deps);
    api.use("/app/organizations/:orgId/agents/:agentId/:part", agentDetailsGate(deps));
    api.use("/app/organizations/:orgId/*", readOnlyWhileDeleting(deps));
    api.route("/app", accountRoutes(deps));
    // A workspace's first screen in one read, each part through its own route on this app (ADR 0268).
    api.route(
      "/app",
      bootRoutes(deps, async (request) => app.request(request)),
    );
    api.route("/app", legalRoutes(deps));
    api.route("/app", accessRoutes(deps));
    api.route("/app", agentRoutes(deps));
    api.route("/app", chatRoutes(deps));
    api.route("/app", gifRoutes(deps));
    api.route("/app", answerRoutes(deps));
    api.route("/app", portalRoutes(deps));
    api.route("/app", mediaRoutes(deps));
    api.route("/app", agentPictureRoutes(deps));
    api.route("/app", actionRoutes(deps));
    api.route("/app", channelRoutes(deps));
    api.route("/app", approvalRoutes(deps));
    api.route("/app", appRoutes(deps));
    api.route("/app", auditRoutes(deps));
    api.route("/app", auditEvidenceRoutes(deps));
    api.route("/app", customConnectorRoutes(deps));
    api.route("/app", connectorRoutes(deps));
    api.route("/app", carryRoutes(deps));
    api.route("/app", mailRoutes(deps, log));
    api.route("/app", databaseRoutes(deps));
    api.route("/app", managementRoutes(deps));
    api.route("/app", knowledgeRoutes(deps));
    api.route("/app", memoryRoutes(deps));
    api.route("/app", dmRoutes(deps));
    api.route("/app", questionRoutes(deps));
    api.route("/app", browserRoutes(deps));
    api.route("/app", browserProfileRoutes(deps));
    api.route("/app", desktopRoutes(deps));
    api.route("/app", notificationRoutes(deps));
    api.route("/app", waitingRoutes(deps));
    api.route("/app", pushRoutes(deps));
    api.route("/app", secretRoutes(deps));
    api.route("/app", vaultRoutes(deps));
    api.route("/app", inviteRoutes(deps));
    api.route("/app", roleRoutes(deps));
    api.route("/app", storageRoutes(deps));
    api.route("/app", billingRoutes(deps));
    api.route("/app", artifactRoutes(deps));
    api.route("/app", storyboardRoutes(deps));
    api.route("/app", liveRoutes(deps));
    api.route("/app", issueRoutes(deps));
    api.route("/app", threadRoutes(deps));
    api.route("/app", missionRoutes(deps));
    api.route("/app", wikiRoutes(deps));
    api.route("/app", routineRoutes(deps));
    api.route("/app", calendarRoutes(deps));
    api.route("/app", skillRoutes(deps));
    api.route("/app", agentImportRoutes(deps));
    api.route("/app", sandboxRoutes(deps));
    api.route("/app", machineAppRoutes(deps));
    api.route("/app", deviceWaitRoutes(deps));
    api.route("/app", signatureRoutes(deps));
    api.route("/app", deviceAppRoutes(deps));
    api.route("/app", machineAccountRoutes(deps));
    api.route("/app", planUsageRoutes(deps));
    api.route("/app", personUsageRoutes(deps));
    api.route("/app", usageCapsRoutes(deps));
    api.route("/app", usageSummaryRoutes(deps));
    api.route("/app", governanceRoutes(deps));
    api.route("/app", aiGovernanceRoutes(deps));
    api.route("/app", teamWeekRoutes(deps));
    api.route("/app", sectorCardRoutes(deps));
    api.route("/app", blockPipelineRoutes(deps));
    api.route("/app", kanbanRoutes(deps));
    api.route("/app", crmRoutes(deps));
    api.route("/app", marketplaceRoutes(deps));
    api.route("/app", localAppRoutes(deps));
    api.route("/app", dashboardRoutes(deps));
    api.route("/app", telemetryRoutes(deps));
    api.route("/app", serverUpdateRoutes(deps, { fetch: deps.extras?.updateFetch }));
    api.route("/app", realtimeTicketRoutes(deps));
    api.route("/app", tabLinkRoutes(deps));
    api.route("/app", jevRoutes(deps));
    api.route("/app", jevRelayAppRoutes(deps));
    api.route("/app", feedbackRoutes(deps));
    api.route("/app", safetyRoutes(deps));
    api.route("/app", bugReportRoutes(deps));
    api.route("/app", gifKeyRoutes(deps));
    api.route("/app", companyRequestRoutes(deps));
    api.route("/app", speechKeyRoutes(deps));
    api.route("/app", voiceRoutes(deps));
    api.route("/app", whatsappRoutes(deps));
    api.route("/app", workspaceRoutes(deps));
    api.route("/whatsapp", tenantWhatsAppRoutes(deps));
    api.route("/app", liveVoiceRoutes(deps));
    api.route("/app", meetingRoutes(deps));
    api.route("/app", sessionsAndCallsRoutes(deps));
    api.route("/app", houseAiRoutes(deps));
    api.route("/app", walletRoutes(deps));
    api.route("/app", fixedIpRoutes(deps));
    api.route("/app", instinctRoutes(deps));
    api.route("/app", xRepliesRoutes(deps));
    api.route("/app", agentMailRoutes(deps));
    api.route("/app", commonInstructionsRoutes(deps));
    api.route("/app", memoryReviewRoutes(deps));
    api.route("/app", channelLeadRoutes(deps));
    api.route("/app", videoReviewRoutes(deps));
    api.route("/app", webhookAdminRoutes(deps));
    // Integration apps (ADR 0251): Settings › Integrations, and their own public API.
    api.route("/app", integrationAppRoutes(deps));
    registerIntegrationApi(api, deps);
    api.route("/app", githubAppRoutes(deps));
    registerOauthRoutes(api, deps, { version, fetchDocument: options.appsFetchDocument });
    registerWebhookReceiver(api, deps);
    registerRoutineHooks(api, deps);
    registerGitHubAppWebhook(api, deps);
    registerMachinePublicRoutes(api, deps);
    registerConnectLinkInfo(api, deps);
    const desktopSource = createDesktopSource({
      token: deps.config.DESKTOP_RELEASES_TOKEN,
      repo: deps.config.DESKTOP_RELEASES_REPO,
      publicReleases: deps.config.DESKTOP_RELEASES_PUBLIC,
      fetch: deps.extras?.desktopFetch,
    });
    registerDesktopRoutes(
      api,
      deps,
      createDesktopReleases(desktopSource),
      createElectronFeed(desktopSource),
      deps.config.DESKTOP_DOWNLOADS_REPO === "off"
        ? undefined
        : createDownloadMirror({ repo: deps.config.DESKTOP_DOWNLOADS_REPO, fetch: deps.extras?.desktopFetch }),
    );
    registerNativeRoutes(
      api,
      deps,
      createNativeReleases({
        token: deps.config.DESKTOP_RELEASES_TOKEN,
        repo: deps.config.DESKTOP_RELEASES_REPO,
        fetch: deps.extras?.desktopFetch,
      }),
    );
    // The waiting list answers the landing's own site (`LANDING_URL`) and, on a server that shows its landing at `/`
    // and `/empresas`, that page's email field (`registerWaitlist`).
    registerWaitlist(api, deps);
    registerCompanyRequests(api, deps);
    // The push relay for other installations' phone pushes (ADR 0152, ADR 0178), with this server's Firebase
    // account and APNs key.
    if (deps.config.PUSH_RELAY_SERVE === "on") {
      const override = deps.extras?.pushRelaySender;
      const sender = override === undefined ? relayServeSender(directPushSenders(deps.config)) : override;
      if (sender) {
        api.route(
          "/push-relay/v1",
          pushRelayRoutes({
            db: deps.db,
            sender,
            rateLimiter: deps.adapters.rateLimiter,
            trustedProxies: deps.config.TRUSTED_PROXIES,
            log,
          }),
        );
      }
    }
    // The Google sign-in relay for other servers (docs/adr/doug-0061-google-relay.md): TALOS's own site, with its
    // Google client.
    const { GOOGLE_CLIENT_ID: googleId, GOOGLE_CLIENT_SECRET: googleSecret } = deps.config;
    if (deps.config.GOOGLE_RELAY_SERVE === "on" && googleId && googleSecret) {
      api.route(
        "/google-relay",
        googleRelayRoutes({
          db: deps.db,
          publicUrl: deps.config.PUBLIC_URL,
          clientId: googleId,
          google: deps.extras?.googleSignIn ?? betterAuthGoogle(googleId, googleSecret),
          rateLimiter: deps.adapters.rateLimiter,
          trustedProxies: deps.config.TRUSTED_PROXIES,
        }),
      );
    }
    // TALOS's connector relay for other installations (docs/adr/doug-0072-connectors-via-talos.md), with this
    // server's own Composio key.
    const composioClient = deps.adapters.mail?.composio?.client;
    if (deps.config.COMPOSIO_RELAY_SERVE === "on" && deps.config.COMPOSIO_API_KEY && composioClient) {
      api.route(
        "/composio-relay/v1",
        composioRelayRoutes({
          db: deps.db,
          client: composioClient,
          rateLimiter: deps.adapters.rateLimiter,
          keyWrappers: () => [deps.adapters.keyWrapper, ...deps.adapters.legacyKeyWrappers],
          monthlyCap: deps.config.COMPOSIO_RELAY_CALLS_PER_MONTH,
          trustedProxies: deps.config.TRUSTED_PROXIES,
          log,
        }),
      );
    }
    // TALOS's mail relay for other installations (docs/adr/doug-0134-agent-mailbox.md, addendum 2026-12-11): only
    // where this server has its own agent mail domain and Worker.
    const ownAgentMail = deps.adapters.mail?.agentMail;
    if (agentMailRelayServing(deps.config) && ownAgentMail && ownAgentMail.mode !== "relay" && ownAgentMail.secret) {
      api.route(
        "/agent-mail-relay/v1",
        agentMailRelayRoutes({
          db: deps.db,
          agentMail: ownAgentMail,
          email: deps.adapters.email,
          pubsub: deps.adapters.pubsub,
          rateLimiter: deps.adapters.rateLimiter,
          trustedProxies: deps.config.TRUSTED_PROXIES,
          log,
        }),
      );
    }
    // TALOS's wallet relay for other installations (docs/adr/doug-0135-doug-wallet.md §5): only where this server
    // reaches the wallet service itself.
    const ownWallet = deps.extras?.wallet;
    if (deps.config.WALLET_RELAY_SERVE === "on" && ownWallet?.wallet.charges && ownWallet.wallet.mode === "direct") {
      api.route(
        "/wallet-relay/v1",
        walletRelayRoutes({
          db: deps.db,
          config: deps.config,
          charges: ownWallet.wallet.charges,
          media: ownWallet.wallet.media,
          wallet: ownWallet.wallet,
          rateLimiter: deps.adapters.rateLimiter,
          log,
          trustedProxies: deps.config.TRUSTED_PROXIES,
          ...(deps.extras?.walletRelayTransport ? { transport: deps.extras.walletRelayTransport } : {}),
          ...(deps.extras?.walletRelayServices ? { services: deps.extras.walletRelayServices } : {}),
        }),
      );
    }
    // The Marketplace's catalog for every other server (docs/adr/doug-0151-marketplace-feed.md): TALOS's own site.
    if (deps.config.MARKETPLACE_FEED_SERVE === "on") {
      api.route(
        "/marketplace-feed/v1",
        marketplaceFeedRoutes({
          db: deps.db,
          signingKey: deps.config.MARKETPLACE_FEED_SIGNING_KEY,
          review: deps.config.MARKETPLACE_FEED_REVIEW,
          rateLimiter: deps.adapters.rateLimiter,
          trustedProxies: deps.config.TRUSTED_PROXIES,
          log,
        }),
      );
    }
    // Jev's courtesy week for other installations (docs/adr/doug-0105-jev-courtesy-relay.md), with this server's own
    // Jev key: each call checks the key is still there.
    if (deps.config.JEV_RELAY_SERVE === "on" && deps.extras?.jevKey) {
      api.route(
        "/jev-relay/v1",
        jevRelayRoutes({
          db: deps.db,
          jevKey: deps.extras.jevKey,
          rateLimiter: deps.adapters.rateLimiter,
          trustedProxies: deps.config.TRUSTED_PROXIES,
          fetch: deps.extras.jevRelayFetch,
          log,
        }),
      );
    }
    if (deps.extras?.gitProxy) registerGitProxy(api, deps.extras.gitProxy);
  }

  for (const module of options.modules) {
    if (!module.registerRoutes) continue;
    if (!options.moduleContext) throw new Error(`module ${module.name} needs a moduleContext`);
    module.registerRoutes(api, options.moduleContext);
  }

  api.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "TALOS API",
      version,
      description: "Workspace where people and AI agents work together.",
    },
  });
  // The interactive explorer loads its bundle from a CDN; keep it off the production origin, where a
  // compromised CDN would run on the session's origin. The OpenAPI document itself stays available everywhere.
  if (options.services?.config.NODE_ENV !== "production") {
    api.get("/reference", Scalar({ url: "/api/openapi.json", pageTitle: "TALOS API" }));
  }

  const app = new OpenAPIHono();
  app.onError((error, c) => {
    const mapped = domainErrorResponse(error, c);
    if (mapped) return mapped;
    log.error("unhandled error", {
      method: c.req.method,
      path: loggedPath(c.req.path),
      route: routeOf(c),
      status: 500,
      requestId: c.get("requestId"),
      orgId: c.req.param("orgId"),
      userId: (c.var as { user?: { id: string } }).user?.id,
      error,
      stack: error.stack,
    });
    // Reported like any failure, but the apps can say what's wrong and who fixes it.
    if (error instanceof MisconfiguredError) return apiError(c, 500, error.code, error.message, error.params);
    return apiError(c, 500, "internal_error", "Something went wrong on our side");
  });
  // First, so it times everything the request goes through.
  if (options.routeTimings) app.use("/api/*", options.routeTimings.middleware);
  // Ties a request's failure in the log to its report, and to what the client saw (`X-Request-Id`).
  app.use("/api/*", requestId());
  app.use("/api/*", apiBodyLimit);
  // The apps' JSON gzipped (`http/compress.ts`, ADR 0268): registered before the middlewares that finish an answer,
  // so it sees the answer as it leaves. Only the app's API: the operator's has its own listener.
  app.use("/api/app/*", compressJson);
  // Security headers on every response: the app may not be framed (clickjacking of approval, merge and deploy
  // cards), <base> is pinned to our own origin, and HSTS is sent where the instance is served over TLS. `frame-src`
  // keeps a frame on our pages from navigating itself to another site with what it holds: an agent's page has no
  // other way out (ADR 0019), and no policy inside the page can stop that. Frames are our own blobs (pages, PDFs),
  // the bot check and YouTube's privacy-enhanced player (doug-0150), which holds nothing of ours.
  const httpsPublicUrl = options.services?.config.PUBLIC_URL?.startsWith("https:") ?? false;
  const extensionCsp = extensionFrameCsp(
    options.services?.config.BROWSER_EXTENSION_IDS,
    options.services?.config.NODE_ENV === "development",
  );
  app.use("*", async (c, next) => {
    await next();
    const h = c.res.headers;
    // The side panel of our own browser extension frames the app's pages (never the API, never another site's page):
    // `frame-ancestors` names it, and `X-Frame-Options` can't, so it is left off there.
    const framed =
      extensionCsp && !c.req.path.startsWith("/api/") && (h.get("content-type") ?? "").startsWith("text/html");
    if (framed && !h.has("content-security-policy")) h.set("content-security-policy", extensionCsp);
    if (!framed && !h.has("x-frame-options")) h.set("x-frame-options", "DENY");
    if (!h.has("content-security-policy")) h.set("content-security-policy", APP_CSP);
    if (httpsPublicUrl && !h.has("strict-transport-security")) h.set("strict-transport-security", "max-age=63072000");
  });
  // A CDN in front may cache by the path's extension, whatever the type: without this, a private
  // answer at a path that ends like a file (a skill's `data.csv`) would be served to anyone asking.
  app.use("/api/*", async (c, next) => {
    await next();
    if (!c.res.headers.has("cache-control")) c.res.headers.set("cache-control", "no-store");
  });
  // The client's own page of the installation's approval portal (docs/adr/doug-0031-embedded-approval-portal.md): no
  // account, outside `/api/`, its whole access the link's token.
  if (options.services)
    registerPortalPublicRoutes(app, { ...options.services, sourceDownload: sourceOffer?.url ?? null });
  // A link a person opens in a browser that the API refuses: our page, never the JSON on screen (ADR 0157).
  app.use("/api/*", errorPages(options.services?.config.PUBLIC_URL));
  // The hottest reads kept in memory per person and workspace, ended by every write and event that changes them
  // (`http/read-cache.ts`). Last before the routes: the headers above are set on a kept answer as on a fresh one.
  if (options.services && options.services.config.READ_CACHE === "on") {
    const readCache = createReadCache({ auth: options.services.auth, pubsub: options.services.adapters.pubsub });
    app.use("/api/*", readCache.middleware);
  }
  app.route("/api", api);
  if (options.services) {
    registerConnectScripts(app, { log, ...options.services });
    registerAppLinks(app, options.services.config);
    registerAppsRoot(app, { log, ...options.services }, { version, fetchDocument: options.appsFetchDocument });
  }
  app.notFound((c) =>
    c.req.path.startsWith("/api/") ? apiError(c, 404, "not_found", "Route not found") : c.text("Not found", 404),
  );
  const services = options.services;
  registerSourceOffer(
    app,
    sourceOffer,
    services && {
      limiter: services.adapters.rateLimiter,
      ipOf: (c) => requestLimitIp(c.req.raw.headers, services.config.TRUSTED_PROXIES),
    },
  );
  // The caller's own public address, as this server sees it: the setup shows it to point a domain at, which a server
  // behind NAT can't tell by itself.
  app.get("/install/ip", (c) => {
    const ip = requestIp(c.req.raw.headers, services?.config.TRUSTED_PROXIES).replace(/^::ffff:/, "");
    c.header("cache-control", "no-store");
    return isIP(ip) && !isInternal(ip) ? c.text(ip) : c.text("Not found", 404);
  });
  for (const path of ["/install", "/install.sh"]) {
    app.get(path, (c) =>
      c.body(installScript, 200, { "content-type": "text/x-shellscript; charset=utf-8", "cache-control": "no-store" }),
    );
  }
  // The help pages moved to the public docs site: old links (`?lang=` or the browser's language) land on the same
  // page there; the browser keeps the #section across the redirect. Vary: a 301 is cached, by browsers and by a CDN
  // in front, and without `?lang=` the target is the browser's language.
  // TALOS: the pages are this server's own (`/docs`, `/docs/<page>` of its app, which reads the reader's language
  // itself), so an old link stays here instead of leaving for the original project's site.
  for (const path of ["/help", "/help/", "/help/:slug"]) {
    app.get(path, (c) => {
      const slug = c.req.param("slug");
      return c.redirect(slug && isHelpSlug(slug) ? `/docs/${slug}` : "/docs", 301);
    });
  }
  // The setup downloads it into a folder that has none: this build's, from any instance.
  app.get("/install/docker-compose.yml", (c) =>
    c.body(composeFile, 200, { "content-type": "application/yaml; charset=utf-8", "cache-control": "no-store" }),
  );
  // Kiri agent computers (ADR 0279): the override people download beside it.
  app.get("/install/docker-compose.kiri.yml", (c) =>
    c.body(kiriComposeFile, 200, { "content-type": "application/yaml; charset=utf-8", "cache-control": "no-store" }),
  );
  // The machine updater (`deploy/update/doug-update.sh`, docs/adr/doug-0063-update-from-the-app.md): served by the
  // server itself so no GitHub repository access or invitation is needed.
  app.get("/install/doug-update.sh", (c) =>
    c.body(updaterScript, 200, { "content-type": "text/x-shellscript; charset=utf-8", "cache-control": "no-store" }),
  );

  if (options.webDir) {
    // The build leaves a `.zst`, `.br` and `.gz` beside each text file (apps/web/vite-precompress.ts): sent from
    // memory as they are (`createPrecompressedStatic`), spending zero time reading or compressing per request.
    const assets = createPrecompressedStatic({ root: options.webDir });
    // Client-side routing: unknown non-API paths render the web app.
    const spa = createPrecompressedStatic({ root: options.webDir, path: "index.html" });
    const isApi = (path: string) => path.startsWith("/api/");
    const isSourceMap = (path: string) => /\.map(?:\.(?:zst|br|gz))?$/i.test(path);
    // TALOS: the setup the installer downloads (`install.sh`, ADR doug-0044), built into the image beside the web
    // app, so a server hands out the setup of its own build. Never the SPA when missing.
    const setupFile = join(options.webDir, "install", "setup.js");
    app.get("/install/setup.js", async (c) => {
      const file = Bun.file(setupFile);
      if (!(await file.exists())) return c.text("Not found", 404);
      return c.body(await file.text(), 200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-cache",
      });
    });
    // The runner bundle (ADR 0025): always revalidated, JavaScript, and never the SPA when missing.
    app.get("/runner/*", async (c) => {
      if (isSourceMap(c.req.path)) return c.text("Not found", 404, { "cache-control": "no-store" });
      const res = await assets(c, async () => {});
      if (!res) return c.text("Not found", 404);
      res.headers.set("cache-control", "no-cache");
      if (c.req.path.endsWith(".mjs")) res.headers.set("content-type", "text/javascript; charset=utf-8");
      return res;
    });
    // The service worker (browser push, ADR 0071): at the root so it controls the whole app, always
    // revalidated so a new deploy's worker takes over, JavaScript, and never the SPA when missing.
    app.get("/sw.js", async (c) => {
      const res = await assets(c, async () => {});
      if (!res) return c.text("Not found", 404);
      res.headers.set("cache-control", "no-cache");
      res.headers.set("content-type", "text/javascript; charset=utf-8");
      return res;
    });
    // Emails' pictures and font: fetched by mail clients and Gmail's image proxy, so readable without a
    // session and from any origin; never the SPA when missing. A changed picture gets a new name.
    app.get("/email/*", async (c) => {
      if (isSourceMap(c.req.path)) return c.text("Not found", 404, { "cache-control": "no-store" });
      const res = await assets(c, async () => {});
      if (!res) return c.text("Not found", 404);
      res.headers.set("cache-control", "public, max-age=31536000, immutable");
      res.headers.set("access-control-allow-origin", "*");
      return res;
    });
    // Hashed build files never change: the browser (and the Mac app's window) opens them from disk.
    // index.html is always revalidated, so a new deploy shows on the next open. So is the tab's icon: it keeps its
    // name, and with no header the browser keeps an old one for days, then swaps it mid-session on a later navigation.
    // So is release.json, what a new version brings (apps/web/vite-release-notes.ts).
    // No page of the app belongs in a search engine's index, whatever its status: sign-in pages and made-up
    // addresses all answer with the same page. A header, never a robots.txt: a crawler kept out can't read it.
    app.use("/*", async (c, next) => {
      await next();
      if (isApi(c.req.path)) return;
      const html = c.res.headers.get("content-type")?.startsWith("text/html");
      if (html) {
        c.res.headers.set("x-robots-tag", "noindex");
        // The page is read as the HTML it says it is, and a link out of it sends the other site only our origin
        // (nothing of a workspace's address). No Permissions-Policy: the camera, the microphone and the screen
        // are the app's own features (calls, voice messages, recordings) and one would only get in their way.
        c.res.headers.set("x-content-type-options", "nosniff");
        c.res.headers.set("referrer-policy", "strict-origin-when-cross-origin");
      }
      if (!c.res.ok || c.res.headers.has("cache-control")) return;
      if (html || c.req.path === "/favicon.svg" || c.req.path === "/favicon.ico" || c.req.path === "/release.json")
        c.res.headers.set("cache-control", "no-cache");
      else if (c.req.path.startsWith("/assets/"))
        c.res.headers.set("cache-control", "public, max-age=31536000, immutable");
    });
    // The app's page says the reader's language (`http/page-lang.ts`): its own address is asked before `assets`, which
    // would send the file as built.
    if (services && !options.client && landingPageOn(services.config)) {
      app.on("GET", ["/", "/empresas", "/empresas/"], publicLanding(options.webDir, services));
    }
    const page = createLocalizedPage(join(options.webDir, "index.html"));
    app.on("GET", ["/", "/index.html"], async (c, next) => (await page(c)) ?? next());
    app.use("/*", (c, next) => (isApi(c.req.path) || isSourceMap(c.req.path) ? next() : assets(c, next)));
    // A build file that isn't here (asked by a page from before a deploy) is a 404, never index.html: the boot fallback
    // and `vite:preloadError` then load the new version. No CDN keeps the 404.
    app.get("/assets/*", (c) => c.text("Not found", 404, { "cache-control": "no-store" }));
    // Source maps are never served from static roots even if present in WEB_DIR; workspace routes keep working.
    app.get("/*", (c, next) =>
      /^\/[^/]+\.map(?:\.(?:zst|br|gz))?$/i.test(c.req.path)
        ? c.text("Not found", 404, { "cache-control": "no-store" })
        : next(),
    );
    // Files crawlers and agents ask every site for: one this build doesn't ship is a 404, never index.html with a 200.
    // Exact addresses at the root, never a pattern: an address inside a workspace may end like a file (a wiki page's
    // slug), and the router tests a pattern against the rest of the path, not one segment.
    const crawlerFiles = [
      "/robots.txt",
      "/llms.txt",
      "/llms-full.txt",
      "/ads.txt",
      "/app-ads.txt",
      "/humans.txt",
      "/security.txt",
      "/sitemap.xml",
      "/sitemap_index.xml",
      "/sitemap-index.xml",
    ];
    app.on("GET", crawlerFiles, (c) => c.text("Not found", 404));
    // A shared bot's or skill's link (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10): the app's page
    // with the item's title and description where a chat app reads its preview. Anything amiss is the plain page.
    if (options.services) {
      const { db, config, adapters, extras } = options.services;
      const indexFile = join(options.webDir, "index.html");
      app.get("/s/:shareId", async (c, next) => {
        const ip = requestLimitIp(c.req.raw.headers, config.TRUSTED_PROXIES);
        if (!(await adapters.rateLimiter.consume(`marketplace-share:${ip}`, SHARED_ITEM_PER_IP)).allowed) return next();
        const shareId = c.req.param("shareId");
        const feed = marketplaceFeedSourceOf(config, extras?.marketplaceFeedFetch);
        const [item, file] = [
          await sharedMarketplaceItem({ db, feed }, shareId).catch(() => null),
          Bun.file(indexFile),
        ];
        if (!item || !(await file.exists())) return next();
        const html = withSharedPreview(await file.text(), {
          title: item.authorName ? `${item.name} · ${item.authorName}` : item.name,
          description: previewLine(item.summary || item.description || item.bot?.role || ""),
          url: shareUrl(config.PUBLIC_URL, shareId),
        });
        return c.html(html, 200, { "cache-control": "no-cache" });
      });
    }
    app.get("/*", async (c, next) => (isApi(c.req.path) ? next() : ((await page(c)) ?? spa(c, next))));
  }

  return app;
}
