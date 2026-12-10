import {
  cleanTerms,
  createSpeechEngine,
  DEFAULT_VOICE_OUT,
  type KeyWrapper,
  SPEECH_KEY_PROVIDERS,
  type SpeechCredentials,
  type SpeechEngine,
  SpeechError,
  type SpeechFetch,
  type SpeechKeyProviderId,
  silentWav,
  VOICE_OUT_MAX_CHARS,
  type VoiceOut,
  VoiceOutError,
  WalletRelayError,
} from "@dougbot/adapters";
import { type Database, eq, schema } from "@dougbot/db";
import { openSecret, sealSecret } from "./crypto";
import { ValidationError } from "./errors";
import type { DougWallet } from "./wallet/doug-wallet";

const { instanceSecrets } = schema;

/**
 * Which engines turn voice into text on this server (ADR 0100). The environment sets them on DougBot's servers
 * and may on any other; there, the installation's owner can also pick a provider and paste its key in Settings, kept
 * like the Jev key (ADR 0073): sealed, tried before it is kept, never returned. Read again behind a call once a minute
 * old, so a second replica sees a change, as the GIF key does.
 */
export interface SpeechKeyView {
  provider: SpeechKeyProviderId | null;
  /** The key's last 4 characters, or the server's address. The key itself never leaves the server. */
  hint: string | null;
  /** `invalid`: a saved key that doesn't open on this server (another `AGENTES_SECRET`). */
  state: "off" | "ok" | "invalid";
  /** Engines set in this server's environment; they stay behind the saved one. */
  envProviders: SpeechKeyProviderId[];
}

export interface SpeechSettings {
  ready(): Promise<void>;
  /** The engines to try, in order: the owner's saved one, the environment's, and last the wallet's where there is one. */
  chain(): SpeechEngine[];
  /** Whether the installation has an engine of its own (the environment's or the saved one); the wallet's isn't. */
  available(): boolean;
  /**
   * Whether `orgId`'s people have speech now: an engine of the installation's own, or the wallet's while that
   * workspace's Doug Wallet is ready for it (docs/adr/doug-0135-doug-wallet.md §8.6).
   */
  availableFor(orgId: string): Promise<boolean>;
  /**
   * Whether `orgId`'s people are without speech only because its Doug Wallet has no credits left: the apps say that and
   * offer to add them, rather than "not available here".
   */
  needsCredits(orgId: string): Promise<boolean>;
  view(): Promise<SpeechKeyView>;
  save(input: { provider: SpeechKeyProviderId } & SpeechCredentials, userId: string): Promise<SpeechKeyView>;
  remove(): Promise<SpeechKeyView>;
  /**
   * The OpenAI key the owner saved here for voice messages, also good for GPT-Live calls (ADR doug-0006): one key
   * for both. Null with another provider, no saved key, or on DougBot's servers (the environment's key is ours).
   */
  openaiKey(): Promise<{ key: string; hint: string } | null>;
}

const NAME = "speech";
const AAD = `instance-secret|${NAME}`;
const REREAD_MS = 60_000;

const invalid = (message: string) => new ValidationError(message, "speech_key_invalid");

/** The engines the environment sets, in the order it asks for. */
export function envSpeechEngines(
  order: string | undefined,
  credentials: Partial<Record<SpeechKeyProviderId, SpeechCredentials>>,
  options: { fetch?: SpeechFetch } = {},
): SpeechEngine[] {
  const asked = order?.trim() ? order.split(",").map((id) => id.trim()) : [...SPEECH_KEY_PROVIDERS];
  return asked.flatMap((id) => {
    if (!(SPEECH_KEY_PROVIDERS as readonly string[]).includes(id)) return [];
    const provider = id as SpeechKeyProviderId;
    const credentialsFor = credentials[provider] ?? {};
    const engine = createSpeechEngine(provider, credentialsFor, options);
    return engine ? [engine] : [];
  });
}

