import { createHash, randomBytes } from "node:crypto";
import { safeRedirect } from "@dougbot/client/lib/guards";
import { decryptCredential } from "@dougbot/engine/credentials";
import { aesGcmDecrypt, aesGcmEncrypt, deriveSecret } from "@dougbot/engine/crypto";
import { NotFoundError, ValidationError } from "@dougbot/engine/errors";
import { type JevKey, type JevKeyView, jevMonth } from "@dougbot/engine/jev-key";
import { JEV_TRIAL_CALLBACK_PATH, JEV_TRIAL_KEY } from "@dougbot/engine/jev-relay";
import { pinnedOwner, requirePermission } from "@dougbot/engine/organizations";
import { isAgentesCloud } from "@dougbot/engine/telemetry";
import { nanoUsdToUsd } from "@dougbot/providers";
import { createRoute, z } from "@hono/zod-openapi";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { apiError, errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, requireSession, security, signInFirst } from "./context";

const tags = ["System"];

const Jev = z
  .object({
    source: z.enum(["env", "settings", "trial"]).nullable().openapi({
      description:
        "`env`: `TYPESAFE_API_KEY`, read-only here. `settings`: added here. `trial`: DougBot's courtesy week, while no key is set. Null: none.",
    }),
    via: z.enum(["typesafe", "openrouter", "relay"]).nullable().openapi({
      description:
        "Who the key is from: Jev is called and paid through TypeSafe, through OpenRouter with an OpenRouter key, or through DougBot's relay during the courtesy week. Null: no key, or a saved one this server can't open.",
    }),
    hint: z.string().nullable().openapi({ description: "The key's last 4 characters. The key is never returned." }),
    state: z.enum(["off", "ok", "invalid", "no_credit"]).openapi({
      description:
        "What its owner can fix: TypeSafe or OpenRouter refused the key, or its account is out of credit. Else `ok`.",
    }),
    month: z
      .object({ decisions: z.number().int(), costUsd: z.number() })
      .openapi({ description: "Jev's calls this month (UTC), every workspace on the server together." }),
    trial: z.object({ email: z.string(), endsAt: z.string(), ended: z.boolean() }).nullable().openapi({
      description:
        "DougBot's courtesy week of Jev (docs/adr/doug-0105-jev-courtesy-relay.md), tied to a DougBot account: in use while no key is set and it hasn't ended. Null: never started here.",
    }),
    trialOffered: z.boolean().openapi({
      description:
        "Whether the owner may start the courtesy week: the relay is on, no key is in the environment, none started.",
    }),
    wallet: z.boolean().openapi({
      description:
        "Nothing of the installation's is set and Doug Wallet answers Jev here, each workspace paying its own calls (docs/adr/doug-0135-doug-wallet.md §8.4).",
    }),
  })
  .openapi("JevKey");

const TrialStart = z.object({
  redirect: z.string().max(2048).optional().openapi({ description: "The app's path to come back to (Settings)." }),
});

const ApiKey = z.union([
  z.object({
    apiKey: z.string().trim().min(8).max(512).openapi({
      description:
        "A TypeSafe key, or an OpenRouter key (`sk-or-…`), checked with a tiny Jev call before it is stored. Printable ASCII with no spaces, else 422 `jev_key_invalid` before any check, like a key that is refused.",
    }),
  }),
  z.object({
    orgId: z.uuid(),
    credentialId: z.uuid().openapi({
      description:
        "An OpenRouter key the workspace already has (Provider keys), copied as Jev's key. Needs `manage_credentials` there; 404 for a key that isn't the workspace's, is revoked or isn't OpenRouter's.",
    }),
  }),
]);

/** Limits checking keys through this server, so it can't test keys in bulk. */
const WRITES = { limit: 10, windowMs: 60_000 };

const notFound = "404 for everyone but the installation's pinned owner (ADR 0073), and on DougBot itself.";

/** The courtesy week's start, kept sealed in this browser until DougBot sends it back (10 minutes). */
const TRIAL_COOKIE = "dougbot_jev_trial";
const TRIAL_COOKIE_PATH = "/api/app/jev/trial";
const TRIAL_STATE_MS = 10 * 60_000;
const TRIAL_SEAL_AAD = "jev-trial-state";
const REDEEM_TIMEOUT_MS = 10_000;

interface TrialState {
  state: string;
  verifier: string;
  redirect: string;
  expiresAt: number;
}

