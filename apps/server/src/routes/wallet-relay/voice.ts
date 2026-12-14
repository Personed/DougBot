import type { Config } from "@talos/config";
import { openPhoneRelay, phoneRelayWaiting } from "@talos/engine";
import {
  RELAY_VOICE_LIMITS,
  type RelayPipe,
  type RelayVoice,
  type RelayVoiceRefusal,
} from "@talos/engine/live-voice-wallet";
import { authenticateWalletRelay, isUuid, relayWalletKey, walletRelayRequestAllowed } from "@talos/engine/wallet/relay";
import {
  GEMINI_LIVE_MODEL,
  geminiVoiceCostForSeconds,
  HOUSE_VOICE_MODEL,
  LIVE_VOICE_MODEL,
  LIVE_VOICE_NANO_USD_PER_SECOND,
} from "@talos/providers/live-voice";
import { relayError, requireOrg, type WalletRelayDeps, type WalletRelayHints, walletRelayRouter } from "./kit";
import { WALLET_RELAY_PHONE_AUDIO_PATH } from "./phone";

/**
 * The voices at the wallet relay (docs/adr/doug-0135-doug-wallet.md §8.2, §8.3): `GET voice/house` (a socket: the house
 * voice's frames both ways, its seconds counted here), GPT-Live's `POST voice/gpt-live/sessions` and
 * `GET voice/gpt-live/sessions/:id/attach` (a socket: the installation's sideband, piped to the relay's own), and
 * `GET voice/sessions/:key` (what a session was charged), and `GET voice/gemini` (a socket: Gemini Live's frames both
 * ways on the house's Gemini key, billed by what the model reported, addendum 2026-12-11). Sessions are billed by time: each is bounded when it starts by
 * what the workspace's wallet holds, metered here (never by the installation's count) and charged once when it ends
 * (`createRelayVoice`). The two sockets are upgraded beside the server's others (`walletRelayVoiceSockets`, wired in
 * `realtime/ws.ts`); over plain HTTP they answer 426.
 */
/** What this router needs beyond `WalletRelayDeps`: the relay's voices (`createRelayVoice`), with their house keys. */
export type WalletRelayVoiceDeps = RelayVoice;

/** Where the relay is mounted: its sockets are matched before the HTTP app. */
export const WALLET_RELAY_BASE = "/api/wallet-relay/v1";
const HOUSE_PATH = `${WALLET_RELAY_BASE}/voice/house`;
const GEMINI_PATH = `${WALLET_RELAY_BASE}/voice/gemini`;
const ATTACH_PATH = new RegExp(`^${WALLET_RELAY_BASE}/voice/gpt-live/sessions/([A-Za-z0-9_-]{1,128})/attach$`);

/**
 * The house voice's key the relay serves other installations with: only with `WALLET_RELAY_HOUSE_VOICE=on`
 * (docs/adr/doug-0135-doug-wallet.md §8.2: off until a long call's cost was measured at the provider). Apart from what
 * this server offers its own workspaces, whose house voice depends on `EMPIRIO_API_KEY` alone. Null: the relay's house
 * voice isn't served (not in `GET services`, its socket answers `service_off`).
 */
export function relayHouseVoiceKey(config: Pick<Config, "WALLET_RELAY_HOUSE_VOICE" | "EMPIRIO_API_KEY">) {
  return config.WALLET_RELAY_HOUSE_VOICE === "on" ? (config.EMPIRIO_API_KEY ?? null) : null;
}

/** What `GET services` says of this router's services, by id (their cost per unit, their model). */
export function walletRelayVoiceHints(deps: WalletRelayDeps): WalletRelayHints {
  const voice = deps.services?.voice;
  return {
    ...(voice?.houseServed() ? { "house-voice": { unit: "minute", model: HOUSE_VOICE_MODEL } } : {}),
    ...(voice?.gptLiveServed()
      ? {
          "gpt-live": {
            costNanoUsd: 60 * LIVE_VOICE_NANO_USD_PER_SECOND,
            unit: "minute",
            model: LIVE_VOICE_MODEL,
          },
        }
      : {}),
    ...(voice?.geminiServed()
      ? { "gemini-live": { costNanoUsd: geminiVoiceCostForSeconds(60), unit: "minute", model: GEMINI_LIVE_MODEL } }
      : {}),
  };
}

const unauthorized = () =>
  Response.json({ error: { code: "unauthorized", message: "Unknown installation or wrong secret" } }, { status: 401 });

const refused = (r: RelayVoiceRefusal) =>
  Response.json(
    { error: { code: r.code, message: r.message, ...(r.params ? { params: r.params } : {}) } },
    { status: r.status },
  );

