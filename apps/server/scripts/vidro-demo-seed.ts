// DEMO ONLY: fictional data for screenshots of the glass redesign (docs/adr/doug-0055-redesign-vidro.md), so the
// running app can be shot in the same states its approved mockups show. Never run it against a real workspace.
//
// It adds, to the demo workspace "Estúdio Farol" (Ana Ribeiro and her agents):
//   1. Doug's DM with Ana: his approvals card, her answer, his reply and a run still at work with its steps;
//   2. what waits on Ana in Decisões: three approvals and a request to connect Gmail;
//   3. two client change requests at the approval portal (Ipê and Vento Sul);
//   4. Café Aurora's schedule: three weeks of cards;
//   5. a video review, "Vista Mar", version 3, with a resolved comment and a client's one;
//   6. the rest of the mock's sample: the team (6 agents, 5 people), Café Aurora's exchange with Rosa's covers, the
//      clients' last lines, 6 routines and 2 events today, the Doug's idea, Ana's sidebar as the mock's.
//
// Run with the server stopped, or on a copy of its database (PGlite is one process):
//   bun --env-file=<env with DATABASE_URL, PUBLIC_URL, AGENTES_SECRET> scripts/vidro-demo-seed.ts
// Platform files must be in Postgres (no FILES_DIR), as in the demo. ffmpeg makes the pictures and the video.
// Run again, it skips what it already made (found by its title).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryPubSub, createPostgresBlobStore, singleStoreResolver } from "@talos/adapters";
import { and, createDatabase, eq, inArray, schema, sql } from "@talos/db";
import {
  APPROVAL_DETAIL_CHARS,
  APPROVALS_CARD,
  actionHash,
  addChannelMember,
  addReviewNote,
  addRunStep,
  bodyCode,
  CONNECT_APP_CARD,
  type ContextDeps,
  catalogConnector,
  clientDecision,
  createAgent,
  createChannel,
  createContextToolSource,
  createEmbeddedApprovalPortal,
  createFileArtifact,
  createLiveFile,
  createOrganization,
  createPortalToolSource,
  ensureRightHand,
  highRisk,
  insertMessage,
  MCP_PRESETS,
  memberIdsByName,
  NEW_AGENT_DEFAULTS,
  notifiedIds,
  notify,
  notifyApproval,
  openPersonAgentDm,
  PORTAL_BOARD_TOOL,
  postPauseCards,
  RIGHT_HAND,
  sendForApproval,
  sendForReview,
  setMySidebarView,
  syncPortalTasks,
  type ToolContext,
  upsertPortalClient,
} from "@talos/engine";
import { type SheetCellData, SYSTEM, spreadsheetFromData } from "@talos/live";
import { hashPassword } from "better-auth/crypto";

/** The demo database's workspace; a fresh database gets a new one (`baseWorkspace`), found again by its name. */
const FIXED_ORG_ID = "2c1f5343-c08a-45d8-a187-2d03207624db";
const ORG_NAME = "Estúdio Farol";
const PERSON_NAME = "Ana Ribeiro";
/** Demo only: Ana's sign-in on a fresh database (`DEMO_PASSWORD` to choose another). */
const PERSON_EMAIL = "ana@estudiofarol.demo";
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? "estudio-farol-demo";
/** Demo only: what waits stays put for a month, so a later server's sweeps (expiry, stale runs) leave it alone. */
const KEEP_MS = 30 * 24 * 3600_000;
const MIN = 60_000;

const handle = createDatabase({ url: process.env.DATABASE_URL ?? "", poolMax: 1 });
const db = handle.db;
await handle.ping();
if (process.env.FILES_DIR) throw new Error("this demo seed writes files to Postgres: unset FILES_DIR");
const platform = createPostgresBlobStore(db);
const pubsub = createMemoryPubSub();
const artifacts = { db, blobs: singleStoreResolver(platform), pubsub };
const portal = createEmbeddedApprovalPortal({
  db,
  blobs: platform,
  publicUrl: process.env.PUBLIC_URL ?? "http://localhost:3000",
  secret: process.env.AGENTES_SECRET ?? "",
});

// ── The base workspace (a fresh database) ───────────────────────────────────────────────────────────────────────────

/**
 * Demo only: the workspace the rest of the seed fills. On the demo database it is there already (its fixed id, or the
 * one an earlier run made, found by its name and Ana's email). On a fresh database it is made here: Ana Ribeiro with a
 * password, "Estúdio Farol", the Doug (its right hand), Rosa, Sony, Kiara, Junin and Mark, the three clients' groups with
 * their agents, and the three clients on this server's own portal.
 */
async function baseWorkspace(): Promise<string> {
  const [fixed] = await db
    .select({ id: schema.organizations.id })
    .from(schema.organizations)
    .where(eq(schema.organizations.id, FIXED_ORG_ID));
  if (fixed) return fixed.id;
  const [made] = await db
    .select({ id: schema.organizations.id })
    .from(schema.organizations)
    .innerJoin(schema.organizationMembers, eq(schema.organizationMembers.orgId, schema.organizations.id))
    .innerJoin(schema.users, eq(schema.users.id, schema.organizationMembers.userId))
    .where(and(eq(schema.organizations.name, ORG_NAME), eq(schema.users.email, PERSON_EMAIL)));
  if (made) return made.id;

  const userId = Bun.randomUUIDv7().replaceAll("-", "");
  await db
    .insert(schema.users)
    .values({ id: userId, name: PERSON_NAME, email: PERSON_EMAIL, emailVerified: true, locale: "pt-BR" });
  await db.insert(schema.accounts).values({
    id: Bun.randomUUIDv7().replaceAll("-", ""),
    accountId: userId,
    providerId: "credential",
    userId,
    password: await hashPassword(DEMO_PASSWORD),
  });
  const { organization } = await createOrganization(db, userId, {
    name: ORG_NAME,
    context: "Estúdio Farol é uma agência de conteúdo para pequenos negócios: posts, vídeos e anúncios.",
  });
  const orgId = organization.id;
  await ensureRightHand(db, orgId);
  await db
    .update(schema.agents)
    .set({ name: "Doug", handle: "doug", role: "Chefe de operações" })
    .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.builtin, RIGHT_HAND)));
  const team: Record<string, string> = {};
  for (const [name, handle, role] of [
    ["Rosa", "rosa", "Design e capas"],
    ["Sony", "sony", "Edição de vídeo"],
    ["Kiara", "kiara", "Financeiro e cobrança"],
    ["Junin", "junin", "Tráfego pago"],
    ["Mark", "mark", "Estratégia e conteúdo"],
  ] as const) {
    team[handle] = (
      await createAgent(db, userId, orgId, { name, handle, role, ownerUserId: userId }, NEW_AGENT_DEFAULTS)
    ).id;
  }
  for (const [name, shown, client, agents] of [
    ["cafe-aurora", "Café Aurora", "aurora", ["rosa", "sony"]],
    ["ipe-invest", "Ipê Investimentos", "ipe", ["rosa", "junin"]],
    ["vento-sul", "Vento Sul Imóveis", "ventosul", ["sony"]],
  ] as const) {
    const channel = await createChannel(db, userId, orgId, { name });
    await db.update(schema.channels).set({ displayName: shown }).where(eq(schema.channels.id, channel.id));
    for (const h of agents) await addChannelMember(db, userId, orgId, channel.id, { agentId: team[h] as string });
    await upsertPortalClient(
      {
        db,
        publicUrl: process.env.PUBLIC_URL ?? "http://localhost:3000",
        secret: process.env.AGENTES_SECRET ?? "",
      },
      orgId,
      { client, name: shown },
      userId,
    );
  }
  console.log(`made the base workspace ${orgId}: sign in as ${PERSON_EMAIL} with ${DEMO_PASSWORD}`);
  return orgId;
}

const ORG_ID = await baseWorkspace();

// ── Who and where (demo workspace) ──────────────────────────────────────────────────────────────────────────────────

const [ana] = await db
  .select({ id: schema.users.id })
  .from(schema.users)
  .innerJoin(schema.organizationMembers, eq(schema.organizationMembers.userId, schema.users.id))
  .where(and(eq(schema.organizationMembers.orgId, ORG_ID), eq(schema.users.name, PERSON_NAME)));
if (!ana) throw new Error(`no ${PERSON_NAME} in the demo workspace`);
const anaId = ana.id;

const agentRows = await db
  .select({ id: schema.agents.id, handle: schema.agents.handle })
  .from(schema.agents)
  .where(eq(schema.agents.orgId, ORG_ID));
const agentId = (h: string) => {
  const found = agentRows.find((a) => a.handle === h);
  if (!found) throw new Error(`no agent @${h} in the demo workspace`);
  return found.id;
};
const doug = agentId("doug");
const rosa = agentId("rosa");
const sony = agentId("sony");
const kiara = agentId("kiara");
const junin = agentId("junin");

const channelRows = await db
  .select({ id: schema.channels.id, name: schema.channels.name })
  .from(schema.channels)
  .where(and(eq(schema.channels.orgId, ORG_ID), eq(schema.channels.kind, "channel")));
const channelId = (name: string) => {
  const found = channelRows.find((c) => c.name === name);
  if (!found) throw new Error(`no #${name} in the demo workspace`);
  return found.id;
};
const cafe = channelId("cafe-aurora");
const ipe = channelId("ipe-invest");
const ventoSul = channelId("vento-sul");

const ago = (ms: number) => new Date(Date.now() - ms);
const created: Record<string, unknown> = {};

/** Every message this seed writes, so none of them is routed to an agent afterwards (`unrouted`). */
const written: string[] = [];
/** Demo only: `insertMessage`, keeping the message's id for `unrouted`. */
async function say(input: Omit<Parameters<typeof insertMessage>[1], "orgId">) {
  const message = await insertMessage(db, { orgId: ORG_ID, ...input });
  written.push(message.id);
  return message;
}

// ── Pictures and the video (demo only, drawn by ffmpeg) ─────────────────────────────────────────────────────────────

const work = mkdtempSync(join(tmpdir(), "vidro-demo-"));
function ffmpeg(name: string, args: string[]) {
  const out = join(work, name);
  const run = Bun.spawnSync(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...args, out]);
  if (run.exitCode !== 0) throw new Error(`ffmpeg failed for ${name}: ${run.stderr.toString()}`);
  return new Uint8Array(readFileSync(out));
}
/** A still picture: a soft gradient in the piece's colours. */
const picture = (name: string, colors: string[], radial = false) =>
  ffmpeg(name, [
    "-f",
    "lavfi",
    "-i",
    `gradients=s=1080x1350:${colors.map((c, i) => `c${i}=0x${c}`).join(":")}:nb_colors=${colors.length}:seed=7${radial ? ":type=radial" : ""}`,
    "-frames:v",
    "1",
  ]);
