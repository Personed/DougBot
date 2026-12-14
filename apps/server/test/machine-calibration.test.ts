import { afterEach, expect, test } from "bun:test";
import {
  CALIBRATE_PROTOCOL,
  MACHINE_PROTOCOL_VERSION,
  type MachineRequest,
  type ServerFrame,
} from "@talos/adapters/machine-protocol";
import { eq, schema } from "@talos/db";
import { CALIBRATION_STALE_MS, calibrationText, machineCalibrationHandler } from "@talos/engine";
import { browser, createTestServer, joinByInvitation, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(async () => {
  await t.close();
});

const MAC = { hostname: "mac", os: "darwin", arch: "arm64", version: "0.1.0", workspace: "/Users/bia/TALOS" };

/** A level of the scripts' recommendation: its limits and one task's estimate. */
const level = (name: string, jobs: number, agents: number, time: string) => ({
  nome: name,
  resumo: `${name}, para o dia a dia`,
  linhas: [`${jobs} trabalhos pesados juntos`],
  config: {
    trabalhos_paralelos: jobs,
    agentes_claude: agents,
    modelo: { nome: "Qwen3 8B", memoria_gib: 5.2, tok_s: { valor: 41.4 }, cabe_agora: true },
  },
  tarefas: [
    { rotulo: "Exportar um Reel de 45 s", tempo: time, faixa: "6,2 a 7,0 s", origem: "medido", segundos: 6.6 },
    { rotulo: "Transcrever 10 min de áudio corrido", tempo: "4 s", faixa: "3 a 5 s", origem: "estimado", segundos: 4 },
  ],
});

/** What the measuring scripts write, cut to what the server reads. */
const recommendation = (when: Date, source = "tomada") => ({
  esquema: 1,
  medicao: { quando: when.toISOString(), modo: "padrao" },
  maquina: { modelo: "MacBook Pro 14", chip: "Apple M5 Pro", memoria_gib: 24, cpu: "15 núcleos", gpu_nucleos: 16 },
  estado: { energia: { fonte: source, texto: "Na tomada, em Alto Desempenho" } },
  componentes: [{ id: "cpu_um", grupo: "Processador", nome: "Um núcleo", texto: "4.210", relativo: 1 }],
  achados: [{ titulo: "Pouca Energia custa de 10% a 40% da velocidade", texto: "Na bateria…" }],
  avisos: [],
  areas: {
    video: {
      nome: "Vídeo e motion",
      nivel_recomendado: "equilibrado",
      motivos: ["O Mac está na tomada, com 9 GiB de memória livre."],
      niveis: {
        leve: level("Leve", 1, 1, "9 s"),
        equilibrado: level("Equilibrado", 2, 3, "6,6 s"),
        desempenho: level("Desempenho", 4, 5, "5 s"),
        maximo: level("Máximo", 99, 99, "4 s"),
      },
    },
    audio: { nome: "Áudio e transcrição", nivel_recomendado: "desempenho", motivos: [], niveis: {} },
  },
});

/** A workspace where Bia connected her Mac, which answers `machine.calibrate` as `answer` says. */
async function setup(answer: (frame: Extract<MachineRequest, { op: "machine.calibrate" }>) => unknown) {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["ok"] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const orgApi = (b: typeof owner) => (path: string, init?: Parameters<typeof owner>[1]) =>
    b(`/api/app/organizations/${orgId}${path}`, init);
  const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const runner = { ...MAC, protocol: MACHINE_PROTOCOL_VERSION };
  const paired = await pairComputer(t, orgApi(bia), { ...runner, exec: true }, { name: "Mac da Bia" });
  const hub = t.engine.machineHub;
  const sent: Extract<MachineRequest, { op: "machine.calibrate" }>[] = [];
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      if (frame.type !== "request" || frame.op !== "machine.calibrate") return;
      sent.push(frame);
      const data = answer(frame);
      setTimeout(() => void hub.message(conn, JSON.stringify({ type: "result", id: frame.id, ok: true, data })), 1);
    },
    close() {},
  });
  await hub.message(conn, JSON.stringify({ type: "hello", token: paired.token, ...runner, exec: true }));
  const path = `/machines/${paired.machineId}/calibration`;
  const poll = (calibrationId: string) =>
    // biome-ignore lint/suspicious/noExplicitAny: the job's fields the handler reads
    machineCalibrationHandler({ db: t.db, hub })({ orgId, payload: { calibrationId } } as any, {} as any);
  return { owner, bia, orgId, orgApi, sent, path, poll, machineId: paired.machineId };
}

