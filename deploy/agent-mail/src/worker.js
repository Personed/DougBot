/**
 * TALOS agents' mailboxes: the Cloudflare Email Worker (docs/adr/doug-0134-agent-mailbox.md).
 *
 * Every message sent to the domain (Email Routing's catch-all points here) goes, untouched, to the TALOS server
 * as one signed request: `POST {TALOS_URL}/api/webhooks/agent-mail`, the raw message as the body. The server keeps
 * it, and wakes the agent whose address it is. This Worker keeps nothing but a message the server couldn't take yet
 * (in the `PENDING` R2 bucket, tried again every few minutes for three days).
 *
 * Settings: `TALOS_URL` (a var: the server's address) and `TALOS_SECRET` (a secret: the server's
 * `AGENT_MAIL_SECRET`). Bindings: `PENDING` (R2, optional but set by `install.sh`).
 */

/** Above Email Routing's own limit, with room for the encoding; the server takes up to this too. */
const MAX_BYTES = 40 * 1024 * 1024;
/** How long a message the server couldn't take is tried again. */
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const PREFIX = "pending/";

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** The signature the server checks (`signAgentMail` in `packages/adapters/src/agent-mail.ts`). */
export async function sign(secret, timestamp, delivery, to, body) {
  const digest = hex(await crypto.subtle.digest("SHA-256", body));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const text = `v1.${timestamp}.${delivery}.${to.toLowerCase()}.${digest}`;
  return `v1=${hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)))}`;
}

/**
 * Hands one message to the server: `delivered`, `unknown` (no mailbox has the address: bounce it), `refused` (too
 * large) or `failed` (try again later: the server is down, or the secrets don't match yet).
 */
const warnedLegacy = new Set();

/** TALOS's setting first, then the install's former DougBot name; the deprecation warning names no value. */
function setting(env, canonical, legacy) {
  if (env[canonical]) return env[canonical];
  if (!env[legacy]) return undefined;
  if (!warnedLegacy.has(legacy)) {
    warnedLegacy.add(legacy);
    console.log(`agent mail: ${legacy} is deprecated; use ${canonical}`);
  }
  return env[legacy];
}

export async function deliver(env, { delivery, to, from, raw }, fetcher = fetch) {
  const url = setting(env, "TALOS_URL", "DOUGBOT_URL");
  const secret = setting(env, "TALOS_SECRET", "DOUGBOT_SECRET");
  if (!url || !secret) return "failed";
  const timestamp = String(Math.floor(Date.now() / 1000));
  let res;
  try {
    res = await fetcher(`${url.replace(/\/$/, "")}/api/webhooks/agent-mail`, {
      method: "POST",
      headers: {
        "content-type": "message/rfc822",
        "user-agent": "talos-agent-mail/1",
        "x-agent-mail-timestamp": timestamp,
        "x-agent-mail-delivery": delivery,
        "x-agent-mail-to": to,
        "x-agent-mail-from": from ?? "",
        "x-agent-mail-signature": await sign(secret, timestamp, delivery, to, raw),
      },
      body: raw,
    });
  } catch (error) {
    console.log("agent mail: server unreachable", String(error));
    return "failed";
  }
  if (res.ok) return "delivered";
  if (res.status === 404) return "unknown";
  if (res.status === 413) return "refused";
  console.log("agent mail: server answered", res.status);
  return "failed";
}

/** Kept to try again; without the bucket the message is refused for now, and the sender's server tries again. */
async function keep(env, message) {
  if (!env.PENDING) throw new Error("the server couldn't take the message and no PENDING bucket is bound");
  await env.PENDING.put(`${PREFIX}${message.delivery}`, message.raw, {
    customMetadata: { to: message.to, from: message.from ?? "", first: String(Date.now()) },
  });
}

/** Tries again every message kept, oldest first; one the server took, bounced or that is too old is let go. */
export async function retryPending(env, fetcher = fetch, now = Date.now()) {
  if (!env.PENDING) return { delivered: 0, kept: 0, dropped: 0 };
  const counts = { delivered: 0, kept: 0, dropped: 0 };
  let cursor;
  do {
    const page = await env.PENDING.list({ prefix: PREFIX, cursor, include: ["customMetadata"] });
    for (const item of page.objects) {
      const object = await env.PENDING.get(item.key);
      if (!object) continue;
      const meta = object.customMetadata ?? item.customMetadata ?? {};
      const raw = new Uint8Array(await object.arrayBuffer());
      const delivery = item.key.slice(PREFIX.length);
      const outcome = await deliver(env, { delivery, to: meta.to ?? "", from: meta.from ?? "", raw }, fetcher);
      if (outcome === "failed" && now - Number(meta.first ?? now) < KEEP_MS) {
        counts.kept++;
        continue;
      }
      if (outcome === "delivered") counts.delivered++;
      else {
        counts.dropped++;
        console.log("agent mail: let go", delivery, outcome);
      }
      await env.PENDING.delete(item.key);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return counts;
}

export default {
  async email(message, env) {
    if (message.rawSize > MAX_BYTES) {
      message.setReject("Message too large");
      return;
    }
    const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
    const delivery = crypto.randomUUID();
    const to = String(message.to ?? "").toLowerCase();
    const from = String(message.from ?? "");
    const outcome = await deliver(env, { delivery, to, from, raw });
    if (outcome === "unknown") message.setReject("This address does not exist");
    else if (outcome === "refused") message.setReject("Message too large");
    else if (outcome === "failed") await keep(env, { delivery, to, from, raw });
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(retryPending(env).then((c) => console.log("agent mail: retried", JSON.stringify(c))));
  },

  /** Only says it runs: nothing is read here. */
  async fetch() {
    return new Response("TALOS agent mail\n", { headers: { "content-type": "text/plain" } });
  },
};
