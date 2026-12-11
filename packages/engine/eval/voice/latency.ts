/**
 * How fast the house voice answers (docs/adr/doug-0036-house-voice.md), step by step, against the real model.
 * It spends real money (about a cent a run): `vault exec talos -- bun packages/engine/eval/voice/latency.ts <audio dir>`.
 * The folder holds one raw PCM16 24 kHz mono file per question (`simple-*.pcm`, `work-*.pcm`); with none, `--make` has
 * the model say them first. `TURN='{"type":"server_vad","silence_duration_ms":300}'` tries another turn detection.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { HOUSE_VOICE_URL } from "@talos/providers/live-voice";
import { houseOpening, houseSession, houseSessionUpdate } from "../../src/live-voice-house";
import { agentCallInstructions } from "../../src/live-voice-prompt";

const key = process.env.EMPIRIO_API_KEY ?? "";
const dir = process.argv[2] ?? "/tmp";
const make = process.argv.includes("--make");
const turn = process.env.TURN ? (JSON.parse(process.env.TURN) as object) : null;
const QUESTIONS: Record<string, string> = {
  "simple-soma": "Quanto é dois mais dois?",
  "simple-capital": "Qual é a capital da França?",
  "simple-hora": "Que horas são agora?",
  "work-tarefas": "Vê pra mim quantas tarefas abertas a gente tem hoje no quadro.",
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const CHUNK = 1920; // 40 ms

function open(instructions: string, delegate: boolean, speakFirst: boolean) {
  const t0 = performance.now();
  const at: Record<string, number> = {};
  const mark = (k: string) => {
    at[k] ??= performance.now();
  };
  const log: { t: number; type: string }[] = [];
  const audio: Uint8Array[] = [];
  let said = "";
  let raw = (_e: { type: string }) => {};
  const ws = new WebSocket(HOUSE_VOICE_URL, {
    headers: { Authorization: `Bearer ${key}` },
  } as unknown as string[]);
  const delegated: string[] = [];
  const setup = { instructions, voice: "longanqian_v3.1", language: "pt-BR", delegate, speakFirst };
  // As the server does it (`warmModel`): all of the opening at once. `ONE_BY_ONE=1`: each step after the last's answer.
  const begun = !process.env.ONE_BY_ONE;
  const upstream = (e: object) => {
    const u = e as { type: string; session?: { audio?: { input?: { turn_detection?: object } } } };
    if (turn && u.session?.audio?.input) u.session.audio.input.turn_detection = turn;
    ws.send(JSON.stringify(u));
  };
  const s = houseSession(
    setup,
    {
      upstream,
      event: (e) => {
        if (e.type === "session.started") mark("started");
        if (e.type === "session.output_transcript.delta") said += e.delta ?? "";
        if (e.type === "session.delegation.created" && e.delegation) {
          mark("delegated");
          delegated.push(e.delegation.id);
        }
      },
      audio: (p) => {
        mark("audio");
        audio.push(p);
      },
    },
    { begun },
  );
  ws.onopen = () => {
    mark("socket");
    if (begun) for (const e of houseOpening(setup)) upstream(e);
    else s.open();
  };
  ws.onclose = (e) => {
    if (process.env.DEBUG) console.log("closed", e.code, e.reason);
  };
  ws.onmessage = (m) => {
    const data = String(m.data);
    const e = JSON.parse(data) as { type: string; item?: object; error?: object; transcript?: string };
    log.push({ t: performance.now(), type: e.type });
    if (e.type === "error") console.log("ERROR", JSON.stringify(e));
    if (e.type === "input_audio_buffer.speech_stopped") mark("stopped");
    if (e.type === "response.created") mark("created");
    if (e.type === "response.done") mark("done");
    if (e.type === "response.function_call_arguments.done") mark("args");
    if (process.env.DEBUG && !/delta/.test(e.type)) console.log(Math.round(performance.now() - t0), data.slice(0, 400));
    raw(e);
    s.fromModel(data);
  };
  return {
    s,
    ws,
    at,
    t0,
    log,
    audio,
    delegated,
    said: () => said,
    reset: () => {
      for (const k of Object.keys(at)) if (k !== "started" && k !== "socket") delete at[k];
      said = "";
      audio.length = 0;
      log.length = 0;
      delegated.length = 0;
    },
    until: async (k: string, ms: number) => {
      const end = performance.now() + ms;
      while (!at[k] && performance.now() < end) await sleep(5);
      return Boolean(at[k]);
    },
    on: (fn: typeof raw) => {
      raw = fn;
    },
  };
}

if (make) {
  for (const [name, text] of Object.entries(QUESTIONS)) {
    const c = open(
      `Say exactly this sentence in Brazilian Portuguese, as a question, and nothing else: "${text}"`,
      false,
      true,
    );
    await c.until("done", 20_000);
    await sleep(300);
    writeFileSync(`${dir}/${name}.pcm`, Buffer.concat(c.audio));
    console.log(name, c.said(), `${Math.round((c.audio.reduce((n, a) => n + a.length, 0) / 48_000) * 10) / 10}s`);
    c.ws.close();
  }
  process.exit(0);
}

const instructions = agentCallInstructions({
  agent: {
    id: "a",
    name: "Doug",
    role: "braço direito do time",
    instructions:
      "Você cuida da operação. Sempre confira as tarefas e os arquivos antes de responder sobre o trabalho.",
  },
  person: "Ana",
  orgName: "Zim",
  orgContext: "Agência de conteúdo.",
  recent: [
    { author: "Ana", text: "Manda o relatório amanhã" },
    { author: "Doug", text: "Pode deixar." },
  ],
  language: "pt-BR",
  ...(process.env.CLOCK ? { clock: process.env.CLOCK } : {}),
} as Parameters<typeof agentCallInstructions>[0]);

const c = open(instructions, true, true);
if (!(await c.until("audio", 20_000))) console.log("no greeting");
const ms = (a?: number, b?: number) => (a && b ? Math.round(a - b) : null);
console.log(
  JSON.stringify({
    open: { socket: ms(c.at.socket, c.t0), started: ms(c.at.started, c.t0), greeting: ms(c.at.audio, c.t0) },
    turn:
      turn ??
      (
        houseSessionUpdate({ instructions: "", voice: "", language: null, delegate: false, speakFirst: false }) as {
          session: { audio: { input: { turn_detection: object } } };
        }
      ).session.audio.input.turn_detection,
  }),
);
await c.until("done", 20_000);
await sleep(2500);

/** The microphone, 40 ms at a time in real time, silence between questions. */
const silence = new Uint8Array(CHUNK);
const only = process.env.ONLY?.split(",");
for (const file of readdirSync(dir)
  .filter((f) => f.endsWith(".pcm") && (!only || only.includes(f.slice(0, -4))))
  .sort()) {
  c.reset();
  let pcm = new Uint8Array(readFileSync(`${dir}/${file}`));
  // The end of the speech is its last loud sample, not the file's end.
  const v = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength >> 1);
  let last = v.length - 1;
  while (last > 0 && Math.abs(v[last] ?? 0) < 500) last--;
  pcm = pcm.slice(0, (last + 1) * 2);
  let next = performance.now();
  let end = 0;
  for (let i = 0; i < 400; i++) {
    const at = i * CHUNK;
    if (at < pcm.length) {
      const buf = new Uint8Array(CHUNK);
      buf.set(pcm.subarray(at, at + CHUNK));
      c.s.audioIn(buf);
      if (at + CHUNK >= pcm.length) end = performance.now();
    } else c.s.audioIn(silence);
    if (end && c.at.done) break;
    next += 40;
    await sleep(Math.max(0, next - performance.now()));
  }
  console.log(
    JSON.stringify({
      q: file.slice(0, -4),
      stopped: ms(c.at.stopped, end),
      created: ms(c.at.created, end),
      firstAudio: ms(c.at.audio, end),
      args: ms(c.at.args, end),
      delegated: ms(c.at.delegated, end),
      done: ms(c.at.done, end),
      said: c.said().trim(),
    }),
  );
  if (c.delegated[0]) {
    const id = c.delegated[0];
    c.reset();
    const t = performance.now();
    c.s.command({ type: "session.commentary.append", delegation_id: id, content: "São 12 tarefas abertas." });
    await c.until("done", 15_000);
    console.log(JSON.stringify({ resultToFirstAudio: ms(c.at.audio, t), said: c.said().trim() }));
  }
  // The playback would take this long: the person doesn't talk over it.
  for (let i = 0; i < 75; i++) {
    c.s.audioIn(silence);
    await sleep(40);
  }
}
console.log(JSON.stringify({ usd: c.s.cost().costNanoUsd / 1e9 }));
process.exit(0);