export function createSpeechSettings(deps: {
  db: Database;
  keyWrapper: KeyWrapper;
  keyWrappers: KeyWrapper[];
  envEngines: SpeechEngine[];
  /** DougBot's own servers read only the environment. */
  envOnly?: boolean;
  /** The wallet's engine (`createWalletSpeechEngine`), last in the chain; absent: none (a `direct` server, or no wallet). */
  walletEngine?: SpeechEngine | null;
  fetch?: SpeechFetch;
  now?: () => number;
}): SpeechSettings {
  const now = deps.now ?? Date.now;
  type Saved = {
    provider: SpeechKeyProviderId;
    engine: SpeechEngine | null;
    hint: string;
    at: number;
    apiKey?: string;
  };
  let saved: Saved | null = null;
  let readAt = Number.NEGATIVE_INFINITY;
  let reading: Promise<void> | null = null;

  async function read() {
    const [row] = await deps.db.select().from(instanceSecrets).where(eq(instanceSecrets.name, NAME));
    readAt = now();
    if (!row) {
      saved = null;
      return;
    }
    const at = row.updatedAt.getTime();
    if (saved?.at === at) return;
    const stored = await openSecret(deps.keyWrappers, row, AAD)
      .then((text) => JSON.parse(text) as { provider: SpeechKeyProviderId } & SpeechCredentials)
      .catch(() => null);
    saved = {
      provider: stored?.provider ?? "local",
      engine: stored ? createSpeechEngine(stored.provider, stored, { fetch: deps.fetch }) : null,
      hint: row.keyHint,
      at,
      apiKey: stored?.apiKey,
    };
  }
  const refresh = () => {
    if (deps.envOnly || now() - readAt < REREAD_MS) return Promise.resolve();
    reading ??= read().finally(() => {
      reading = null;
    });
    return reading;
  };
  const rawOwnChain = () => {
    const own = saved?.engine ?? null;
    return own ? [own, ...deps.envEngines.filter((e) => e.id !== own.id)] : deps.envEngines;
  };
  let ownUsable: boolean | null = null;
  let measuredAt = Number.NEGATIVE_INFINITY;
  let measuring: Promise<boolean> | null = null;
  let measureGeneration = 0;
  const measureOwn = () => {
    if (ownUsable !== null && now() - measuredAt < REREAD_MS) return Promise.resolve(ownUsable);
    if (measuring) return measuring;
    const generation = measureGeneration;
    const promise = (async () => {
      for (const engine of rawOwnChain()) {
        if (!engine.availableFor || (await engine.availableFor("").catch(() => false))) return true;
      }
      return false;
    })()
      .then((ok) => {
        if (generation === measureGeneration) {
          ownUsable = ok;
          measuredAt = now();
        }
        return ok;
      })
      .catch(() => {
        const ok = rawOwnChain().length > 0;
        if (generation === measureGeneration) {
          ownUsable = ok;
          measuredAt = now();
        }
        return ok;
      })
      .finally(() => {
        if (measuring === promise) measuring = null;
      });
    measuring = promise;
    return promise;
  };
  const unmeasureOwn = () => {
    measureGeneration++;
    ownUsable = null;
    measuredAt = Number.NEGATIVE_INFINITY;
    measuring = null;
  };
  const ownChain = () => {
    refresh().catch(() => {});
    return rawOwnChain();
  };
  const chain = () => (deps.walletEngine ? [...ownChain(), deps.walletEngine] : ownChain());
  const initial = refresh()
    .then(measureOwn)
    .then(() => {});
  initial.catch(() => {});

  const snapshot = (): SpeechKeyView => ({
    provider: saved?.provider ?? null,
    hint: saved?.hint ?? null,
    state: !saved ? "off" : saved.engine ? "ok" : "invalid",
    envProviders: deps.envEngines.flatMap((e) =>
      (SPEECH_KEY_PROVIDERS as readonly string[]).includes(e.id) ? [e.id as SpeechKeyProviderId] : [],
    ),
  });

  return {
    ready: () => initial,
    chain,
    available: () => {
      measureOwn().catch(() => {});
      return ownUsable ?? ownChain().length > 0;
    },
    async availableFor(orgId) {
      if (await measureOwn()) return true;
      return deps.walletEngine?.availableFor ? deps.walletEngine.availableFor(orgId).catch(() => false) : false;
    },
    async needsCredits(orgId) {
      if (await measureOwn()) return false;
      return deps.walletEngine?.needsCredits ? deps.walletEngine.needsCredits(orgId).catch(() => false) : false;
    },
    async view() {
      await refresh();
      return snapshot();
    },
    async save(input, userId) {
      const { provider, apiKey, baseUrl, model } = input;
      const credentials = { apiKey: apiKey?.trim() || undefined, baseUrl: baseUrl?.trim() || undefined, model };
      const engine = createSpeechEngine(provider, credentials, { fetch: deps.fetch });
      if (!engine) throw invalid("This provider needs its key or address.");
      // A second of silence: a provider that refuses the key says so here, and it is never kept.
      try {
        await engine.file({ audio: silentWav(), contentType: "audio/wav", language: "pt", terms: [] });
      } catch (error) {
        const reason = error instanceof SpeechError ? error.reason : "busy";
        if (reason === "auth") throw invalid("The provider didn't accept this key.");
        if (provider === "local") throw invalid("Couldn't reach this server.");
      }
      const hint = provider === "local" ? (credentials.baseUrl ?? "") : (credentials.apiKey ?? "").slice(-4);
      const values = {
        ...(await sealSecret(deps.keyWrapper, JSON.stringify({ provider, ...credentials }), AAD)),
        keyHint: hint,
        updatedBy: userId,
        updatedAt: new Date(),
      };
      await deps.db
        .insert(instanceSecrets)
        .values({ name: NAME, ...values })
        .onConflictDoUpdate({ target: instanceSecrets.name, set: values });
      saved = { provider, engine, hint, at: values.updatedAt.getTime(), apiKey: credentials.apiKey };
      readAt = now();
      unmeasureOwn();
      await measureOwn();
      return snapshot();
    },
    async remove() {
      await deps.db.delete(instanceSecrets).where(eq(instanceSecrets.name, NAME));
      saved = null;
      readAt = now();
      unmeasureOwn();
      await measureOwn();
      return snapshot();
    },
    async openaiKey() {
      await refresh();
      return saved?.provider === "openai" && saved.engine && saved.apiKey
        ? { key: saved.apiKey, hint: saved.hint }
        : null;
    },
  };
}

