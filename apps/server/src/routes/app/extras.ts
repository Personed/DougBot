import type { PushSender, ZimMediaTransport } from "@dougbot/adapters";
import type { ArtifactDeps } from "@dougbot/engine/artifacts";
import type { BrowserLive } from "@dougbot/engine/browser/live";
import type { McpConnect } from "@dougbot/engine/connectors/mcp";
import type { ContextDeps } from "@dougbot/engine/context/summaries";
import type { FixedIp } from "@dougbot/engine/fixed-ip";
import type { ModelGateway } from "@dougbot/engine/gateway";
import type { GifKey } from "@dougbot/engine/gif-key";
import type { GitHubAppSettings } from "@dougbot/engine/git/github-app-settings";
import type { GitProxyDeps } from "@dougbot/engine/git/proxy";
import type { HouseAi } from "@dougbot/engine/house-ai";
import type { JevKey } from "@dougbot/engine/jev-key";
import type { LiveDeps, LiveDocs } from "@dougbot/engine/live/docs";
import type { LiveVoiceDeps } from "@dougbot/engine/live-voice";
import type { MeetingDeps } from "@dougbot/engine/meetings";
import type { MeetingHubDeps } from "@dougbot/engine/meetings-hub";
import type { ResolveHost } from "@dougbot/engine/net-guard";
import type { PhoneDeps } from "@dougbot/engine/phone-calls";
import type { RouterDeps } from "@dougbot/engine/router";
import type { SandboxDeps } from "@dougbot/engine/sandbox";
import type { SpeechSettings } from "@dougbot/engine/speech-settings";
import type { StorageDeps } from "@dougbot/engine/storage";
import type { StreamBroker } from "@dougbot/engine/streams";
import type { VideoReviewDeps } from "@dougbot/engine/video-reviews";
import type { VoiceDeps } from "@dougbot/engine/voice";
import type { WalletViewDeps } from "@dougbot/engine/wallet/view";
import type { WhatsAppAgentDeps } from "@dougbot/engine/whatsapp/agent";
import type { GoogleSignIn } from "../google-relay";
import type { WalletRelayServiceDeps } from "../wallet-relay/kit";

/**
 * Backend services the app API needs beyond the core deps (owned by the
 * backend; extended per phase). Everything is optional so tests and the web
 * app's own routes don't have to provide them.
 */