const cacauPng = picture("cacau-e-canela.png", ["2b150b", "9a5b32", "d9a066"], true);
const dezembroPng = picture("carrossel-dezembro.png", ["e9d5b9", "b98a62", "6f4a30"]);
const cdbPng = picture("o-que-e-cdb.png", ["0f3d3e", "2f7d6d", "9fd3b8"]);
const torraPng = picture("bastidores-da-torra-v2.png", ["3a2416", "c08a55", "f3e2c7"]);
/** "Vista Mar": 48 silent seconds of moving sea colours, vertical like a reel. */
const vistaMarMp4 = ffmpeg("vista-mar.mp4", [
  "-f",
  "lavfi",
  "-i",
  "gradients=s=360x640:r=12:c0=0x0b3954:c1=0x7fb7be:c2=0xe8d5b5:nb_colors=3:speed=0.02:d=48",
  "-c:v",
  "libx264",
  "-preset",
  "veryfast",
  "-crf",
  "34",
  "-pix_fmt",
  "yuv420p",
  "-an",
  "-movflags",
  "+faststart",
]);

// ── 2. Decisões: approvals waiting on Ana ───────────────────────────────────────────────────────────────────────────

/**
 * Demo only: an agent asked Ana for something in a client's group and waits on her. Ana's request, the agent's run
 * waiting for approval, the approval row with the Tool Gateway's own columns, its steps, then the card and Ana's
 * notification through the engine (`postPauseCards`, `notifyApproval`). The right hand's digest of approvals is not
 * queued, so Doug's DM keeps the single card the mock shows.
 */