/** What the relay answers for a ticket. */
const Redeemed = z.object({
  token: z.string().min(10).max(300),
  endsAt: z.iso.datetime({ offset: true }),
  email: z.string().max(254),
});
const tooMany = { 429: errorResponse("Too many tries (`rate_limited`)") };

/** The installation's Jev key (ADR 0073): only its pinned owner, and never on DougBot's own servers. */
export function jevRoutes(deps: AppDeps) {
  const { db, config } = deps;
  const app = createAppRouter(deps);
  // DougBot sends the browser back here: signed out, the sign-in page first.
  app.use(JEV_TRIAL_CALLBACK_PATH.replace("/api/app", ""), signInFirst(deps.auth, config.PUBLIC_URL));
  app.use("/jev", requireSession(deps.auth));
  app.use("/jev/*", requireSession(deps.auth));

  const ownerOnly = async (userId: string): Promise<JevKey> => {
    const jev = deps.extras?.jevKey;
    if (!jev || isAgentesCloud(config.PUBLIC_URL) || (await pinnedOwner(db)) !== userId) throw new NotFoundError();
    return jev;
  };
  const allowed = async (userId: string) => (await deps.adapters.rateLimiter.consume(`jev:${userId}`, WRITES)).allowed;
  const withMonth = async (view: JevKeyView) => {
    const month = await jevMonth(db);
    return { ...view, month: { decisions: month.decisions, costUsd: nanoUsdToUsd(month.costNanoUsd) } };
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/jev",
      tags,
      summary: "The installation's Jev key: where it comes from, its last 4 characters and its state",
      description: notFound,
      security,
      responses: { 200: json(Jev), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const jev = await ownerOnly(c.get("user").id);
      return c.json(await withMonth(await jev.view()), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/jev",
      tags,
      summary: "Add or replace the Jev key",
      description: `${notFound} A TypeSafe key, or an OpenRouter key (pasted, or the workspace's own) that calls the same Jev through OpenRouter. Checked first: a refused key is not stored (422 \`jev_key_invalid\`). 409 \`jev_key_env\` while \`TYPESAFE_API_KEY\` is set. Recorded in every workspace's audit log, with the key's last 4 characters.`,
      security,
      request: { body: body(ApiKey) },
      responses: {
        200: json(Jev),
        ...errors,
        422: errorResponse("TypeSafe or OpenRouter refused the key, or it can't be one (`jev_key_invalid`)"),
        ...tooMany,
      },
    }),
    async (c) => {
      const user = c.get("user");
      const jev = await ownerOnly(user.id);
      if (!(await allowed(user.id))) return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      const input = c.req.valid("json");
      let apiKey: string;
      let from: { orgId: string; credentialId: string } | undefined;
      if ("apiKey" in input) apiKey = input.apiKey;
      else {
        // The workspace's own OpenRouter key: its admins may already spend it, so its owner may hand it to Jev.
        await requirePermission(db, user.id, input.orgId, "manage_credentials");
        const keyWrappers = [deps.adapters.keyWrapper, ...deps.adapters.legacyKeyWrappers];
        const credential = await decryptCredential(db, keyWrappers, input.orgId, input.credentialId);
        if (credential?.provider !== "openrouter" || credential.options?.endpoint) throw new NotFoundError();
        apiKey = credential.apiKey;
        from = { orgId: input.orgId, credentialId: input.credentialId };
      }
      try {
        return c.json(await withMonth(await jev.save(apiKey, user.id, from)), 200);
      } catch (error) {
        if (error instanceof ValidationError && error.code === "jev_key_invalid") {
          return apiError(c, 422, error.code, error.message);
        }
        throw error;
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/jev/check",
      tags,
      summary: "Check the Jev key again, with TypeSafe or OpenRouter",
      description: `${notFound} An answer that says nothing about the key (a limit, an outage) leaves its state as it was.`,
      security,
      responses: { 200: json(Jev), 401: errors[401], 404: errors[404], ...tooMany },
    }),
    async (c) => {
      const user = c.get("user");
      const jev = await ownerOnly(user.id);
      if (!(await allowed(user.id))) return apiError(c, 429, "rate_limited", "Too many tries. Wait a minute.");
      return c.json(await withMonth(await jev.check()), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/jev",
      tags,
      summary: "Remove the Jev key",
      description: `${notFound} 409 \`jev_key_env\` while \`TYPESAFE_API_KEY\` is set. Recorded in every workspace's audit log.`,
      security,
      responses: { 200: json(Jev), 401: errors[401], 404: errors[404], 409: errors[409] },
    }),
    async (c) => {
      const user = c.get("user");
      const jev = await ownerOnly(user.id);
      return c.json(await withMonth(await jev.remove(user.id)), 200);
    },
  );

  const sealKey = () => Buffer.from(deriveSecret(config.AGENTES_SECRET, "jev-trial"), "hex");
  const secure = config.PUBLIC_URL.startsWith("https://");
  const cookie = { httpOnly: true, secure, sameSite: "Lax" as const, path: TRIAL_COOKIE_PATH };
  const ownOrigin = new URL(config.PUBLIC_URL).origin;

  app.openapi(
    createRoute({
      method: "post",
      path: "/jev/trial/start",
      tags,
      summary: "Start DougBot's courtesy week of Jev: where to send the browser to consent",
      description: `${notFound} Also 404 when the courtesy week is off (\`JEV_RELAY_URL=off\`). The answer's \`url\` is DougBot's consent page; once the owner signs in there with a DougBot account and consents, the browser comes back to \`${JEV_TRIAL_CALLBACK_PATH}\`, which keeps the week here.`,
      security,
      request: { body: body(TrialStart) },
      responses: { 200: json(z.object({ url: z.string() })), ...errors },
    }),
    async (c) => {
      const jev = await ownerOnly(c.get("user").id);
      if (!jev.relayUrl) throw new NotFoundError();
      const state = randomBytes(32).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      const kept: TrialState = {
        state,
        verifier,
        redirect: safeRedirect(c.req.valid("json").redirect) ?? "/",
        expiresAt: Date.now() + TRIAL_STATE_MS,
      };
      setCookie(c, TRIAL_COOKIE, aesGcmEncrypt(sealKey(), Buffer.from(JSON.stringify(kept)), TRIAL_SEAL_AAD), {
        ...cookie,
        maxAge: TRIAL_STATE_MS / 1000,
      });
      const params = new URLSearchParams({
        return: `${ownOrigin}${JEV_TRIAL_CALLBACK_PATH}`,
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      });
      return c.json({ url: `${jev.relayUrl}/jev-cortesia?${params}` }, 200);
    },
  );

  // DougBot's consent page sends the browser back here with a ticket, traded server to server for the week.
  app.get("/jev/trial/callback", async (c) => {
    const jev = await ownerOnly(c.get("user").id);
    const sealed = getCookie(c, TRIAL_COOKIE);
    deleteCookie(c, TRIAL_COOKIE, cookie);
    let kept: TrialState | null = null;
    try {
      kept = sealed
        ? (JSON.parse(aesGcmDecrypt(sealKey(), sealed, TRIAL_SEAL_AAD).toString("utf8")) as TrialState)
        : null;
    } catch {
      kept = null;
    }
    const back = (result: string) => {
      const to = new URL(kept?.redirect ?? "/", ownOrigin);
      to.searchParams.set("jev_trial", result);
      return c.redirect(`${to.pathname}${to.search}`, 302);
    };
    const state = c.req.query("state");
    if (!kept || kept.expiresAt <= Date.now() || !state || state !== kept.state) return back("expired");
    const ticket = c.req.query("ticket");
    if (!jev.relayUrl || !ticket || !JEV_TRIAL_KEY.test(ticket)) return back("failed");
    const res = await (deps.extras?.jevRelayFetch ?? fetch)(`${jev.relayUrl}/api/jev-relay/v1/redeem`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket, code_verifier: kept.verifier, origin: ownOrigin }),
      signal: AbortSignal.timeout(REDEEM_TIMEOUT_MS),
    }).catch(() => null);
    if (!res?.ok) return back("failed");
    const parsed = Redeemed.safeParse(await res.json().catch(() => null));
    if (!parsed.success) return back("failed");
    await jev.saveTrial(parsed.data, c.get("user").id);
    return back("started");
  });

  app.openapi(
    createRoute({
      method: "delete",
      path: "/jev/trial",
      tags,
      summary: "Stop using DougBot's courtesy week here",
      description: `${notFound} DougBot still counts the week as started for its account: it never starts again.`,
      security,
      responses: { 200: json(Jev), 401: errors[401], 404: errors[404] },
    }),
    async (c) => {
      const user = c.get("user");
      const jev = await ownerOnly(user.id);
      return c.json(await withMonth(await jev.removeTrial(user.id)), 200);
    },
  );

  return app;
}
