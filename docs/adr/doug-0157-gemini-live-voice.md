# doug-0157: Gemini Live as a third voice engine

Status: accepted. This instance's own. 2026-12-08.

## Context

Live voice has two engines: GPT-Live on a workspace's OpenAI key (ADR doug-0006) and the house voice, Qwen through
Empirio Labs, paid in credits (docs/adr/doug-0036-house-voice.md). Many workspaces already keep a Google Gemini key for
their agents' brains, and people asked for Gemini Live's voices. Gemini Live (`BidiGenerateContent`) is a duplex audio
model on one WebSocket. It takes 16 kHz PCM16 in and gives 24 kHz PCM16 out, has function calling, transcripts both
ways, session resumption and usage by token. Its protocol is Google's own, not OpenAI Realtime's.

## Decision

1. **A third engine, `gemini`.** `LIVE_VOICE_ENGINES` is `house`, `gpt-live`, `gemini`. It is never the default: a
   workspace picks it in Configurações › Voz (`organization_settings.live_voice_engine`, `setLiveVoiceEngine`), and a
   server that stops offering it falls back to the default while keeping the choice.
2. **Whose key.** The workspace's own Gemini key (its default `gemini` credential in `provider_credentials`) pays
   first, and the session row says `paid_by = own`. Otherwise the server's `LIVE_VOICE_GEMINI_KEY` pays
   (`paid_by = platform`). With neither, picking it fails with `live_voice.no_gemini_key`, and the settings link to
   adding a key. The model is `GEMINI_LIVE_MODEL`, with a pinned default in `@talos/providers/live-voice`.
3. **Through this server's relay, like the house voice.** The app's audio goes over `/api/live-voice/relay?ticket=` to
   this server, which opens the Live API socket with the key in the `x-goog-api-key` header (`bunGeminiSocket`). The key
   never reaches an app or an address. `geminiSession` (`packages/engine/src/live-voice-gemini.ts`) translates Gemini's
   messages to and from GPT-Live's events, as `houseSession` does, so calls, rooms, Ouvir, samples and delegation
   (`get_work_done` as a function) run unchanged. The session answer carries `engine` and `inputSampleRate` (16000), and
   the web worklet resamples the microphone to it.
4. **A long session keeps going.** The setup asks for a sliding context window and for resumption handles. On `goAway`,
   or when the socket drops, the relay opens a new socket with the latest handle, at most 20 times a session, while the
   app's socket stays open. Text turns and tool responses wait for the new socket. A text turn never cuts what the
   voice is saying: it waits for the turn to end.
5. **Billed by token.** `usageMetadata` is summed by modality at Gemini's prices
   (`GEMINI_VOICE_NANO_USD_PER_TOKEN`). A session that never reported usage is estimated from its seconds. It is
   recorded once when the session ends (`settleGemini`): one usage row, `provider: gemini`, on the agent's budget like
   GPT-Live's. A session that never started costs nothing.
6. **Voices.** Each agent has a Gemini voice of its own (`agents.gemini_voice`, through `EXTRA_COLUMNS`). By default it
   is drawn from a catalog of eight with the same presentation as its GPT-Live voice (`geminiVoiceFor`). Its owner or
   an administrator picks another (`setAgentVoice` with `engine: "gemini"`).
7. **The phone app.** It speaks only WebRTC for now. A phone session on a workspace that chose Gemini gets GPT-Live when
   the workspace has that key, otherwise `live_voice.gemini_app`. Settings tell people that calls from the phone use
   another voice.

## Consequences

- A workspace with a Gemini key has voice calls without an OpenAI key or wallet credits.
- The server carries the audio of every Gemini session, as it does for the house voice.
- Gemini's prices and model name are constants. A price change is a code change.
- The phone app needs the relay transport before it can use Gemini voices.