async function askApproval(input: {
  agent: string;
  channel: string;
  ask: string;
  tool: string;
  scope: string;
  title: string;
  detail: string;
  why: string;
  params: (runId: string) => Promise<Record<string, unknown>>;
  minutesAgo: number;
}) {
  const [already] = await db
    .select()
    .from(schema.approvals)
    .where(
      and(
        eq(schema.approvals.orgId, ORG_ID),
        eq(schema.approvals.title, input.title),
        eq(schema.approvals.status, "pending"),
      ),
    );
  if (already) return already;
  const trigger = await say({
    channelId: input.channel,
    author: { type: "person", userId: anaId },
    body: input.ask,
    createdAt: ago(input.minutesAgo * MIN),
  });
  const [run] = await db
    .insert(schema.agentRuns)
    .values({
      orgId: ORG_ID,
      agentId: input.agent,
      channelId: input.channel,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 0,
      status: "waiting_approval",
      startedAt: ago((input.minutesAgo - 1) * MIN),
    })
    .returning();
  if (!run) throw new Error("run not inserted");
  const params = await input.params(run.id);
  const toolUseId = `toolu_demo_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const [approval] = await db
    .insert(schema.approvals)
    .values({
      orgId: ORG_ID,
      runId: run.id,
      agentId: input.agent,
      channelId: input.channel,
      threadRootId: trigger.id,
      toolUseId,
      tool: input.tool,
      scope: input.scope,
      connectionId: null,
      params,
      actionHash: actionHash({ tool: input.tool, scope: input.scope, connectionId: null, params }),
      title: input.title,
      detail: input.detail.slice(0, APPROVAL_DETAIL_CHARS),
      why: input.why,
      ownerUserId: anaId,
      requestedByUserId: anaId,
      highRisk: highRisk(input.tool, input.scope),
      expiresAt: new Date(Date.now() + KEEP_MS),
    })
    .returning();
  if (!approval) throw new Error("approval not inserted");
  await addRunStep(db, run, "tool_call", { toolUseId, name: input.tool, input: params, detail: input.detail });
  await addRunStep(db, run, "approval", { approvalId: approval.id, toolUseId, title: approval.title });
  const posted = await db.transaction((tx) =>
    postPauseCards(tx, run, { approvals: [approval], questions: [], secretRequestIds: [] }),
  );
  written.push(...posted.messages.map((m) => m.id));
  const linked = posted.approvals[0] ?? approval;
  await notifyApproval({ db, pubsub }, linked, await notifiedIds(db, linked));
  return linked;
}

/** Demo only: a picture the agent made, saved where it works (a file of that conversation). */
async function agentPicture(agent: string, channel: string, runId: string | null, name: string, bytes: Uint8Array) {
  const file = await createFileArtifact(
    artifacts,
    { type: "agent", agentId: agent, channelId: channel, threadId: null, runId },
    ORG_ID,
    { title: name.replace(/\.[a-z0-9]+$/, ""), name, contentType: "image/png", bytes },
  );
  return file.id;
}

let cacauApproval: typeof schema.approvals.$inferSelect | null = null;

async function seedDecisions() {
  const tomorrow10 = new Date();
  tomorrow10.setUTCDate(tomorrow10.getUTCDate() + 1);
  tomorrow10.setUTCHours(13, 0, 0, 0);
  cacauApproval = await askApproval({
    agent: rosa,
    channel: cafe,
    ask: "@rosa fecha a capa do Cacau e canela e deixa agendado pra amanhã às 10h no Instagram do Café Aurora.",
    tool: "instagram_scheduler",
    scope: "instagram:write",
    title: "Post “Cacau e canela”",
    detail: "Instagram do Café Aurora · amanhã 10h",
    why: "Capa pronta e legenda revisada: agendo o post do Café Aurora para amanhã às 10h.",
    params: async (runId) => ({
      account: "@cafeaurora",
      type: "image",
      title: "Cacau e canela",
      caption: "Notas de cacau e canela no blend da semana. Vem provar.",
      publish_at: tomorrow10.toISOString(),
      artifact_ids: [await agentPicture(rosa, cafe, runId, "cacau-e-canela.png", cacauPng)],
    }),
    minutesAgo: 9 * 60,
  });
  const ads = await askApproval({
    agent: junin,
    channel: ipe,
    ask: "@junin testa um impulsionamento pequeno no post de renda fixa da Ipê.",
    // Meta Ads' own budget tool (`set_budget`): a name with no verb reads in English on the card ("Quer budget").
    tool: "meta_ads_set_budget",
    scope: "ads:spend",
    title: "R$ 40 em anúncio",
    detail: "Ipê Investimentos · teste de 3 dias",
    why: "Teste de 3 dias no post de renda fixa, R$ 40 no total, para ver o custo por clique antes de investir mais.",
    params: async () => ({ account: "Ipê Investimentos", post: "Renda fixa é estratégia", amount_brl: 40, days: 3 }),
    minutesAgo: 3 * 60,
  });
  const carrossel = await askApproval({
    agent: rosa,
    channel: ipe,
    ask: "@rosa fecha o carrossel de dezembro da Ipê.",
    tool: "portal_delivery",
    scope: "portal:write",
    title: "Carrossel de dezembro",
    detail: "Ipê Investimentos · pronto para o cliente",
    why: "Os seis slides estão prontos: mando ao portal para a Ipê aprovar.",
    params: async (runId) => ({
      client: "ipe",
      type: "carousel",
      title: "Carrossel de dezembro",
      artifact_ids: [await agentPicture(rosa, ipe, runId, "carrossel-dezembro.png", dezembroPng)],
    }),
    minutesAgo: 2 * 60,
  });
  created.approvals = {
    [cacauApproval.title]: cacauApproval.id,
    [ads.title]: ads.id,
    [carrossel.title]: carrossel.id,
  };
}

// ── 1. Doug's DM with Ana and his run at work ───────────────────────────────────────────────────────────────────────

/**
 * Demo only: the mock's exchange in Doug's DM. His first message is the right hand's approvals card (`offer_approvals`'
 * own meta) with Rosa's post on it; Ana answers; his run is still at work, with two calls done and one running. The run
 * is inserted as the dispatcher would, with its heartbeat a month ahead: this demo has no worker for it, and the
 * stale-run sweep (`recovery.ts`) would otherwise end it as interrupted.
 */
async function seedDougDm() {
  const dm = await openPersonAgentDm(db, ORG_ID, anaId, doug);
  const ask = "Pode. E monta o relatório da semana pros 3 clientes?";
  const [said] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, ORG_ID), eq(schema.messages.channelId, dm.id), eq(schema.messages.body, ask)));
  if (!cacauApproval) throw new Error("the post's approval comes first");
  const [kept] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.orgId, ORG_ID),
        eq(schema.messages.channelId, dm.id),
        eq(schema.messages.body, "Approvals waiting: 1"),
      ),
    );
  const dougCard = (createdAt: Date) =>
    say({
      channelId: dm.id,
      author: { type: "agent", agentId: doug, runId: null, hop: 0, stretchId: null },
      body: "Approvals waiting: 1",
      meta: {
        ...bodyCode(APPROVALS_CARD),
        actionCard: {
          kind: "approvals",
          forUserId: anaId,
          params: {
            approvalIds: [cacauApproval?.id ?? ""],
            why: "Bom dia, Ana. Enquanto você dormia a Rosa fez as capas do Café Aurora e a Kiara montou 6 cobranças. Só preciso de um ok seu:",
          },
        },
      },
      createdAt,
    });
  if (said) {
    // Its first message, the mock's one request, comes back if a run of the seed took it away.
    if (!kept) await dougCard(ago(40 * MIN));
    created.dougDm = { channelId: dm.id, skipped: true };
    return;
  }
  const card = await say({
    channelId: dm.id,
    author: { type: "agent", agentId: doug, runId: null, hop: 0, stretchId: null },
    body: "Approvals waiting: 1",
    meta: {
      ...bodyCode(APPROVALS_CARD),
      actionCard: {
        kind: "approvals",
        forUserId: anaId,
        params: {
          approvalIds: [cacauApproval.id],
          why: "Bom dia, Ana. Enquanto você dormia a Rosa fez as capas do Café Aurora e a Kiara montou 6 cobranças. Só preciso de um ok seu:",
        },
      },
    },
    createdAt: ago(40 * MIN),
  });
  const trigger = await say({
    channelId: dm.id,
    author: { type: "person", userId: anaId },
    body: ask,
    createdAt: ago(6.5 * MIN),
  });
  const [run] = await db
    .insert(schema.agentRuns)
    .values({
      orgId: ORG_ID,
      agentId: doug,
      channelId: dm.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "dm",
      hop: 0,
      status: "running",
      startedAt: ago(6 * MIN),
      // Demo only: a month ahead, so no sweep takes the run while the screenshots are made.
      heartbeatAt: new Date(Date.now() + KEEP_MS),
      workingSince: ago(2 * MIN),
    })
    .returning();
  if (!run) throw new Error("run not inserted");
  const reply = await say({
    channelId: dm.id,
    author: { type: "agent", agentId: doug, runId: run.id, hop: 0 },
    body: "Deixa comigo. Te mostro antes de mandar.",
    createdAt: ago(5.5 * MIN),
  });
  // Its calls as the Tool Gateway records them (`tool_call` / `tool_result`), dated as they happened.
  const calls = [
    {
      name: "instagram_list_posts",
      input: { accounts: ["@cafeaurora", "@ventosulimoveis", "@ipeinvest"], period: "week" },
      connector: "Instagram",
      service: "instagram",
      detail: "Li os posts da semana",
      at: 5 * MIN,
      result: { at: 4.5 * MIN, content: "18 posts this week across 3 accounts." },
    },
    {
      name: "portal_board",
      input: {},
      builtIn: true,
      detail: "Vi o que os clientes aprovaram",
      at: 4 * MIN,
      // What the real tool answers on this server's portal, once the clients' posts are in (`dougReadsTheBoard`).
      result: { at: 3 * MIN, content: "" },
    },
    {
      name: "googlesheets_create_spreadsheet",
      input: { title: "Relatório da semana" },
      connector: "Planilhas Google",
      service: "googlesheets",
      detail: "Montando a planilha",
      at: 2 * MIN,
      result: null,
    },
  ];
  for (const [i, call] of calls.entries()) {
    const toolUseId = `toolu_demo_report_${i + 1}`;
    await addRunStep(db, run, "tool_call", {
      toolUseId,
      name: call.name,
      input: call.input,
      detail: call.detail,
      ...(call.builtIn ? { builtIn: true } : {}),
      ...(call.connector ? { connector: call.connector } : {}),
      ...(call.service ? { service: call.service } : {}),
    });
    await dateLastStep(run.id, ago(call.at));
    if (call.result) {
      await addRunStep(db, run, "tool_result", {
        toolUseId,
        name: call.name,
        isError: false,
        content: call.result.content,
        ...(call.connector ? { external: true } : {}),
      });
      await dateLastStep(run.id, ago(call.result.at));
    }
  }
  // Its own status line, as `set_status` writes it.
  await db
    .update(schema.agents)
    .set({
      statusSource: "self",
      statusText: "montando o relatório da semana",
      statusEmoji: null,
      statusBusy: false,
      statusRunId: run.id,
      statusUntil: null,
      statusKind: null,
      // The task it works on: the pane heads with it, as the mock ("Relatório da semana").
      statusSubject: "Relatório da semana",
      statusAt: ago(5 * MIN),
    })
    .where(and(eq(schema.agents.orgId, ORG_ID), eq(schema.agents.id, doug)));
  created.dougDm = { channelId: dm.id, card: card.id, ask: trigger.id, reply: reply.id, runId: run.id };
}

/** Demo only: the run's newest step gets the time it happened (`addRunStep` stamps now). */
async function dateLastStep(runId: string, at: Date) {
  await db.execute(sql`update ${schema.agentRunSteps} set created_at = ${at.toISOString()}::timestamptz
    where run_id = ${runId}::uuid and seq = (select max(seq) from ${schema.agentRunSteps} where run_id = ${runId}::uuid)`);
}

// ── 2. Decisões: Kiara asks for Gmail ───────────────────────────────────────────────────────────────────────────────

/**
 * Demo only: Kiara's request to connect Gmail in her DM with Ana, as `request_connection` writes it (the request row,
 * the Connect card) and the waiting notice to the person asked (`admin_ask`, reason `connector`). Ana owns the
 * workspace, so the real tool would ask nobody else and leave no notice; here she is the one asked, so the request
 * shows in Decisões as the mock has it. Its expiry job is not queued: the request waits as long as the demo does.
 */
async function seedGmailRequest() {
  const service = catalogConnector("gmail") ?? { id: "gmail", label: "Gmail" };
  const [open] = await db
    .select({ id: schema.connectionRequests.id })
    .from(schema.connectionRequests)
    .where(
      and(
        eq(schema.connectionRequests.orgId, ORG_ID),
        eq(schema.connectionRequests.agentId, kiara),
        eq(schema.connectionRequests.service, service.id),
        eq(schema.connectionRequests.state, "waiting"),
      ),
    );
  if (open) {
    created.gmailRequest = { id: open.id, skipped: true };
    return;
  }
  const dm = await openPersonAgentDm(db, ORG_ID, anaId, kiara);
  const trigger = await say({
    channelId: dm.id,
    author: { type: "person", userId: anaId },
    body: "Kiara, monta as cobranças de novembro dos clientes e manda hoje?",
    createdAt: ago(11 * 60 * MIN),
  });
  const [run] = await db
    .insert(schema.agentRuns)
    .values({
      orgId: ORG_ID,
      agentId: kiara,
      channelId: dm.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "dm",
      hop: 0,
      status: "waiting_input",
      startedAt: ago((11 * 60 - 1) * MIN),
    })
    .returning();
  if (!run) throw new Error("run not inserted");
  const author = { type: "agent" as const, agentId: kiara, runId: run.id, hop: 0 };
  await say({
    channelId: dm.id,
    author,
    body: "Montei as 6 cobranças de novembro. Para mandar pelo seu e-mail, preciso que você conecte o Gmail.",
  });
  const id = Bun.randomUUIDv7();
  const until = new Date(Date.now() + KEEP_MS);
  const why = "6 cobranças esperando";
  const next = "Mando as 6 cobranças de novembro pelo seu Gmail e te aviso quando saírem.";
  const request = {
    id,
    agentId: kiara,
    runId: run.id,
    state: "waiting",
    askedUserIds: [anaId],
    until: until.toISOString(),
  };
  await db.insert(schema.connectionRequests).values({
    id,
    orgId: ORG_ID,
    agentId: kiara,
    runId: run.id,
    channelId: dm.id,
    threadId: null,
    requestedForUserId: anaId,
    service: service.id,
    label: service.label,
    why,
    nextStep: next,
    askedUserIds: [anaId],
    expiresAt: until,
  });
  const card = await say({
    channelId: dm.id,
    author,
    body: `Connect ${service.label}: ${why}`,
    meta: {
      ...bodyCode(CONNECT_APP_CARD, { name: service.label }),
      actionCard: { kind: "connect_app", forUserId: anaId, params: { connector: service.id, why, request } },
    },
  });
  await db
    .update(schema.connectionRequests)
    .set({ messageId: card.id })
    .where(and(eq(schema.connectionRequests.orgId, ORG_ID), eq(schema.connectionRequests.id, id)));
  // The call that asked, as the Tool Gateway records it.
  await addRunStep(db, run, "tool_call", {
    toolUseId: "toolu_demo_gmail",
    name: "request_connection",
    input: { service: service.id, why, next },
    builtIn: true,
    detail: service.label,
  });
  await notify(
    { db, pubsub },
    {
      orgId: ORG_ID,
      userIds: [anaId],
      kind: "admin_ask",
      groupKey: `admin-ask:connector:${id}`,
      waiting: true,
      actor: { type: "agent", id: kiara },
      source: { channelId: dm.id, messageId: card.id, agentId: kiara, userId: anaId, runId: run.id },
      latest: { reason: "connector", title: service.label, text: why },
    },
  );
  created.gmailRequest = { id, channelId: dm.id, card: card.id, runId: run.id };
}

// ── 3. The clients' change requests ─────────────────────────────────────────────────────────────────────────────────

/** Demo only: the portal post titled so for that client, if it is there. */
async function postNamed(client: string, title: string) {
  const [post] = await db
    .select()
    .from(schema.portalPosts)
    .where(
      and(
        eq(schema.portalPosts.orgId, ORG_ID),
        eq(schema.portalPosts.client, client),
        eq(schema.portalPosts.title, title),
      ),
    );
  return post ?? null;
}

/**
 * Demo only: a post goes to the client (the portal's own upload and send), and the client sends it back with words
 * (`clientDecision`, as the client's page does). The note is then dated `minutesAgo`, when the mock says it came.
 */
async function sentBack(input: {
  client: string;
  title: string;
  type: "carousel" | "reel";
  files: { name: string; bytes: Uint8Array }[];
  /** Drive files instead of loose bytes: the send then goes as the team's does (`sendForApproval`). */
  drive?: { id: string; name: string; bytes: Uint8Array }[];
  card?: string;
  note: string;
  atSeconds?: number;
  by: string;
  minutesAgo: number;
}) {
  const before = await postNamed(input.client, input.title);
  if (before) return { postId: before.id, skipped: true };
  const key = `demo:${input.client}:${input.title}`;
  const drive = input.drive ?? [];
  const job = drive.length
    ? await sendForApproval(
        portal,
        async (id) => {
          const f = drive.find((d) => d.id === id);
          if (!f) throw new Error(`no Drive file ${id}`);
          return f;
        },
        {
          client: input.client,
          type: input.type,
          artifactIds: drive.map((d) => d.id),
          title: input.title,
          ...(input.card ? { card: input.card } : {}),
          key,
          by: `user:${anaId}`,
        },
      )
    : await portal.send({
        client: input.client,
        type: input.type,
        files: await Promise.all(input.files.map((f) => portal.upload(f.name, f.bytes))),
        title: input.title,
        ...(input.card ? { card: input.card } : {}),
        key,
        by: `user:${anaId}`,
      });
  if (!job.item) throw new Error(`the send of ${input.title} made no post`);
  await clientDecision(
    { db },
    { orgId: ORG_ID, client: input.client },
    { postId: job.item, decision: "adjust", text: input.note, atSeconds: input.atSeconds ?? null, by: input.by },
  );
  const at = ago(input.minutesAgo * MIN);
  await db
    .update(schema.portalPostNotes)
    .set({ at })
    .where(and(eq(schema.portalPostNotes.orgId, ORG_ID), eq(schema.portalPostNotes.postId, job.item)));
  // Sent a little before the client answered, and answered at `at`: dated so, as the portal would have them.
  await db
    .update(schema.portalPosts)
    .set({ createdAt: ago((input.minutesAgo + 30) * MIN), updatedAt: at })
    .where(eq(schema.portalPosts.id, job.item));
  return { postId: job.item };
}

let vistaMarNoteId: string | null = null;

async function seedClientChanges() {
  // The demo's older change request (Café Aurora, "Bastidores da torra") gets its next version, as the team would
  // answer it (`newVersion`): Decisões then lists the two requests the mock shows.
  const torra = await postNamed("aurora", "Bastidores da torra");
  if (torra && (torra.status === "adjust_requested" || torra.status === "adjusting")) {
    const upload = await portal.upload("bastidores-da-torra-v2.png", torraPng);
    await portal.newVersion("aurora", torra.id, {
      files: [upload],
      note: "Foto da torra trocada por uma com mais luz.",
      key: `demo:aurora:${torra.id}:v2`,
      by: `user:${anaId}`,
    });
  }
  // Who made each piece is on its card (Rosa the carousel, Sony the reel): Decisões hands the request back to them.
  const [rosaMember, sonyMember] = await memberIdsByName(db, ORG_ID, ["rosa", "sony"]);
  // Ipê's carousel: its card on the schedule, and Rosa's three slides in the Drive, sent as the team sends
  // (`sendForApproval` with the card), which leaves them on the card: the overview's "Última resposta" pictures the
  // post by its first slide (`PipelineEntry.file`).
  const [cdbFound] = await db
    .select({ id: schema.portalCards.id })
    .from(schema.portalCards)
    .where(
      and(
        eq(schema.portalCards.orgId, ORG_ID),
        eq(schema.portalCards.client, "ipe"),
        eq(schema.portalCards.title, "O que é CDB"),
      ),
    );
  const cdbCard =
    cdbFound ??
    (await portal.createCard("ipe", {
      title: "O que é CDB",
      type: "carousel",
      state: "doing",
      members: rosaMember ? [rosaMember] : [],
    }));
  const cdbSent = Boolean(await postNamed("ipe", "O que é CDB"));
  const cdbSlides = cdbSent
    ? []
    : await Promise.all(
        [1, 2, 3].map(async (n) => {
          const name = `o-que-e-cdb-${n}.png`;
          return { id: await agentPicture(rosa, ipe, null, name, cdbPng), name, bytes: cdbPng };
        }),
      );
  const [vistaCard] = await db
    .select({ id: schema.portalCards.id })
    .from(schema.portalCards)
    .where(
      and(
        eq(schema.portalCards.orgId, ORG_ID),
        eq(schema.portalCards.client, "ventosul"),
        eq(schema.portalCards.title, "Vista Mar"),
      ),
    );
  const vista =
    vistaCard ??
    (await portal.createCard("ventosul", {
      title: "Vista Mar",
      type: "reel",
      state: "doing",
      members: sonyMember ? [sonyMember] : [],
    }));
  if (vistaCard && sonyMember) await portal.updateCard(vistaCard.id, { members: [sonyMember] });
  const ipePost = await sentBack({
    client: "ipe",
    title: "O que é CDB",
    type: "carousel",
    files: [
      { name: "o-que-e-cdb-1.png", bytes: cdbPng },
      { name: "o-que-e-cdb-2.png", bytes: cdbPng },
      { name: "o-que-e-cdb-3.png", bytes: cdbPng },
    ],
    drive: cdbSlides,
    card: cdbCard.id,
    note: "Pode ser num verde mais claro?",
    by: "Ipê Investimentos",
    minutesAgo: 60,
  });
  const ventoPost = await sentBack({
    client: "ventosul",
    title: "Vista Mar",
    type: "reel",
    files: [{ name: "vista-mar.mp4", bytes: vistaMarMp4 }],
    card: vista.id,
    note: "Trocar a música do vídeo",
    atSeconds: 31,
    by: "Vento Sul Imóveis",
    minutesAgo: 3 * 60,
  });
  const [note] = await db
    .select({ id: schema.portalPostNotes.id })
    .from(schema.portalPostNotes)
    .where(and(eq(schema.portalPostNotes.orgId, ORG_ID), eq(schema.portalPostNotes.postId, ventoPost.postId)));
  vistaMarNoteId = note?.id ?? null;
  created.changeRequests = { ipe: ipePost, ventosul: ventoPost, auroraTorraAnswered: Boolean(torra) };
}

// ── 4. Café Aurora's schedule ───────────────────────────────────────────────────────────────────────────────────────

type Stage = "todo" | "doing" | "approval" | "adjusting" | "scheduled";
interface PlanCardSeed {
  week: number;
  title: string;
  type: "reel" | "carousel" | "story";
  stage: Stage;
  day: number;
  who: "Rosa" | "Sony";
  labels?: string[];
  comments?: string[];
  checklist?: [string, boolean][];
}

/** The mock's cards, week by week (December). */
const PLAN: PlanCardSeed[] = [
  {
    week: 1,
    title: "Notas de cacau & canela",
    type: "reel",
    stage: "approval",
    day: 3,
    who: "Rosa",
    comments: ["Capa com a xícara de lado, como a de outubro.", "Feito: subi a versão com a capa nova."],
    checklist: [
      ["Capa", true],
      ["Legenda", true],
      ["Música", false],
    ],
  },
  {
    week: 1,
    title: "5 jeitos de pedir seu café",
    type: "carousel",
    stage: "doing",
    day: 5,
    who: "Rosa",
    checklist: [
      ["Roteiro dos 5 slides", true],
      ["Fotos da loja", false],
      ["Arte final", false],
      ["Legenda", false],
    ],
  },
  { week: 1, title: "Bastidores da loja 3", type: "story", stage: "todo", day: 6, who: "Sony" },
  {
    week: 1,
    title: "Lançamento do panetone",
    type: "reel",
    stage: "scheduled",
    day: 7,
    who: "Sony",
    labels: ["Impulsionar"],
    comments: [
      "Corte de 30 s com o panetone abrindo no começo.",
      "Cliente aprovou de primeira.",
      "Agendado para as 10h do dia 7.",
      "Impulsionar por 3 dias depois de postar.",
    ],
  },
  {
    week: 2,
    title: "Natal no Café Aurora",
    type: "carousel",
    stage: "adjusting",
    day: 10,
    who: "Rosa",
    comments: ["Trocar o vermelho pelo dourado da marca."],
  },
  { week: 2, title: "Enquete: qual sabor?", type: "story", stage: "todo", day: 12, who: "Rosa" },
  { week: 2, title: "Receita de chocolate quente", type: "reel", stage: "todo", day: 13, who: "Sony" },
  { week: 3, title: "Presentes de Natal", type: "carousel", stage: "todo", day: 17, who: "Rosa" },
  { week: 3, title: "Fim de ano na loja", type: "reel", stage: "todo", day: 20, who: "Sony" },
];
const WEEKS = ["Semana 1", "Semana 2", "Semana 3"];

/**
 * Demo only: Café Aurora's lists, label and cards through the portal's own functions (`createList`, `createLabel`,
 * `createCard`, `comment`). A card past the team's stages became a post: sent (Para aprovação), sent and taken back by
 * the team to adjust (Em ajuste), or sent, approved by the client and scheduled (Agendado).
 */
async function seedSchedule() {
  const now = new Date();
  // The coming December (this year's until it ends).
  const year = now.getUTCFullYear();
  const date = (day: number) => `${year}-12-${String(day).padStart(2, "0")}`;
  const lists = [];
  // Each list its own week, Thursday to Monday as the mock draws them (3–7, 10–14, 17–21 Dec): where a card carried
  // into it goes and the range its head says (docs/adr/doug-0057-redesign-vidro-celular.md, addendum 2026-11-22).
  for (const [i, name] of WEEKS.entries()) {
    const week = { from: date(3 + i * 7), to: date(7 + i * 7) };
    const list = await portal.createList("aurora", name, "plan", week);
    lists.push(list.week ? list : await portal.setListWeek(list.id, week));
  }
  const labels = await portal.labels();
  const boost = labels.find((l) => l.name === "Impulsionar") ?? (await portal.createLabel("Impulsionar", "green"));
  const existing = new Set((await portal.cards("aurora")).map((c) => c.title));
  const [rosaMember, sonyMember] = await memberIdsByName(db, ORG_ID, ["rosa", "sony"]);
  const made: Record<string, string> = {};
  for (const seed of PLAN) {
    if (existing.has(seed.title)) continue;
    const member = seed.who === "Rosa" ? rosaMember : sonyMember;
    const card = await portal.createCard("aurora", {
      title: seed.title,
      type: seed.type,
      state: seed.stage === "todo" ? "todo" : "doing",
      date: date(seed.day),
      list: lists[seed.week - 1]?.id ?? null,
      members: member ? [member] : [],
      labels: (seed.labels ?? []).map((name) => (name === boost.name ? boost.id : name)),
      checklist: (seed.checklist ?? []).map(([text, done]) => ({ id: crypto.randomUUID(), text, done })),
    });
    for (const [i, text] of (seed.comments ?? []).entries()) {
      await portal.comment(card.id, text, i % 2 === 0 ? anaId : `agent:${member}`);
    }
    if (seed.stage === "approval" || seed.stage === "adjusting" || seed.stage === "scheduled") {
      const files =
        seed.type === "reel"
          ? [await portal.upload(`${slug(seed.title)}.mp4`, vistaMarMp4)]
          : [await portal.upload(`${slug(seed.title)}-1.png`, dezembroPng)];
      const cover = seed.type === "reel" ? await portal.upload(`${slug(seed.title)}-capa.png`, cacauPng) : undefined;
      const job = await portal.send({
        client: "aurora",
        type: seed.type,
        files,
        ...(cover ? { cover } : {}),
        title: seed.title,
        card: card.id,
        key: `demo:aurora:${card.id}`,
        by: `user:${anaId}`,
      });
      if (!job.item) throw new Error(`the send of ${seed.title} made no post`);
      if (seed.stage === "adjusting") await portal.editItem("aurora", job.item, { status: "adjusting" });
      if (seed.stage === "scheduled") {
        await clientDecision(
          { db },
          { orgId: ORG_ID, client: "aurora" },
          { postId: job.item, decision: "approve", by: "Café Aurora" },
        );
        await portal.scheduleItem("aurora", job.item, `${date(seed.day)}T13:00:00.000Z`);
      }
    }
    made[seed.title] = card.id;
  }
  created.schedule = { lists: Object.fromEntries(lists.map((l) => [l.name, l.id])), cards: made };
  // Demo only: the portal's own pass that keeps tasks in step with cards, run here with nobody to tell (no pubsub, so
  // `announcePortalStages` is not reached). The cards get their tasks now, and a server started on this database later
  // finds nothing new to announce: no agent is started on a change and no notice lands in Doug's DM.
  const sync = await syncPortalTasks({ db, embedded: true }, portal, ORG_ID);
  created.portalSync = { tasksMade: sync.created, changesNotAnnounced: sync.changes.length };
}

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// ── 5. Revisão: "Vista Mar", version 3 ──────────────────────────────────────────────────────────────────────────────

/**
 * Demo only: Sony sends "Vista Mar" for review three times (`sendForReview`, one file per version). Ana's comment on
 * version 2 ("Logo maior no começo", `addReviewNote`) went to Sony with that round, so version 3 answers it; the round's
 * decision itself is not replayed (it would start a run of Sony's that this demo can't serve): the note is only marked
 * sent. The client's comment on version 3 is written as `bringClientNotes` writes one from the portal.
 */
async function seedReview() {
  const [before] = await db
    .select({ id: schema.videoReviews.id })
    .from(schema.videoReviews)
    .where(and(eq(schema.videoReviews.orgId, ORG_ID), eq(schema.videoReviews.title, "Vista Mar")));
  if (before) {
    created.review = { id: before.id, skipped: true };
    return;
  }
  const trigger = await say({
    channelId: ventoSul,
    author: { type: "person", userId: anaId },
    body: "@sony monta o reels do Vista Mar, 48 s, com a logo no começo.",
    createdAt: ago(26 * 60 * MIN),
  });
  const deps = { db, pubsub, artifacts, engines: () => [], publicUrl: process.env.PUBLIC_URL ?? "" };
  const ctx = {
    orgId: ORG_ID,
    agentId: sony,
    runId: "",
    channelId: ventoSul,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
  };
  const notes = ["Primeiro corte, 48 s.", "Cores do mar mais quentes e a cartela no fim.", "Logo maior no começo."];
  let reviewId: string | undefined;
  for (const [i, note] of notes.entries()) {
    const version = i + 1;
    const file = await createFileArtifact(
      artifacts,
      { type: "agent", agentId: sony, channelId: ventoSul, threadId: null, runId: null },
      ORG_ID,
      {
        title: `Vista Mar v${version}`,
        name: `vista-mar-v${version}.mp4`,
        contentType: "video/mp4",
        bytes: vistaMarMp4,
      },
    );
    const sent = await sendForReview(deps, ctx, {
      artifactId: file.id,
      title: "Vista Mar",
      client: "Vento Sul",
      note,
      ...(reviewId
        ? { reviewId }
        : { brief: "Reels de 48 s do lançamento Vista Mar: logo no começo, cartela no fim." }),
    });
    reviewId = sent.review.id;
    if (version === 2) {
      const asked = await addReviewNote({ db, pubsub }, anaId, ORG_ID, reviewId, {
        version: 2,
        atMs: 11_000,
        body: "Logo maior no começo",
      });
      await db
        .update(schema.videoReviewNotes)
        .set({ sentAt: ago(3.5 * 60 * MIN) })
        .where(eq(schema.videoReviewNotes.id, asked.id));
    }
  }
  if (!reviewId) throw new Error("no review made");
  await db.insert(schema.videoReviewNotes).values({
    orgId: ORG_ID,
    reviewId,
    version: 3,
    atMs: 31_000,
    page: null,
    x: null,
    y: null,
    body: "Trocar a música",
    attachments: [],
    authorName: "Cliente",
    externalId: `portal:${vistaMarNoteId ?? crypto.randomUUID()}`,
    fromClient: true,
    sentAt: ago(3 * 60 * MIN),
  });
  created.review = { id: reviewId, channelId: ventoSul };
}

/**
 * Demo only: the routing job of every message this seed wrote is marked done. They are fictional, and no agent in the
 * demo has an AI: a run started for one of them would fail and post its "no AI" card in the very conversations the
 * screenshots show. Their notification jobs stay queued.
 */
async function unrouted() {
  if (written.length === 0) return;
  await db.execute(sql`update ${schema.outbox} set status = 'done', completed_at = now()
    where org_id = ${ORG_ID}::uuid and kind = 'message.posted' and status = 'pending'
      and payload->>'messageId' in (${sql.join(
        written.map((id) => sql`${id}`),
        sql`, `,
      )})`);
}

/**
 * Demo only: the client's cards from before this seed that sit in no list go on a shelf of its materials ("Arquivo"),
 * so the Cronograma shows the mock's three weeks and nothing else; they stay one tab away (Materiais).
 */
async function shelveOlderCards() {
  const loose = await db
    .select({ id: schema.portalCards.id })
    .from(schema.portalCards)
    .where(
      and(
        eq(schema.portalCards.orgId, ORG_ID),
        eq(schema.portalCards.client, "aurora"),
        sql`${schema.portalCards.list} is null`,
      ),
    );
  if (loose.length === 0) return;
  const [shelf] =
    (await db
      .select({ id: schema.portalLists.id })
      .from(schema.portalLists)
      .where(
        and(
          eq(schema.portalLists.orgId, ORG_ID),
          eq(schema.portalLists.client, "aurora"),
          eq(schema.portalLists.kind, "materials"),
          eq(schema.portalLists.name, "Arquivo"),
        ),
      )) ?? [];
  const shelfId =
    shelf?.id ??
    (
      await db
        .insert(schema.portalLists)
        .values({ orgId: ORG_ID, client: "aurora", name: "Arquivo", kind: "materials", position: 0 })
        .returning({ id: schema.portalLists.id })
    )[0]?.id;
  if (!shelfId) return;
  await db
    .update(schema.portalCards)
    .set({ list: shelfId })
    .where(
      inArray(
        schema.portalCards.id,
        loose.map((c) => c.id),
      ),
    );
  created.shelved = loose.length;
}

/**
 * Demo only: Ana's conversation with the Doug starts a session ("Nova sessão", docs/adr/doug-0056-conversation-
 * sessions.md) just before this seed's exchange, so the screen shows the mock's conversation and not the demo's older
 * messages, which stay in "Sessões anteriores".
 */
async function freshDougSession() {
  const dm = await openPersonAgentDm(db, ORG_ID, anaId, doug);
  const [first] = await db
    .select({ at: schema.messages.createdAt })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.orgId, ORG_ID),
        eq(schema.messages.channelId, dm.id),
        eq(schema.messages.body, "Approvals waiting: 1"),
      ),
    )
    .orderBy(schema.messages.createdAt)
    .limit(1);
  if (!first) return;
  const startedAt = new Date(first.at.getTime() - 1000);
  const [had] = await db
    .select({ id: schema.conversationSessions.id })
    .from(schema.conversationSessions)
    .where(and(eq(schema.conversationSessions.channelId, dm.id), eq(schema.conversationSessions.startedAt, startedAt)));
  if (had) return;
  await db
    .insert(schema.conversationSessions)
    .values({ id: crypto.randomUUID(), orgId: ORG_ID, channelId: dm.id, startedBy: anaId, startedAt });
  created.dougSession = startedAt.toISOString();
}

// ── 6. The mock's sample, wherever a screen still differs only by its data ──────────────────────────────────────────

/**
 * Demo only: the step titles of Doug's run in plain words, per call. What a finished one came to is its tool's own
 * result (the board's counts, `dougReadsTheBoard`); a connector's call shows its app's name.
 */
const DOUG_STEPS = [
  { name: "instagram_list_posts", detail: "Li os posts da semana", service: "Instagram" },
  { name: "portal_board", detail: "Vi o que os clientes aprovaram", service: "Portal" },
  { name: "googlesheets_create_spreadsheet", detail: "Montando a planilha", service: "Planilhas Google" },
];

/**
 * Demo only: Doug's run (seeded once) reads as just started each time the seed runs: the exchange and the steps dated
 * as the mock has them before now, the steps' titles and sublines in plain words.
 */
async function refreshDougRun() {
  const dm = await openPersonAgentDm(db, ORG_ID, anaId, doug);
  const [ask] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.orgId, ORG_ID),
        eq(schema.messages.channelId, dm.id),
        eq(schema.messages.body, "Pode. E monta o relatório da semana pros 3 clientes?"),
      ),
    );
  if (!ask) return;
  const [run] = await db
    .select({
      id: schema.agentRuns.id,
      orgId: schema.agentRuns.orgId,
      agentId: schema.agentRuns.agentId,
      channelId: schema.agentRuns.channelId,
      background: schema.agentRuns.background,
    })
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.orgId, ORG_ID), eq(schema.agentRuns.triggerMessageId, ask.id)));
  if (!run) return;
  const at = (min: number) => ago(min * MIN).toISOString();
  const dated = async (body: string, min: number) =>
    db.execute(sql`update ${schema.messages} set created_at = ${at(min)}::timestamptz
      where org_id = ${ORG_ID}::uuid and channel_id = ${dm.id}::uuid and body = ${body}`);
  await dated("Approvals waiting: 1", 40);
  await dated("Pode. E monta o relatório da semana pros 3 clientes?", 6.5);
  await dated("Deixa comigo. Te mostro antes de mandar.", 5.5);
  await db
    .update(schema.agentRuns)
    .set({ startedAt: ago(6 * MIN), workingSince: ago(2 * MIN), heartbeatAt: new Date(Date.now() + KEEP_MS) })
    .where(eq(schema.agentRuns.id, run.id));
  // Its own line, tied to this run (a line outlives its run only by its end time): what it does, and the task.
  await db
    .update(schema.agents)
    .set({
      statusSource: "self",
      statusText: "montando o relatório da semana",
      statusRunId: run.id,
      statusSubject: "Relatório da semana",
      statusAt: ago(5 * MIN),
    })
    .where(and(eq(schema.agents.orgId, ORG_ID), eq(schema.agents.id, doug)));
  // Each call's step and its result: plain words for the title, dated as the mock has them. An earlier seed wrote a
  // line for the screen into the results (`data.summary`): it goes, and what a step came to is its tool's own answer.
  const times = { call: [5, 4, 2], result: [4.5, 3] };
  for (const [i, step] of DOUG_STEPS.entries()) {
    const toolUseId = `toolu_demo_report_${i + 1}`;
    await db.execute(sql`update ${schema.agentRunSteps}
      set data = data || ${JSON.stringify({ detail: step.detail, service: step.service })}::jsonb,
        created_at = ${at(times.call[i] ?? 2)}::timestamptz
      where run_id = ${run.id}::uuid and kind = 'tool_call' and data->>'toolUseId' = ${toolUseId}`);
    const result = times.result[i];
    if (result !== undefined)
      await db.execute(sql`update ${schema.agentRunSteps} set created_at = ${at(result)}::timestamptz,
          data = data #- '{data,summary}'
        where run_id = ${run.id}::uuid and kind = 'tool_result' and data->>'toolUseId' = ${toolUseId}`);
  }
  await db
    .update(schema.agents)
    .set({ statusText: "montando o relatório da semana", statusAt: ago(5 * MIN) })
    .where(and(eq(schema.agents.orgId, ORG_ID), eq(schema.agents.id, doug)));
  // No plan: the Doug answers on the API here, and only a computer brain's turn carries one (TodoWrite, Codex's to-do
  // list). A plan an earlier seed wrote on this run goes.
  await db.execute(sql`delete from ${schema.agentRunSteps}
    where run_id = ${run.id}::uuid and kind = 'context' and data ? 'plan'`);
  created.dougRunRefreshed = run.id;
}

/** The mock's table in the Doug's report (desk.html, the agent pane): client, posts, reach and first-time approvals. */
const REPORT_ROWS: [string, number, number, number][] = [
  ["Café Aurora", 8, 42310, 1],
  ["Vento Sul", 5, 18904, 0.8],
  ["Ipê", 5, 9122, 0.8],
];

/**
 * The file the Doug's run is making: a live spreadsheet "Relatório da semana" in Ana's DM with him, made through the
 * engine (`createLiveFile`, the sheet written by `spreadsheetFromData`), so its preview is the server's own. Touched a
 * minute before now on each run of the seed: the agent pane shows the newest file changed since the run started.
 */
async function seedReport() {
  const dm = await openPersonAgentDm(db, ORG_ID, anaId, doug);
  const title = "Relatório da semana";
  // Made again on each run (the one before goes to the trash), so it always reads as the mock's.
  await db
    .update(schema.artifacts)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(schema.artifacts.orgId, ORG_ID),
        eq(schema.artifacts.channelId, dm.id),
        eq(schema.artifacts.title, title),
        eq(schema.artifacts.kind, "spreadsheet"),
        sql`${schema.artifacts.deletedAt} is null`,
      ),
    );
  const [run] = await db
    .select({ id: schema.agentRuns.id })
    .from(schema.agentRuns)
    .where(
      and(
        eq(schema.agentRuns.orgId, ORG_ID),
        eq(schema.agentRuns.channelId, dm.id),
        eq(schema.agentRuns.status, "running"),
      ),
    );
  const bold = { b: 1 as const };
  const right = { ha: "r" as const };
  const cells: SheetCellData[] = ["Cliente", "Posts", "Alcance", "Aprov."].map((v, c) => ({
    r: 0,
    c,
    v,
    s: c === 0 ? bold : { ...bold, ...right },
  }));
  for (const [i, [client, posts, reach, approved]] of REPORT_ROWS.entries()) {
    cells.push(
      { r: i + 1, c: 0, v: client },
      { r: i + 1, c: 1, v: posts },
      // The reach as a number: the pane writes it in the reader's digits ("42.310" in pt-BR).
      { r: i + 1, c: 2, v: reach, s: { ...right, nf: "#,##0" } },
      { r: i + 1, c: 3, v: approved, s: { nf: "0%" } },
    );
  }
  const made = await createLiveFile(
    artifacts,
    { type: "agent", agentId: doug, channelId: dm.id, threadId: null, runId: run?.id ?? null },
    ORG_ID,
    {
      kind: "spreadsheet",
      title,
      channelId: dm.id,
      locale: "pt-BR",
      init: (doc) => spreadsheetFromData(doc, { sheets: [{ name: "Relatório", rows: 4, cols: 4, cells }] }, SYSTEM),
    },
  );
  await db
    .update(schema.artifacts)
    .set({ updatedAt: ago(MIN) })
    .where(eq(schema.artifacts.id, made.id));
  created.report = made.id;
}

/** The team beside Ana: the mock's "6 agentes · 5 pessoas" and Bruno, in Café Aurora's group. */
const PEOPLE = [
  { name: "Bruno", email: "bruno@estudiofarol.example" },
  { name: "Marina Alves", email: "marina@estudiofarol.example" },
  { name: "Lucas Prado", email: "lucas@estudiofarol.example" },
  { name: "Júlia Reis", email: "julia@estudiofarol.example" },
];
/** The demo's agents past the mock's six: archived, so the team counts and lists as the mock's. */
const PAST_THE_MOCK = ["chess", "copywriter", "cortes", "pesquisador-growth", "suporte", "humanizador"];

async function seedTeam() {
  const ids: Record<string, string> = {};
  for (const p of PEOPLE) {
    const [had] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, p.email));
    const id = had?.id ?? `demo-${slug(p.name)}`;
    if (!had) await db.insert(schema.users).values({ id, name: p.name, email: p.email, emailVerified: true });
    else await db.update(schema.users).set({ name: p.name }).where(eq(schema.users.id, id));
    await db
      .insert(schema.organizationMembers)
      .values({ orgId: ORG_ID, userId: id, role: "member", handle: slug(p.name.split(" ")[0] ?? p.name) })
      .onConflictDoNothing();
    ids[p.name] = id;
  }
  const past = agentRows.filter((a) => PAST_THE_MOCK.includes(a.handle)).map((a) => a.id);
  if (past.length > 0)
    await db
      .update(schema.agents)
      .set({ archivedAt: new Date() })
      .where(and(eq(schema.agents.orgId, ORG_ID), inArray(schema.agents.id, past), sql`archived_at is null`));
  // Ana's sidebar as the mock's: nothing pinned under the Doug, Time with Rosa and Kiara.
  await setMySidebarView(db, ORG_ID, anaId, {
    agentSort: "recent",
    showAllAgents: false,
    pins: { agents: [], channels: [], people: [] },
    hiddenAgents: [sony, junin, agentId("mark")],
  });
  created.team = { people: Object.keys(ids).length + 1, archived: past.length };
  return ids;
}

/** Ana's channels as the mock's Clientes: the three clients only (she leaves the studio's own channels). */
async function clientsOnly() {
  const others = channelRows.filter((c) => c.name === "estudio" || c.name === "general").map((c) => c.id);
  if (others.length === 0) return;
  await db
    .update(schema.channels)
    .set({ archivedAt: new Date() })
    .where(and(eq(schema.channels.orgId, ORG_ID), inArray(schema.channels.id, others), sql`archived_at is null`));
  await db
    .delete(schema.channelMembers)
    .where(
      and(
        eq(schema.channelMembers.orgId, ORG_ID),
        eq(schema.channelMembers.userId, anaId),
        inArray(schema.channelMembers.channelId, others),
      ),
    );
}

/** Where a cover's last line of title starts: near its foot, as the mock's cards (the row shows them nearly whole). */
const COVER_BOTTOM = 1100;
/** The covers' drawing, kept on Rosa's message: one of another version is drawn again. */
const COVER_V = 5;
/** A cover as Rosa draws them: the gradient, the client's name small, the title in a serif under it. */
function cover(name: string, colors: string[], title: string[]) {
  const font = "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf";
  const text = (t: string) => t.replaceAll("\\", "").replaceAll(":", "\\:").replaceAll("'", "’");
  const lines = title.map(
    (line, i) =>
      `drawtext=fontfile=${font}:text='${text(line)}':fontcolor=0xF7EFE6:fontsize=104:x=80:y=${COVER_BOTTOM - (title.length - 1 - i) * 118}`,
  );
  return ffmpeg(name, [
    "-f",
    "lavfi",
    "-i",
    `gradients=s=1080x1350:${colors.map((c, i) => `c${i}=0x${c}`).join(":")}:nb_colors=${colors.length}:seed=7:type=radial`,
    "-vf",
    [
      `drawtext=fontfile=${font}:text='CAFÉ AURORA':fontcolor=0xF7EFE6@0.75:fontsize=44:x=82:y=${COVER_BOTTOM - (title.length - 1) * 118 - 64}`,
      ...lines,
    ].join(","),
    "-frames:v",
    "1",
  ]);
}

/**
 * Café Aurora's group as the mock (s=grupo): a session starts before the exchange (the demo's older talk stays in
 * "Sessões anteriores"), Ana asks Rosa for 3 covers, Rosa answers with them, Sony offers a reel. Ana read up to her own
 * message, so the group shows 2 unread. The group's people: Rosa, Sony, the Doug, Ana and Bruno.
 */
async function seedCafeGroup(people: Record<string, string>) {
  const keep = new Set([doug, rosa, sony]);
  const others = agentRows.filter((a) => !keep.has(a.id)).map((a) => a.id);
  await db
    .delete(schema.channelMembers)
    .where(
      and(
        eq(schema.channelMembers.orgId, ORG_ID),
        eq(schema.channelMembers.channelId, cafe),
        inArray(schema.channelMembers.agentId, others),
      ),
    );
  const bruno = people.Bruno;
  if (bruno)
    await db
      .insert(schema.channelMembers)
      .values({ orgId: ORG_ID, channelId: cafe, userId: bruno })
      .onConflictDoNothing();
  // The Doug is in the client's group with Rosa and Sony (the mock's "Rosa, Sony, Doug e você"), on a fresh base too.
  await db
    .insert(schema.channelMembers)
    .values({ orgId: ORG_ID, channelId: cafe, agentId: doug })
    .onConflictDoNothing();
  const ask = "@rosa 3 capas pro post de cacau e canela, estilo de outubro";
  const [had] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, ORG_ID), eq(schema.messages.channelId, cafe), eq(schema.messages.body, ask)));
  const times = { ask: 9 * MIN, rosa: 2 * MIN, sony: 1 * MIN };
  const bodies = [ask, "Prontas. Eu postaria a primeira.", "Quer que eu faça um reels com elas?"];
  const [covers] = await db
    .select({ meta: schema.messages.meta })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.orgId, ORG_ID),
        eq(schema.messages.channelId, cafe),
        eq(schema.messages.body, bodies[1] ?? ""),
      ),
    );
  if (had && (covers?.meta as { coverV?: number } | undefined)?.coverV !== COVER_V) {
    // Covers drawn before their words moved into view: the exchange is written again.
    await db
      .delete(schema.messages)
      .where(
        and(
          eq(schema.messages.orgId, ORG_ID),
          eq(schema.messages.channelId, cafe),
          inArray(schema.messages.body, bodies),
        ),
      );
    await db
      .delete(schema.conversationSessions)
      .where(and(eq(schema.conversationSessions.channelId, cafe), eq(schema.conversationSessions.startedBy, anaId)));
  }
  const again = had && (covers?.meta as { coverV?: number } | undefined)?.coverV === COVER_V;
  if (again) {
    // Seeded already: dated again before now, as the mock has them.
    for (const [body, ms] of [
      [ask, times.ask],
      ["Prontas. Eu postaria a primeira.", times.rosa],
      ["Quer que eu faça um reels com elas?", times.sony],
    ] as const)
      await db.execute(sql`update ${schema.messages} set created_at = ${ago(ms).toISOString()}::timestamptz
        where org_id = ${ORG_ID}::uuid and channel_id = ${cafe}::uuid and body = ${body}`);
    await db.execute(sql`update ${schema.conversationSessions} set started_at = ${ago(times.ask + MIN).toISOString()}::timestamptz
      where org_id = ${ORG_ID}::uuid and channel_id = ${cafe}::uuid and started_by = ${anaId}
        and started_at = (select max(started_at) from ${schema.conversationSessions} where channel_id = ${cafe}::uuid)`);
  } else {
    await db.insert(schema.conversationSessions).values({
      id: crypto.randomUUID(),
      orgId: ORG_ID,
      channelId: cafe,
      startedBy: anaId,
      startedAt: ago(times.ask + MIN),
    });
    await say({
      channelId: cafe,
      author: { type: "person", userId: anaId },
      body: ask,
      createdAt: ago(times.ask),
    });
    const covers = [
      {
        name: "notas-de-cacau-e-canela.png",
        colors: ["2b150b", "8a4f2a", "c98a55"],
        title: ["Notas de cacau", "& canela"],
      },
      { name: "cacau-e-canela.png", colors: ["6f4a30", "c9976a", "f0d2b0"], title: ["Cacau & canela"] },
      { name: "o-inverno-tem-cheiro.png", colors: ["1d130e", "4a3326", "7a5a45"], title: ["O inverno tem", "cheiro"] },
    ];
    const files = [];
    for (const c of covers) {
      const id = await agentPicture(rosa, cafe, null, c.name, cover(c.name, c.colors, c.title));
      files.push({ id, version: 1, title: c.name.replace(/\.png$/, ""), width: 1080, height: 1350 });
    }
    await say({
      channelId: cafe,
      author: { type: "agent", agentId: rosa, runId: null, hop: 0, stretchId: null },
      body: "Prontas. Eu postaria a primeira.",
      // No proof line: a message's proof is what its run's steps delivered (`runProof`, docs/adr/doug-0040), and these
      // covers were drawn by the seed, not by a run's tools.
      meta: { artifacts: files, coverV: COVER_V },
      createdAt: ago(times.rosa),
    });
    await say({
      channelId: cafe,
      author: { type: "agent", agentId: sony, runId: null, hop: 0, stretchId: null },
      body: "Quer que eu faça um reels com elas?",
      createdAt: ago(times.sony),
    });
  }
  await db
    .insert(schema.channelReads)
    .values({ orgId: ORG_ID, channelId: cafe, userId: anaId, lastReadAt: ago(times.ask - 1000) })
    .onConflictDoUpdate({
      target: [schema.channelReads.channelId, schema.channelReads.userId],
      set: { lastReadAt: ago(times.ask - 1000) },
    });
  // The group's people listed as the mock's: Rosa, Sony, the Doug.
  for (const [i, id] of [rosa, sony, doug].entries())
    await db
      .update(schema.channelMembers)
      .set({ createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)) })
      .where(and(eq(schema.channelMembers.channelId, cafe), eq(schema.channelMembers.agentId, id)));
  created.cafeGroup = { reseeded: !again };
}

/**
 * The other two clients' last lines as the mock's sidebar: Sony cutting Vento Sul's video (a run at work, his status
 * says so), Ana's "Manda a versão azul." in Ipê's group. Both read.
 */
async function seedClientLines() {
  const lines = [
    {
      key: "ask",
      channel: ventoSul,
      body: "@sony corta o Vista Mar em 30 s pro feed?",
      author: { type: "person" as const, userId: anaId },
      min: 30,
    },
    {
      key: "sony",
      channel: ventoSul,
      body: "Cortando o vídeo do Vista Mar.",
      author: { type: "agent" as const, agentId: sony, runId: null, hop: 0, stretchId: null },
      min: 25,
    },
    {
      key: "ipe",
      channel: ipe,
      body: "Manda a versão azul.",
      author: { type: "person" as const, userId: anaId },
      min: 50,
    },
  ];
  const ids: Record<string, string> = {};
  for (const l of lines) {
    const [had] = await db
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.orgId, ORG_ID),
          eq(schema.messages.channelId, l.channel),
          eq(schema.messages.body, l.body),
        ),
      );
    if (had) {
      await db
        .update(schema.messages)
        .set({ createdAt: ago(l.min * MIN) })
        .where(eq(schema.messages.id, had.id));
      ids[l.key] = had.id;
    } else
      ids[l.key] = (
        await say({ channelId: l.channel, author: l.author, body: l.body, createdAt: ago(l.min * MIN) })
      ).id;
    await db
      .insert(schema.channelReads)
      .values({ orgId: ORG_ID, channelId: l.channel, userId: anaId, lastReadAt: new Date() })
      .onConflictDoUpdate({
        target: [schema.channelReads.channelId, schema.channelReads.userId],
        set: { lastReadAt: new Date() },
      });
  }
  const trigger = ids.ask;
  if (!trigger) return;
  // Sony at work in Vento Sul's group, as the dispatcher would have him (heartbeat ahead: no worker serves the demo).
  const [atWork] = await db
    .select({ id: schema.agentRuns.id })
    .from(schema.agentRuns)
    .where(
      and(
        eq(schema.agentRuns.orgId, ORG_ID),
        eq(schema.agentRuns.agentId, sony),
        eq(schema.agentRuns.channelId, ventoSul),
        eq(schema.agentRuns.status, "running"),
      ),
    );
  const run =
    atWork ??
    (
      await db
        .insert(schema.agentRuns)
        .values({
          orgId: ORG_ID,
          agentId: sony,
          channelId: ventoSul,
          threadRootId: trigger,
          triggerMessageId: trigger,
          trigger: "mention",
          hop: 0,
          status: "running",
          startedAt: ago(25 * MIN),
          heartbeatAt: new Date(Date.now() + KEEP_MS),
          workingSince: ago(20 * MIN),
        })
        .returning({ id: schema.agentRuns.id })
    )[0];
  if (run)
    await db
      .update(schema.agents)
      .set({
        statusSource: "self",
        statusText: "cortando o vídeo",
        statusEmoji: null,
        statusBusy: false,
        statusRunId: run.id,
        statusUntil: null,
        statusKind: null,
        statusSubject: null,
        statusAt: ago(20 * MIN),
      })
      .where(and(eq(schema.agents.orgId, ORG_ID), eq(schema.agents.id, sony)));
}

/**
 * Rosa in Ana's Time list, above Kiara as the mock has them: her DM with a line from today (Ana read it). The Doug's DM
 * is read too, so his row shows his work and not "Novo".
 */
async function seedRosaDm() {
  const dm = await openPersonAgentDm(db, ORG_ID, anaId, rosa);
  const body = "Subi as 3 capas no grupo do Café Aurora.";
  const [had] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(
      and(eq(schema.messages.orgId, ORG_ID), eq(schema.messages.channelId, dm.id), eq(schema.messages.body, body)),
    );
  if (had)
    await db
      .update(schema.messages)
      .set({ createdAt: ago(2 * MIN) })
      .where(eq(schema.messages.id, had.id));
  else
    await say({
      channelId: dm.id,
      author: { type: "agent", agentId: rosa, runId: null, hop: 0, stretchId: null },
      body,
      createdAt: ago(2 * MIN),
    });
  const douglas = await openPersonAgentDm(db, ORG_ID, anaId, doug);
  for (const channelId of [dm.id, douglas.id])
    await db
      .insert(schema.channelReads)
      .values({ orgId: ORG_ID, channelId, userId: anaId, lastReadAt: new Date() })
      .onConflictDoUpdate({
        target: [schema.channelReads.channelId, schema.channelReads.userId],
        set: { lastReadAt: new Date() },
      });
}

/** Ferramentas' lines as the mock's: 6 automatic routines (none due while the demo runs), 2 events today. */
const ROUTINES = [
  { agent: "doug", name: "Relatório da semana", phrase: "toda sexta às 17h", cron: "0 17 * * 5" },
  { agent: "doug", name: "Resumo dos clientes", phrase: "toda segunda às 9h", cron: "0 9 * * 1" },
  { agent: "rosa", name: "Posts da semana", phrase: "toda segunda às 10h", cron: "0 10 * * 1" },
  { agent: "kiara", name: "Cobranças do mês", phrase: "todo dia 1 às 9h", cron: "0 9 1 * *" },
  { agent: "sony", name: "Cortes da semana", phrase: "toda quarta às 14h", cron: "0 14 * * 3" },
  { agent: "junin", name: "Cópia do site", phrase: "todo dia às 3h", cron: "0 3 * * *" },
];

async function seedRoutinesAndAgenda() {
  const have = new Set(
    (
      await db
        .select({ name: schema.routines.name })
        .from(schema.routines)
        .where(and(eq(schema.routines.orgId, ORG_ID), sql`deleted_at is null`))
    ).map((r) => r.name),
  );
  for (const r of ROUTINES) {
    if (have.has(r.name)) continue;
    await db.insert(schema.routines).values({
      orgId: ORG_ID,
      agentId: agentId(r.agent),
      name: r.name,
      prompt: r.name,
      target: { type: "dm" },
      triggerType: "schedule",
      phrase: r.phrase,
      cron: r.cron,
      timezone: "America/Sao_Paulo",
      active: true,
      // Demo only: due a month ahead, so no worker fires one while the demo runs.
      nextRunAt: new Date(Date.now() + KEEP_MS),
      createdByUserId: anaId,
    });
  }
  // Today's two events, in São Paulo's day (the demo's), in the clients' groups Ana is in.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const events = [
    { title: "Reunião com o Café Aurora", start: "15:00", end: "15:30", channel: cafe },
    { title: "Gravação do Vista Mar", start: "17:00", end: "18:00", channel: ventoSul },
  ];
  for (const e of events) {
    const startAt = new Date(`${day}T${e.start}:00-03:00`);
    const [had] = await db
      .select({ id: schema.calendarEvents.id })
      .from(schema.calendarEvents)
      .where(and(eq(schema.calendarEvents.orgId, ORG_ID), eq(schema.calendarEvents.title, e.title)));
    const values = { startAt, endAt: new Date(`${day}T${e.end}:00-03:00`) };
    if (had) await db.update(schema.calendarEvents).set(values).where(eq(schema.calendarEvents.id, had.id));
    else
      await db.insert(schema.calendarEvents).values({
        orgId: ORG_ID,
        title: e.title,
        ...values,
        timezone: "America/Sao_Paulo",
        channelId: e.channel,
        createdByType: "person",
        createdById: anaId,
      });
  }
  created.agenda = { routines: ROUTINES.length, eventsToday: events.length, day };
}

/** The agents' names in display case, as the mock writes them ("Rosa", not "ROSA"). */
async function displayNames() {
  for (const a of agentRows) {
    const [row] = await db.select({ name: schema.agents.name }).from(schema.agents).where(eq(schema.agents.id, a.id));
    if (!row || row.name !== row.name.toUpperCase() || row.name.length < 2) continue;
    const name = row.name.charAt(0) + row.name.slice(1).toLowerCase();
    await db.update(schema.agents).set({ name }).where(eq(schema.agents.id, a.id));
  }
}

/** Demo only: Doug's report run in Ana's DM (`seedDougDm`) as its tools see it, or null before it is seeded. */
async function dougReportCtx(): Promise<ToolContext | null> {
  const dm = await openPersonAgentDm(db, ORG_ID, anaId, doug);
  const [run] = await db
    .select()
    .from(schema.agentRuns)
    .innerJoin(schema.messages, eq(schema.messages.id, schema.agentRuns.triggerMessageId))
    .where(
      and(
        eq(schema.agentRuns.orgId, ORG_ID),
        eq(schema.agentRuns.channelId, dm.id),
        eq(schema.messages.body, "Pode. E monta o relatório da semana pros 3 clientes?"),
      ),
    );
  if (!run) return null;
  const r = run.agent_runs;
  return {
    db,
    orgId: ORG_ID,
    agentId: r.agentId,
    runId: r.id,
    channelId: r.channelId,
    threadRootId: r.threadRootId ?? r.triggerMessageId ?? "",
    triggerMessageId: r.triggerMessageId ?? "",
  };
}

/**
 * Demo only: the Doug's "Vi o que os clientes aprovaram" step came to what this server's portal holds. Its result is
 * the real `portal_board` tool's answer (its text and its counts, `data.outcome`, which the pane words in the reader's
 * language), read once the clients' posts are in.
 */
async function dougReadsTheBoard() {
  const ctx = await dougReportCtx();
  if (!ctx) return;
  const tools = await createPortalToolSource({ portal, artifacts: artifacts as never }).tools(ctx);
  const board = tools.find((t) => t.name === PORTAL_BOARD_TOOL);
  if (!board) return;
  const out = await board.execute({}, ctx);
  const result = { content: out.content, isError: out.isError === true, data: out.data ?? {} };
  await db.execute(sql`update ${schema.agentRunSteps} set data = data || ${JSON.stringify(result)}::jsonb
    where run_id = ${ctx.runId}::uuid and kind = 'tool_result' and data->>'name' = ${PORTAL_BOARD_TOOL}`);
  created.dougBoard = out.data?.outcome ?? null;
}

/**
 * Decisões' "Ideias do time": the Doug, doing the week's report by hand again, proposes doing it on his own every
 * Friday. Proposed as any run proposes one, through its `propose_instruction_change` tool with a routine draft (the
 * schedule read and checked as `create_routine` does), so the card offers Criar rotina from what the tool made.
 */
async function seedIdea() {
  const rationale = "Relatório toda sexta: já fiz 3 vezes à mão, posso fazer sozinho e te mostrar antes de mandar.";
  const ctx = await dougReportCtx();
  if (!ctx) return;
  const [had] = await db
    .select({ id: schema.contextProposals.id, status: schema.contextProposals.status })
    .from(schema.contextProposals)
    .where(and(eq(schema.contextProposals.orgId, ORG_ID), eq(schema.contextProposals.rationale, rationale)));
  if (had && had.status !== "pending") return;
  // An earlier seed wrote the routine into the row by hand: that card goes, and the tool makes it again.
  if (had) await db.delete(schema.contextProposals).where(eq(schema.contextProposals.id, had.id));
  const source = createContextToolSource({ db, pubsub } as unknown as ContextDeps);
  const propose = (await source.tools(ctx)).find((t) => t.name === "propose_instruction_change");
  if (!propose) throw new Error("no propose_instruction_change tool");
  const out = await propose.execute(
    {
      target: "my_instructions",
      change: "Toda sexta às 17h, monte o relatório da semana dos clientes e mostre para a Ana antes de mandar.",
      reason: rationale,
      routine: {
        name: "Relatório toda sexta",
        prompt: "Monte o relatório da semana dos clientes (posts, alcance e aprovações) e me mostre antes de mandar.",
        schedule: "0 17 * * 5",
      },
    },
    ctx,
  );
  if (out.isError) throw new Error(`the idea: ${String(out.content)}`);
  created.idea = String(out.content);
}

/**
 * Demo only: Doug's DM holds the mock's one request. The other requests the seed asked for (in Ipê's group) were
 * relayed to his DM as they were asked; they wait in Decisões and in their group, not here.
 */
async function dougDmAsTheMock() {
  const dm = await openPersonAgentDm(db, ORG_ID, anaId, doug);
  const others = Object.entries((created.approvals ?? {}) as Record<string, string>)
    .filter(([title]) => title !== "Post “Cacau e canela”")
    .map(([, id]) => id);
  for (const id of others)
    await db.execute(
      sql`delete from messages where org_id = ${ORG_ID} and channel_id = ${dm.id} and body <> 'Approvals waiting: 1' and meta::text like ${`%${id}%`}`,
    );
  // The first message lists the post's request alone, as the mock.
  if (cacauApproval)
    await db.execute(
      sql`update messages set meta = jsonb_set(meta, '{actionCard,params,approvalIds}', ${JSON.stringify([cacauApproval.id])}::jsonb)
        where org_id = ${ORG_ID} and channel_id = ${dm.id} and body = 'Approvals waiting: 1'`,
    );
}

// ── Rosa's apps (the agent's page, s=agente) ───────────────────────────────────────────────────────────────────────

/**
 * Demo only: the apps the studio connected, as the mock's "Pode usar" lists them (Instagram on the clients' accounts,
 * the Drive's client folder, Canva), with Rosa allowed the first two. No secret: the demo calls none of them.
 */
async function seedApps() {
  // An earlier demo wrote them as catalog connectors, which they are not: gone, so the servers below take their names.
  await db
    .delete(schema.connectorConnections)
    .where(
      and(
        eq(schema.connectorConnections.orgId, ORG_ID),
        inArray(schema.connectorConnections.connector, ["instagram", "drive", "canva"]),
      ),
    );
  const apps = [
    { preset: "instagram", tool: "create_post", account: "Café Aurora, Vento Sul", rosa: true },
    { preset: "drive", tool: "upload_file", account: "Pasta Clientes", rosa: true },
    { preset: "canva", tool: "create_design", account: null, rosa: false },
  ];
  for (const app of apps) {
    const preset = MCP_PRESETS.find((p) => p.id === app.preset);
    if (!preset) continue;
    const [had] = await db
      .select({ id: schema.connectorConnections.id })
      .from(schema.connectorConnections)
      .where(
        and(
          eq(schema.connectorConnections.orgId, ORG_ID),
          eq(schema.connectorConnections.serverUrl, preset.serverUrl),
          sql`${schema.connectorConnections.revokedAt} is null`,
        ),
      );
    let id = had?.id;
    if (!id) {
      // As a server the person connected is kept (`custom:<id>`, its preset known by its address), with no secret.
      id = crypto.randomUUID();
      await db.insert(schema.connectorConnections).values({
        id,
        orgId: ORG_ID,
        connector: `custom:${id}`,
        label: preset.label,
        serverUrl: preset.serverUrl,
        authType: "none",
        accountLabel: app.account,
        toolPrefix: app.preset,
        reviewedAt: new Date(),
        createdByUserId: anaId,
      });
      await db.insert(schema.customTools).values({
        orgId: ORG_ID,
        connectionId: id,
        name: app.tool,
        label: app.tool.replaceAll("_", " "),
        access: "write",
        suggestedAccess: "write",
      });
    }
    if (app.rosa)
      await db
        .insert(schema.agentScopes)
        .values({ orgId: ORG_ID, agentId: rosa, connectionId: id, scope: "connector:*", grantedByUserId: anaId })
        .onConflictDoNothing();
  }
}

/**
 * Demo only: an earlier seed wrote Sony's role as the mock's group shows it; it is back to the role the workspace gave
 * him, only where that earlier seed's words are still there (a role someone changed by hand stays theirs).
 */
async function sonyRoleBack() {
  await db
    .update(schema.agents)
    .set({ role: "Edição de vídeo" })
    .where(and(eq(schema.agents.orgId, ORG_ID), eq(schema.agents.id, sony), eq(schema.agents.role, "Vídeo e edição")));
}

/**
 * Demo only: Rosa's and Sony's lines in Café Aurora come from runs, as an agent's message always does (her covers
 * answer Ana's ask; his offer follows). Each run ends when its message lands, so their presence reads from that work
 * (online, not away) the way the server reads it for any agent.
 */
async function groupRuns() {
  const [ask] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.orgId, ORG_ID),
        eq(schema.messages.channelId, cafe),
        eq(schema.messages.body, "@rosa 3 capas pro post de cacau e canela, estilo de outubro"),
      ),
    );
  if (!ask) return;
  for (const [agentId, body] of [
    [rosa, "Prontas. Eu postaria a primeira."],
    [sony, "Quer que eu faça um reels com elas?"],
  ] as const) {
    const [said] = await db
      .select({ id: schema.messages.id, at: schema.messages.createdAt, runId: schema.messages.agentRunId })
      .from(schema.messages)
      .where(
        and(eq(schema.messages.orgId, ORG_ID), eq(schema.messages.channelId, cafe), eq(schema.messages.body, body)),
      );
    if (!said) continue;
    const startedAt = new Date(said.at.getTime() - 90_000);
    if (said.runId) {
      await db
        .update(schema.agentRuns)
        .set({ startedAt, finishedAt: said.at, updatedAt: said.at })
        .where(eq(schema.agentRuns.id, said.runId));
      continue;
    }
    const [run] = await db
      .insert(schema.agentRuns)
      .values({
        orgId: ORG_ID,
        agentId,
        channelId: cafe,
        threadRootId: ask.id,
        triggerMessageId: ask.id,
        trigger: "mention",
        hop: 0,
        status: "done",
        startedAt,
        finishedAt: said.at,
        replyMessageId: said.id,
      })
      .returning({ id: schema.agentRuns.id });
    if (run)
      await db
        .update(schema.messages)
        .set({ agentRunId: run.id })
        .where(and(eq(schema.messages.channelId, cafe), eq(schema.messages.id, said.id)));
  }
}

// ── Run (at the end of the file: the steps above use what the whole module declares) ────────────────────────────────

try {
  await seedDecisions();
  await seedDougDm();
  await refreshDougRun();
  await seedReport();
  await freshDougSession();
  await seedGmailRequest();
  await seedClientChanges();
  await seedSchedule();
  await shelveOlderCards();
  await dougReadsTheBoard();
  await seedReview();
  const people = await seedTeam();
  await clientsOnly();
  await seedCafeGroup(people);
  await groupRuns();
  await seedClientLines();
  await seedRosaDm();
  await seedRoutinesAndAgenda();
  await seedIdea();
  await seedApps();
  await sonyRoleBack();
  await dougDmAsTheMock();
  await displayNames();
  await unrouted();
  console.log(JSON.stringify(created, null, 2));
} finally {
  rmSync(work, { recursive: true, force: true });
  await handle.close();
}
process.exit(0);