/** What the relay answers a transcription (`POST speech/transcribe`). */
interface RelayWords {
  text?: unknown;
}

/**
 * Speech paid by the workspace's Doug Wallet (docs/adr/doug-0135-doug-wallet.md §8.6), on a server that reaches the
 * wallet through DougBot's relay: one more engine, last in the chain, sending the recording to the relay, which
 * transcribes it with its own engines and charges the wallet by the length it measures. Its price and model are the
 * relay's hints (`GET services`), so what a recording cost is recorded as with any engine. A workspace whose wallet
 * isn't ready (no credits, speech switched off, the relay away) has no such engine: `availableFor` says so before, and
 * a call that finds it so throws `unavailable`, read like having no engine at all.
 */
export function createWalletSpeechEngine(wallet: DougWallet): SpeechEngine {
  let model = "wallet";
  let nanoUsdPerHour = 0;
  const hints = async () => {
    const listed = await wallet.relay?.services().catch(() => null);
    const speech = listed?.services.find((s) => s.id === "speech");
    if (speech?.model) model = speech.model;
    if (typeof speech?.costNanoUsd === "number" && speech.costNanoUsd >= 0) nanoUsdPerHour = speech.costNanoUsd;
  };
  const unavailable = (why: string) => new SpeechError("unavailable", `Doug Wallet: ${why}`);
  const ready = async (orgId: string) => (await wallet.ready(orgId, "speech").catch(() => "unavailable")) === "ready";
  return {
    id: "wallet",
    get model() {
      return model;
    },
    get nanoUsdPerHour() {
      return nanoUsdPerHour;
    },
    minBilledSeconds: 0,
    availableFor: ready,
    needsCredits: async (orgId) => (await wallet.ready(orgId, "speech").catch(() => "unavailable")) === "empty",
    async file(input) {
      const relay = wallet.relay;
      if (!relay || !input.orgId) throw unavailable("no relay or no workspace");
      if (!(await ready(input.orgId))) throw unavailable("not ready for this workspace");
      await hints();
      const form = new FormData();
      form.set("audio", new Blob([input.audio as Uint8Array<ArrayBuffer>], { type: input.contentType }), "audio");
      form.set("type", input.contentType);
      if (input.language) form.set("language", input.language.slice(0, 16));
      // What the relay takes: at most its number of names, each under 50 characters.
      const terms = cleanTerms(input.terms, WALLET_SPEECH_MAX_TERMS, 6);
      if (terms.length > 0) form.set("terms", JSON.stringify(terms));
      // A request sets its multipart type and boundary at once (a response, only once read).
      const encoded = new Request("http://form.local/", { method: "POST", body: form });
      // Its type is read before its body: once read, the boundary is no longer said.
      const contentType = encoded.headers.get("content-type") ?? "multipart/form-data";
      const body = new Uint8Array(await encoded.arrayBuffer());
      let res: Response;
      try {
        res = await relay.request("speech/transcribe", {
          method: "POST",
          org: input.orgId,
          body,
          contentType,
          // Twice the recording on top of a minute: the relay's engines may hedge, as here.
          timeoutMs: 60_000 + 2 * (input.durationMs ?? 5 * 60_000),
        });
      } catch (error) {
        throw new SpeechError("busy", `Doug Wallet's relay didn't answer: ${String(error)}`);
      }
      if (res.ok) {
        const answer = (await res.json().catch(() => ({}))) as RelayWords;
        if (typeof answer.text !== "string") throw new SpeechError("refused", "Doug Wallet: no words in the recording");
        return { text: answer.text };
      }
      const refusal = await WalletRelayError.from(res);
      if (res.status === 402 || refusal.code === "service_off") {
        wallet.forget(input.orgId);
        throw unavailable(refusal.code);
      }
      if (res.status === 400 || res.status === 413) throw new SpeechError("refused", `Doug Wallet: ${refusal.code}`);
      throw new SpeechError("busy", `Doug Wallet's relay answered ${res.status}`);
    },
  };
}