export function walletRelayVoiceRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  app.use("/voice/*", requireOrg);

  app.get("/voice/sessions/:key", async (c) => {
    const voice = deps.services?.voice;
    if (!voice) return relayError(c, 404, "service_off", "This relay carries no voice");
    const charged = await voice.charged(c.get("installation").id, c.req.param("key"));
    if (!charged) return relayError(c, 404, "not_found", "No such session");
    return c.json(charged, 200);
  });

  app.post("/voice/gpt-live/sessions", async (c) => {
    const voice = deps.services?.voice;
    if (!voice?.gptLiveServed()) return relayError(c, 404, "service_off", "This relay has no GPT-Live");
    const declared = Number(c.req.header("content-length") ?? 0);
    if (declared > RELAY_VOICE_LIMITS.bodyBytes) return relayError(c, 413, "too_large", "That request is too large");
    const raw = await c.req.arrayBuffer();
    if (raw.byteLength > RELAY_VOICE_LIMITS.bodyBytes)
      return relayError(c, 413, "too_large", "That request is too large");
    let body: unknown = null;
    try {
      body = JSON.parse(new TextDecoder().decode(raw));
    } catch {}
    const made = await voice.createGptLive({ installationId: c.get("installation").id, wallet: c.get("wallet"), body });
    if (!made.ok) return refused(made);
    return new Response(made.body, {
      status: made.status,
      headers: { "content-type": "application/json", "x-talos-max-seconds": String(made.maxSeconds) },
    });
  });

  // The two sockets are upgraded before the HTTP app; asked over plain HTTP they can't be served.
  const socketOnly = () =>
    Response.json(
      { error: { code: "upgrade_required", message: "This is a WebSocket" } },
      { status: 426, headers: { upgrade: "websocket" } },
    );
  app.get("/voice/house", socketOnly);
  app.get("/voice/gemini", socketOnly);
  app.get("/voice/gpt-live/sessions/:id/attach", socketOnly);
  return app;
}

/** A socket of the wallet relay's voices: the house voice's frames, or a GPT-Live sideband. */
export interface WalletVoiceSocketData {
  kind: "wallet.voice";
  /** `phone`: a live take over of a call on the relay's house line (`phone.ts`), piped to the calling service. */
  mode: "house" | "gemini" | "attach" | "phone";
  installationId: string;
  /** The relay's session id (house, gemini), GPT-Live's (attach) or the take over's ticket (phone, until open). */
  id: string;
  pipe: RelayPipe | null;
  /** The take over's bridge (phone): PCM frames both ways and the calling service's JSON events. */
  phone?: ReturnType<typeof openPhoneRelay>;
}

type VoiceSocket = Bun.ServerWebSocket<WalletVoiceSocketData>;

/**
 * The relay's voice sockets, upgraded beside the server's others: authenticated like every relay call (the
 * installation's bearer, `x-talos-org`, its per-minute limit), checked before the upgrade (an empty wallet is
 * refused before the model is dialled), then piped.
 */