export interface AppExtras {
  /** Outbound HTTP: OAuth token exchanges, provider key checks (tests inject a fake). */
  http?: typeof fetch;
  /** How to open MCP sessions (tests: in-process servers). */
  mcpConnect?: McpConnect;
  /** DNS for the SSRF guard on URLs people type (tests: fake). */
  resolveHost?: ResolveHost;
  /** Query embeddings for search (the Model Gateway's `embed`, which records usage). */
  embed?: ModelGateway["embed"];
  /** Context deps (cheap-model calls such as schedule parsing). */
  context?: ContextDeps;
  /** Org storage settings and the blob resolver (Drive, artifacts). */
  storage?: StorageDeps;
  artifacts?: ArtifactDeps;
  /** Agents' computers (ADR 0025): the machine hub, Run code settings and git; null/absent = none on this server. */
  sandbox?: SandboxDeps | null;
  /** The git proxy for agents' computers (ADR 0024); absent = off. */
  gitProxy?: GitProxyDeps;
  /** Outbound HTTP to GitHub for the desktop app's releases (ADR 0036; tests inject a fake GitHub). */
  desktopFetch?: typeof fetch;
  /** The published image's registry and GitHub's compare, for the owner's update button (tests fake them). */
  updateFetch?: typeof fetch;
  /** Tests: the Marketplace feed's server answered by a fake (docs/adr/doug-0151-marketplace-feed.md). */
  marketplaceFeedFetch?: typeof fetch;
  /** The agent browser's live view (ADR 0040): handoff changes switch its stream; absent = handoffs only. */
  browserLive?: BrowserLive;
  /** Agents' desktop and terminal streams on this server (ADR 0058): who watches; absent = none counted. */
  streams?: StreamBroker;
  /** The router of messages nobody mentioned ("Responder agora" routes one again); null/absent = routing off. */
  router?: RouterDeps | null;
  /**
   * The push relay's sender (ADR 0152, ADR 0178, `PUSH_RELAY_SERVE`): Firebase and APNs; absent = one made from
   * `FIREBASE_SERVICE_ACCOUNT` and `APNS_KEY`, null = no relay.
   */
  pushRelaySender?: PushSender | null;
  /**
   * Google for the sign-in relay (docs/adr/doug-0061-google-relay.md, `GOOGLE_RELAY_SERVE`); absent = Better Auth's
   * Google provider with `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
   */
  googleSignIn?: GoogleSignIn;
  /** The installation's Jev key, for its owner's routes (ADR 0073); absent = those routes answer 404. */
  jevKey?: JevKey;
  /** Calls to the Jev relay (docs/adr/doug-0105-jev-courtesy-relay.md): the courtesy week's ticket trade, and on
   * DougBot's own site the relayed calls to TypeSafe. Absent = the global `fetch`. */
  jevRelayFetch?: typeof fetch;
  /**
   * The installation's GIPHY key, for its owner's routes (ADR 0091, amended 2026-10-31); absent (DougBot's own
   * servers) = those routes answer 404.
   */
  gifKey?: GifKey;
  /** The server's GitHub App (ADR 0156): env or made from Settings; absent = `GITHUB_APP_*` alone. */
  githubApp?: GitHubAppSettings;
  /** Speech engines and what voice messages need (ADR 0100); absent: no voice messages. */
  speech?: SpeechSettings;
  voice?: VoiceDeps;
  /** Live voice with GPT-Live (ADR doug-0006): keys, sessions and voice rooms; absent: those routes answer 404. */
  liveVoice?: LiveVoiceDeps;
  /** The house AI (docs/adr/doug-0047-house-ai.md); null or absent: this server has none. */
  house?: HouseAi | null;
  /**
   * Doug Wallet (docs/adr/doug-0135-doug-wallet.md): the wallet, its charges and the hooks of who pays each service;
   * null or absent: this server has no wallet (`off`), and its routes answer 404 `wallet.off`.
   */
  wallet?: WalletViewDeps | null;
  /** The wallet relay's way to the wallet service (`WALLET_RELAY_SERVE`); absent: signed with `ZIM_MEDIA_*` (tests fake it). */
  walletRelayTransport?: ZimMediaTransport;
  /** What each of the wallet relay's service routers needs (its house key, its client), filled where each is wired. */
  walletRelayServices?: WalletRelayServiceDeps;
  /** The fixed Brazilian IP (docs/adr/doug-0075-ip-fixo.md); absent: built without it (its view says unavailable). */
  fixedIp?: FixedIp;
  /** Phone calls through owners' lines (docs/adr/doug-0035-phone-calls.md). */
  phone?: PhoneDeps;
  /** External meeting bot sessions (docs/adr/doug-0126-meeting-bot.md); absent = built from `adapters.meeting`. */
  meetings?: MeetingDeps;
  /** The Meetings hub (docs/adr/doug-0127-meetings-hub.md); absent = built from the other deps. */
  meetingsHub?: MeetingHubDeps;
  /** Videos sent for the team's review (docs/adr/doug-0007-video-review.md); absent: those routes answer 404. */
  videoReviews?: VideoReviewDeps;
  /**
   * What the number's agent thinks with (its Model Gateway and computers, the speech engines), for drafting a number's
   * instructions from a direction (docs/adr/doug-0004-whatsapp-bridge.md, addendum 2026-11-17); absent: no gateway.
   */
  whatsappAgent?: WhatsAppAgentDeps;
  /** Live files (ADR 0196): the documents this process hosts; absent: their routes answer 500. */
  live?: LiveDocs;
  /** What the live files' engine functions take (creating one, its pictures, office files, ADR 0198). */
  liveDeps?: LiveDeps;
}