/** The most terms a recording sends to the relay, which refuses more (the engines' own limit). */
export const WALLET_SPEECH_MAX_TERMS = 100;

/**
 * The WhatsApp agent's voice notes paid by the workspace's Doug Wallet (docs/adr/doug-0135-doug-wallet.md §8.6), on a
 * server with no ElevenLabs key of its own that reaches the wallet through DougBot's relay: `POST speech/speak` makes
 * the note with the relay's key and charges the wallet by its characters. It speaks only for a workspace whose wallet
 * is ready for `tts` (`availableFor`); its one voice is the default, since the voices are the relay's account's.
 */
export function createWalletVoiceOut(wallet: DougWallet): VoiceOut {
  const ready = async (orgId: string) => (await wallet.ready(orgId, "tts").catch(() => "unavailable")) === "ready";
  return {
    id: "elevenlabs",
    availableFor: ready,
    async voices() {
      return [{ id: DEFAULT_VOICE_OUT, name: "Doug", labels: [] }];
    },
    async speak({ voice, text, model, orgId }) {
      const relay = wallet.relay;
      if (!relay || !orgId || !(await ready(orgId)))
        throw new VoiceOutError(402, "Doug Wallet can't pay for a voice here");
      let res: Response;
      try {
        res = await relay.request("speech/speak", {
          method: "POST",
          org: orgId,
          body: JSON.stringify({ text: text.slice(0, VOICE_OUT_MAX_CHARS), voice, ...(model ? { model } : {}) }),
          headers: { accept: "audio/mpeg" },
          timeoutMs: 60_000,
        });
      } catch (error) {
        throw new VoiceOutError(0, `Doug Wallet's relay didn't answer: ${String(error)}`);
      }
      if (!res.ok) {
        const refusal = await WalletRelayError.from(res);
        if (res.status === 402) wallet.forget(orgId);
        throw new VoiceOutError(res.status, `Doug Wallet's relay refused (${refusal.code})`);
      }
      return {
        bytes: new Uint8Array(await res.arrayBuffer()),
        mimeType: res.headers.get("content-type") ?? "audio/mpeg",
      };
    },
    async stream() {
      // Calls speak through their own voice (the house voice or GPT-Live), never this one.
      throw new VoiceOutError(501, "Doug Wallet's voice makes whole notes only");
    },
    async preview() {
      return null;
    },
  };
}