export function walletRelayVoiceSockets(deps: WalletRelayDeps) {
  const voice = deps.services?.voice ?? null;

  async function who(req: Request): Promise<Response | { installationId: string; wallet: string }> {
    const found = await authenticateWalletRelay(
      deps.db,
      req.headers.get("authorization"),
      req.headers.get("x-talos-public-url"),
      new Date(),
      isUuid(req.headers.get("x-talos-org")),
    );
    if (found === "unauthorized") return unauthorized();
    if (found === "blocked")
      return Response.json(
        { error: { code: "blocked", message: "This installation is cut off from TALOS's wallet relay" } },
        { status: 403 },
      );
    const allowed = await walletRelayRequestAllowed(deps.rateLimiter, found.id);
    if (!allowed.allowed)
      return Response.json({ error: { code: "rate_limited", message: "Too many requests" } }, { status: 429 });
    const orgId = req.headers.get("x-talos-org") ?? "";
    if (!isUuid(orgId))
      return Response.json(
        { error: { code: "invalid_org", message: "x-talos-org must be the workspace's uuid" } },
        { status: 400 },
      );
    return { installationId: found.id, wallet: relayWalletKey(found.id, orgId) };
  }

  return {
    /** Whether a path is one of these sockets. */
    matches(path: string) {
      return (
        path === HOUSE_PATH || path === GEMINI_PATH || path === WALLET_RELAY_PHONE_AUDIO_PATH || ATTACH_PATH.test(path)
      );
    },

    /** `Bun.serve`'s fetch for those paths: a Response on refusal, undefined once upgraded. */
    async upgrade(req: Request, server: Bun.Server<WalletVoiceSocketData>): Promise<Response | undefined> {
      const url = new URL(req.url);
      if (url.pathname === WALLET_RELAY_PHONE_AUDIO_PATH) {
        // A take over's audio: its one-use ticket (from `phone/calls/:id/takeover`) is the credential.
        if (!deps.services?.phone)
          return Response.json({ error: { code: "service_off", message: "No phone line here" } }, { status: 404 });
        const ticket = /^Bearer\s+([a-f0-9]{48})$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
        if (!ticket || !phoneRelayWaiting(ticket)) return unauthorized();
        const data: WalletVoiceSocketData = {
          kind: "wallet.voice",
          mode: "phone",
          installationId: "",
          id: ticket,
          pipe: null,
        };
        return server.upgrade(req, { data }) ? undefined : new Response("WebSocket upgrade failed", { status: 400 });
      }
      if (!voice) return Response.json({ error: { code: "service_off", message: "No voice here" } }, { status: 404 });
      const caller = await who(req);
      if (caller instanceof Response) return caller;
      if (url.pathname === HOUSE_PATH) {
        const started = await voice.startHouse({
          ...caller,
          key: url.searchParams.get("key"),
          maxSeconds: url.searchParams.get("maxSeconds"),
        });
        if (!started.ok) return refused(started);
        const data: WalletVoiceSocketData = {
          kind: "wallet.voice",
          mode: "house",
          installationId: caller.installationId,
          id: started.id,
          pipe: null,
        };
        if (server.upgrade(req, { data })) return undefined;
        voice.dropHouse(started.id);
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      if (url.pathname === GEMINI_PATH) {
        const started = await voice.startGemini({
          ...caller,
          key: url.searchParams.get("key"),
          maxSeconds: url.searchParams.get("maxSeconds"),
        });
        if (!started.ok) return refused(started);
        const data: WalletVoiceSocketData = {
          kind: "wallet.voice",
          mode: "gemini",
          installationId: caller.installationId,
          id: started.id,
          pipe: null,
        };
        if (server.upgrade(req, { data })) return undefined;
        voice.dropGemini(started.id);
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      const sessionId = ATTACH_PATH.exec(url.pathname)?.[1] ?? "";
      // A session's sideband runs only on the replica that created it (§8.3): elsewhere, or after a restart, the
      // installation reads `no_sideband` and its call goes on without it, settled by the clock.
      if (!voice.gptLiveAttachable(caller.installationId, sessionId))
        return Response.json({ error: { code: "no_sideband", message: "No sideband for it here" } }, { status: 404 });
      const data: WalletVoiceSocketData = {
        kind: "wallet.voice",
        mode: "attach",
        installationId: caller.installationId,
        id: sessionId,
        pipe: null,
      };
      return server.upgrade(req, { data }) ? undefined : new Response("WebSocket upgrade failed", { status: 400 });
    },

    open(socket: VoiceSocket) {
      if (socket.data.mode === "phone") {
        const ticket = socket.data.id;
        socket.data.id = "";
        const bridge = openPhoneRelay(ticket, {
          text: (data) => {
            if (socket.readyState === 1) socket.send(data);
          },
          binary: (pcm) => {
            if (socket.readyState === 1) socket.send(pcm);
          },
          close: (code, reason) => {
            if (socket.readyState === 1) socket.close(code, reason);
          },
        });
        if (bridge) socket.data.phone = bridge;
        else socket.close(4404, "no such take over");
        return;
      }
      const peer = {
        send: (data: string) => {
          if (socket.readyState === 1) socket.send(data);
        },
        close: () => {
          if (socket.readyState === 1) socket.close(1000, "ended");
        },
      };
      const { mode, id, installationId } = socket.data;
      socket.data.pipe =
        mode === "house"
          ? (voice?.openHouse(id, peer) ?? null)
          : mode === "gemini"
            ? (voice?.openGemini(id, peer) ?? null)
            : (voice?.attachGptLive(installationId, id, peer) ?? null);
      if (!socket.data.pipe) socket.close(4404, "no such session");
    },
    message(socket: VoiceSocket, raw: string | Buffer) {
      // A take over carries PCM frames; the voices' frames are JSON text both ways, anything else isn't their shape.
      if (socket.data.mode === "phone")
        return socket.data.phone?.message(typeof raw === "string" ? raw : new Uint8Array(raw));
      if (typeof raw === "string") socket.data.pipe?.message(raw);
    },
    close(socket: VoiceSocket) {
      socket.data.phone?.close();
      socket.data.phone = undefined;
      socket.data.pipe?.close();
      socket.data.pipe = null;
    },
  };
}

export type WalletRelayVoiceSockets = ReturnType<typeof walletRelayVoiceSockets>;