type View = { calibration: Record<string, unknown> & { id: string; status: string } };

test("Bia measures her Mac: the computer gets an area and a length, the job follows it, the levels come back", async () => {
  let run: Record<string, unknown> = {};
  const now = new Date();
  const s = await setup((f) => {
    if (f.action === "start")
      run = { id: f.calibrationId, state: "running", area: f.area, mode: f.mode, startedAt: now };
    return { calibration: run };
  });
  const bia = s.orgApi(s.bia);
  expect((await bia(s.path)).status).toBe(200);
  expect(await (await bia(s.path)).json()).toEqual({ calibration: null });

  // Only an area and a length of the lists: never words the computer would run.
  expect((await bia(s.path, { json: { area: "video; rm -rf ~" } })).status).toBe(400);
  expect((await bia(s.path, { json: { area: "video", mode: "--sem-rede" } })).status).toBe(400);

  const started = await bia(s.path, { json: { area: "video", mode: "rapido" } });
  expect(started.status).toBe(200);
  const view = (await started.json()) as View;
  expect(view.calibration).toMatchObject({ status: "running", area: "video", mode: "rapido", levels: [] });
  expect(s.sent.at(-1)).toEqual(
    expect.objectContaining({
      op: "machine.calibrate",
      action: "start",
      calibrationId: view.calibration.id,
      area: "video",
    }),
  );
  // A second start answers the one under way.
  const again = (await (await bia(s.path, { json: { area: "audio" } })).json()) as View;
  expect(again.calibration.id).toBe(view.calibration.id);

  // Still running: the job asks again later.
  await s.poll(view.calibration.id);
  expect(s.sent.at(-1)).toMatchObject({ action: "status" });
  run = { ...run, state: "done", result: recommendation(now) };
  await s.poll(view.calibration.id);
  const done = (await (await bia(s.path)).json()) as View;
  expect(done.calibration).toMatchObject({
    status: "done",
    recommendedLevel: "equilibrado",
    appliedLevel: null,
    stale: null,
    canUndo: false,
    machine: { chip: "Apple M5 Pro", memoryGb: 24 },
    reasons: ["O Mac está na tomada, com 9 GiB de memória livre."],
  });
  const levels = done.calibration.levels as {
    id: string;
    heavyJobs: number;
    tasks: { time: string; origin: string }[];
  }[];
  expect(levels.map((l) => l.id)).toEqual(["leve", "equilibrado", "desempenho", "maximo"]);
  expect(levels[1]?.tasks[0]).toMatchObject({ time: "6,6 s", range: "6,2 a 7,0 s", origin: "medido" });

  // Another kind of work reads the same measurement: nothing is measured again.
  const asked = s.sent.length;
  const audio = (await (await bia(`${s.path}/area`, { method: "PUT", json: { area: "audio" } })).json()) as View;
  expect(audio.calibration).toMatchObject({ area: "audio", recommendedLevel: "desempenho" });
  expect(s.sent).toHaveLength(asked);
  await bia(`${s.path}/area`, { method: "PUT", json: { area: "video" } });
}, 30_000);

