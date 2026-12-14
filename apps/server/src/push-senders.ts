import {
  type ApnsKey,
  createApnsPushSender,
  createFcmPushSender,
  createPhonePushSender,
  createRelayPushSender,
  type KeyWrapper,
  type LiveActivitySender,
  type PushSender,
} from "@talos/adapters";
import type { Config } from "@talos/config";
import type { Database } from "@talos/db";
import { relayCredentials } from "@talos/engine";

/** The config a server's own phone credentials come from. */
type PushConfig = Pick<
  Config,
  | "FIREBASE_SERVICE_ACCOUNT"
  | "APNS_KEY"
  | "APNS_KEY_ID"
  | "APNS_TEAM_ID"
  | "APNS_APP_IDS"
  | "PUSH_SENDER"
  | "PUSH_RELAY_URL"
  | "PUBLIC_URL"
>;

/** This server's APNs key (ADR 0178): only with the key, its id and the team together. */
export function apnsKeyOf(config: PushConfig): ApnsKey | null {
  const { APNS_KEY: key, APNS_KEY_ID: keyId, APNS_TEAM_ID: teamId } = config;
  return key && keyId && teamId ? { key, keyId, teamId } : null;
}

/** Which of the three APNs variables are set while another is missing: the key does nothing until all are. */
export function apnsKeyGaps(config: PushConfig): string[] {
  const set = { APNS_KEY: config.APNS_KEY, APNS_KEY_ID: config.APNS_KEY_ID, APNS_TEAM_ID: config.APNS_TEAM_ID };
  const missing = Object.entries(set).flatMap(([name, value]) => (value ? [] : [name]));
  return missing.length === Object.keys(set).length ? [] : missing;
}

/**
 * The senders this server has credentials for: Firebase (Android, ADR 0152) and APNs (iPhone, ADR 0178), and with
 * APNs the Live Activities' (docs/adr/doug-0021-lock-screen.md), on the same connection and provider token.
 */
export function directPushSenders(
  config: PushConfig,
  http?: typeof fetch,
): {
  android: PushSender | null;
  ios: PushSender | null;
  liveActivities: LiveActivitySender | null;
} {
  const account = config.FIREBASE_SERVICE_ACCOUNT;
  const key = apnsKeyOf(config);
  const ios = key ? createApnsPushSender({ key, appIds: config.APNS_APP_IDS }) : null;
  return {
    android: account ? createFcmPushSender({ serviceAccount: account, fetch: http }) : null,
    ios,
    liveActivities: ios?.liveActivities ?? null,
  };
}

/**
 * Live Activities go only straight to Apple: through the push relay (or with iPhone pushes off) there are none, and
 * the app is told so before it starts one.
 */
export function liveActivitySender(
  direct: { liveActivities: LiveActivitySender | null },
  iosMode: "direct" | "relay" | "off",
): LiveActivitySender | null {
  return iosMode === "direct" ? direct.liveActivities : null;
}

/** The push relay's own sender (`PUSH_RELAY_SERVE`): both platforms it has credentials for, or null with neither. */
export function relayServeSender(direct: { android: PushSender | null; ios: PushSender | null }): PushSender | null {
  return direct.android || direct.ios ? createPhonePushSender(direct) : null;
}

/** Whether the push relay this server would send through (`PUSH_RELAY_URL`) is this server itself (`PUBLIC_URL`). */
export function relayIsThisServer(config: Pick<PushConfig, "PUSH_RELAY_URL" | "PUBLIC_URL">): boolean {
  try {
    return new URL(config.PUSH_RELAY_URL).host === new URL(config.PUBLIC_URL).host;
  } catch {
    return false;
  }
}

/**
 * How this server sends one platform's pushes: `PUSH_SENDER`, with `auto` resolved by its own credentials. The
 * server that is the relay has nowhere to pass on a platform it holds no credentials for: `auto` sends none there
 * rather than calling itself for each push to hear that it sends none (ADR 0178).
 */
export function phonePushMode(config: PushConfig, own: PushSender | null): "direct" | "relay" | "off" {
  if (config.PUSH_SENDER !== "auto") return config.PUSH_SENDER;
  if (own) return "direct";
  return relayIsThisServer(config) ? "off" : "relay";
}

export function createServerPushSenders(
  config: PushConfig,
  options: { db: Database; keyWrappers: () => KeyWrapper[]; version: string; fetch?: typeof fetch },
) {
  const direct = directPushSenders(config, options.fetch);
  const pushModes = {
    android: phonePushMode(config, direct.android),
    ios: phonePushMode(config, direct.ios),
  };
  const relayed =
    pushModes.android === "relay" || pushModes.ios === "relay"
      ? createRelayPushSender({
          url: config.PUSH_RELAY_URL,
          credentials: relayCredentials(options.db, options.keyWrappers, config.PUSH_RELAY_URL),
          version: options.version,
          fetch: options.fetch,
        })
      : null;
  const phoneSender = (platform: "android" | "ios") =>
    pushModes[platform] === "direct" ? direct[platform] : pushModes[platform] === "relay" ? relayed : null;
  const push = createPhonePushSender({ android: phoneSender("android"), ios: phoneSender("ios") });
  return { direct, pushModes, relayed, push, pushRelaySender: relayServeSender(direct) };
}
