import { importFcmSigningKey, readCapped } from "@talos/adapters";
import { type Config, loadConfig } from "@talos/config";

async function probe(origin: string, http: typeof fetch): Promise<string | null> {
  try {
    const response = await http(`${origin}/api/push-relay/v1/send`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ messages: [] }),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    const bytes = await readCapped(response, 4096);
    if (response.status !== 401) return `expected 401 unauthorized, got HTTP ${response.status}`;
    const body = bytes && JSON.parse(new TextDecoder().decode(bytes));
    if (body?.error?.code !== "unauthorized") return "401 without the relay's unauthorized error";
    return null;
  } catch {
    return "could not reach the relay or read its JSON response";
  }
}

export async function checkAndroidPushRelay(config: Config, http: typeof fetch): Promise<string | null> {
  if (config.SERVER_ROLE === "worker") return "run on the API server, not a worker";
  if (config.PUSH_RELAY_SERVE !== "on") return "PUSH_RELAY_SERVE is not on";
  if (!config.FIREBASE_SERVICE_ACCOUNT) return "Android requires FIREBASE_SERVICE_ACCOUNT, even with APNs enabled";
  try {
    await importFcmSigningKey(config.FIREBASE_SERVICE_ACCOUNT.privateKey);
  } catch {
    return "FIREBASE_SERVICE_ACCOUNT has no usable RSA signing key";
  }
  const site = new URL(config.PUBLIC_URL);
  if (site.protocol !== "https:") return "PUBLIC_URL must be the relay's public HTTPS address";
  const local = await probe(`http://127.0.0.1:${config.PORT}`, http);
  if (local) return `local API: ${local}`;
  const remote = await probe(site.origin, http);
  return remote ? `local API OK, check PUBLIC_URL and proxy: ${remote}` : null;
}

if (import.meta.main) {
  let failure: string | null;
  try {
    failure = await checkAndroidPushRelay(loadConfig(), fetch);
  } catch {
    failure = "invalid server configuration";
  }
  if (failure) {
    console.error(`Android push relay: ${failure}`);
    process.exitCode = 1;
  } else {
    console.log(
      "Android push relay: RSA key loaded, local and public API returned 401 unauthorized. FCM not contacted.",
    );
  }
}