test("a level sets the computer's limits within its bounds, and Desfazer puts back the ones from before", async () => {
  const now = new Date();
  let limits = { maxConcurrentTasks: 3, brainMaxProcesses: 1 };
  const s = await setup((f) => {
    if (f.action === "start")
      return {
        calibration: {
          id: f.calibrationId,
          state: "done",
          area: f.area,
          mode: f.mode,
          startedAt: now,
          result: recommendation(now),
        },
      };
    if (f.action === "apply" && f.limits) {
      const before = limits;
      limits = f.limits;
      return { calibration: null, limits: { before, after: f.limits } };
    }
    return { calibration: null };
  });
  const bia = s.orgApi(s.bia);
  expect((await bia(`${s.path}/apply`, { json: { level: "leve" } })).status).toBe(409);
  await bia(s.path, { json: { area: "video" } });

  const applied = (await (await bia(`${s.path}/apply`, { json: { level: "desempenho" } })).json()) as View;
  expect(applied.calibration).toMatchObject({ appliedLevel: "desempenho", canUndo: true });
  expect(limits).toEqual({ maxConcurrentTasks: 4, brainMaxProcesses: 5 });
  // Máximo asks for more than the runner takes: cut to its bounds.
  await bia(`${s.path}/apply`, { json: { level: "maximo" } });
  expect(limits).toEqual({ maxConcurrentTasks: 20, brainMaxProcesses: 10 });

  // A new measurement keeps the level in use, and what was there before any level.
  await bia(s.path, { json: { area: "video" } });
  expect(((await (await bia(s.path)).json()) as View).calibration).toMatchObject({
    appliedLevel: "maximo",
    canUndo: true,
  });

  const undone = (await (await bia(`${s.path}/undo`, { json: {} })).json()) as View;
  expect(undone.calibration).toMatchObject({ appliedLevel: null, canUndo: false });
  expect(limits).toEqual({ maxConcurrentTasks: 3, brainMaxProcesses: 1 });
  expect((await bia(`${s.path}/undo`, { json: {} })).status).toBe(409);
}, 30_000);

test("only who connected the Mac measures it; anyone reads; an old app or another system is refused", async () => {
  const s = await setup(() => ({ calibration: null }));
  for (const who of [s.owner]) {
    for (const [path, init] of [
      [s.path, { json: { area: "video" } }],
      [`${s.path}/apply`, { json: { level: "leve" } }],
      [`${s.path}/undo`, { json: {} }],
    ] as const) {
      const refused = await s.orgApi(who)(path, init);
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("machine.not_owner");
    }
    expect((await s.orgApi(who)(s.path)).status).toBe(200);
  }
  expect(s.sent).toHaveLength(0);

  await t.db
    .update(schema.machines)
    .set({ protocol: CALIBRATE_PROTOCOL - 1 })
    .where(eq(schema.machines.id, s.machineId));
  const old = await s.orgApi(s.bia)(s.path, { json: { area: "video" } });
  expect(((await old.json()) as { error: { code: string } }).error.code).toBe("machine.calibrate_outdated");
  await t.db.update(schema.machines).set({ os: "linux" }).where(eq(schema.machines.id, s.machineId));
  const linux = await s.orgApi(s.bia)(s.path, { json: { area: "video" } });
  expect(((await linux.json()) as { error: { code: string } }).error.code).toBe("machine.calibrate_mac_only");
}, 30_000);

test("a measurement the computer lost ends failed; a stale one says why; the agents read the level and the times", async () => {
  const measured = new Date(Date.now() - CALIBRATION_STALE_MS - 60_000);
  let state: "lost" | "done" = "lost";
  const s = await setup((f) =>
    f.action === "start" || state === "lost"
      ? {
          calibration:
            f.action === "start"
              ? { id: f.calibrationId, state: "running", area: f.area, mode: "padrao", startedAt: "" }
              : null,
        }
      : {
          calibration: {
            id: s2.id,
            state: "done",
            area: "video",
            mode: "padrao",
            startedAt: "",
            result: recommendation(measured),
          },
        },
  );
  const bia = s.orgApi(s.bia);
  const first = (await (await bia(s.path, { json: { area: "video" } })).json()) as View;
  await s.poll(first.calibration.id);
  expect(((await (await bia(s.path)).json()) as View).calibration).toMatchObject({ status: "failed" });

  const s2 = ((await (await bia(s.path, { json: { area: "video" } })).json()) as View).calibration;
  state = "done";
  await s.poll(s2.id);
  expect(((await (await bia(s.path)).json()) as View).calibration).toMatchObject({ status: "done", stale: "old" });

  const text = await calibrationText(t.db, s.orgId, s.machineId, "Mac da Bia");
  expect(text).toContain('# What "Mac da Bia" handles');
  expect(text).toContain("level Equilibrado is recommended there. It was measured more than a week ago");
  expect(text).toContain("Run at most 2 heavy jobs at once there");
  expect(text).toContain("Qwen3 8B, 5.2 GB of memory, about 41 tokens per second");
  // The tasks' words come from the computer: inside an external block.
  expect(text).toMatch(/<external_data[^>]*>\n- Exportar um Reel de 45 s: 6,6 s \(6,2 a 7,0 s\), medido/);
}, 30_000);
