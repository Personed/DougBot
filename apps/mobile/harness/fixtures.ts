/**
 * The screen harness's sample workspace (harness/README.md): the redesign mockups' own fictional studio, Estúdio Farol
 * (Ana Ribeiro, the agents Doug, Rosa, Sony, Kiara and Junin, the clients Café Aurora, Vento Sul Imóveis and Ipê
 * Investimentos), so a screenshot of a real screen compares with its mockup on the same content. Times are relative to
 * now. Each answer names only what matters: the server completes the rest from the client's own types.
 */
import type { Me } from "@talos/client";
import { ago, ahead, at, type Fixture, fixed, get, ID, id, ME_ID, ORG } from "./kit";

export { ME_ID, ORG };

export const SESSION = {
  session: { id: "s1", userId: ME_ID, token: "harness", expiresAt: ahead(60 * 24) },
  user: { id: ME_ID, name: "Ana Ribeiro", email: "ana@farol.example", image: null, emailVerified: true },
};

const ALL_PERMISSIONS = [
  "administrator",
  "post",
  "create_channels",
  "mention_everyone",
  "manage_channels",
  "talk_to_agents",
  "view_all_agents",
  "assign_work",
  "manage_routines",
  "approve_actions",
  "create_agents",
  "manage_agents",
  "pair_computers",
  "own_browsers",
  "own_computers",
  "control_browsers",
  "control_computers",
  "manage_connectors",
  "manage_credentials",
  "edit_wiki",
  "upload_files",
  "review_memory",
  "invite_people",
  "view_usage",
  "view_audit",
  "configure",
  "manage_members",
  "manage_roles",
  "manage_billing",
  "read",
  "manage_owners",
];

export const ME: Me = {
  user: {
    id: ME_ID,
    name: "Ana Ribeiro",
    email: "ana@farol.example",
    image: null,
    hasPassword: true,
    emailVerified: true,
    locale: "pt-BR",
    localeAuto: false,
    workArea: "marketing",
  },
  organizations: [
    {
      id: ORG,
      name: "Estúdio Farol",
      role: "owner",
      permissions: ALL_PERMISSIONS,
      rank: 0,
      logo: null,
      createdAt: "2026-09-01T12:00:00.000Z",
      standing: { state: "active", reason: null },
      start: { page: "home", channelId: null },
      showActivity: false,
      agentStyle: "simple",
      // Ana opens a conversation at its end (Você › Conversas): the mockups' group shows what's new with no "Novas" line.
      chatPrefs: { openAt: "latest" },
      mode: "team",
      hiddenTools: [],
      portal: true,
    },
    // Two more of Ana's workspaces on this server, for the workspace switcher (the mockups' `wssheet`).
    ...[
      { id: id(2), name: "Agência Norte", role: "admin" as const },
      { id: id(3), name: "Ana Ribeiro", role: "owner" as const },
    ].map((o, i) => ({
      ...o,
      permissions: ALL_PERMISSIONS,
      rank: i + 1,
      logo: null,
      createdAt: "2026-09-01T12:00:00.000Z",
      standing: { state: "active" as const, reason: null },
      start: { page: "home" as const, channelId: null },
      showActivity: false,
      agentStyle: "simple" as const,
      chatPrefs: {},
      mode: "team" as const,
      hiddenTools: [],
      portal: true,
    })),
  ],
  clientCode: null,
};

// ── People and agents ────────────────────────────────────────────────────────

const agent = (key: string, name: string, role: string, instructions: string, extra: Record<string, unknown> = {}) => ({
  id: `a-${key}`,
  name,
  handle: key,
  role,
  instructions,
  model: "auto",
  ownerUserId: ME_ID,
  hasCredential: true,
  createdAt: "2026-09-02T12:00:00.000Z",
  canTalk: true,
  canManage: true,
  canEdit: true,
  listed: true,
  ...extra,
});

export const AGENTS = [
  agent("doug", "Doug", "Braço direito", "Coordena o time e resolve o que você pedir.", { builtin: "right_hand" }),
  agent("rosa", "Rosa", "Design", "Faz as capas e posts do estúdio.", { reportsToAgentId: "a-doug" }),
  agent("sony", "Sony", "Vídeo", "Edita os vídeos e reels.", { reportsToAgentId: "a-doug" }),
  agent("kiara", "Kiara", "Financeiro", "Cuida das cobranças e do financeiro.", { reportsToAgentId: "a-doug" }),
  agent("junin", "Junin", "Código", "Cuida do site e das automações.", { reportsToAgentId: "a-doug" }),
];

const person = (userId: string, name: string, handle: string, role: "owner" | "member" = "member") => ({
  userId,
  name,
  email: `${handle}@farol.example`,
  image: null,
  role,
  joinedAt: "2026-09-01T12:00:00.000Z",
  handle,
  timezone: "America/Sao_Paulo",
  lastSeenAt: ago(3),
  online: true,
  presence: "online",
  status: null,
});

export const PEOPLE = [
  person(ME_ID, "Ana Ribeiro", "ana", "owner"),
  person("u-leo", "Leo Martins", "leo"),
  person("u-bia", "Bia Costa", "bia"),
];

// ── Conversations ────────────────────────────────────────────────────────────

export const DM_DOUG = id(101);
export const AURORA = id(201);
export const VENTO = id(202);
export const IPE = id(203);

const last = (authorType: "person" | "agent", authorId: string, authorName: string, preview: string, when: string) => ({
  id: `last-${authorId}-${when}`,
  authorType,
  authorId,
  authorName,
  preview,
  createdAt: when,
});

const channel = (cid: string, name: string, displayName: string, extra: Record<string, unknown>) => ({
  id: cid,
  name,
  displayName,
  topic: "",
  visibility: "private",
  isMember: true,
  createdAt: "2026-09-03T12:00:00.000Z",
  createdByUserId: ME_ID,
  can: { post: true, callAgents: true, manage: true },
  ...extra,
});

export const CHANNELS = [
  channel(AURORA, "cafe-aurora", "Café Aurora", {
    unreadCount: 2,
    lastReadAt: at(9, 13),
    lastMessage: last("agent", "a-rosa", "Rosa", "Prontas. Qual delas vai?", at(9, 19)),
  }),
  channel(VENTO, "vento-sul", "Vento Sul Imóveis", {
    unreadCount: 0,
    lastReadAt: at(8, 51),
    lastMessage: last("agent", "a-sony", "Sony", "Cortando o vídeo", at(8, 50)),
  }),
  channel(IPE, "ipe-investimentos", "Ipê Investimentos", {
    unreadCount: 4,
    lastReadAt: at(21, 4, 1),
    lastMessage: last("agent", "a-rosa", "Rosa", "Mandei a capa nova do carrossel.", at(7, 40)),
  }),
];

export const DMS = [
  {
    channelId: DM_DOUG,
    with: { type: "agent", id: "a-doug", name: "Doug", handle: "doug" },
    lastMessage: {
      id: "m-dm-3",
      body: "Deixa comigo. Te mostro antes de mandar.",
      createdAt: at(9, 24),
      authorType: "agent",
    },
    unread: 0,
    lastReadAt: at(9, 24),
    everRead: true,
  },
];

const MEMBERS: Record<string, { type: "person" | "agent"; id: string }[]> = {
  [DM_DOUG]: [
    { type: "person", id: ME_ID },
    { type: "agent", id: "a-doug" },
  ],
  [AURORA]: [
    { type: "person", id: ME_ID },
    { type: "agent", id: "a-rosa" },
    { type: "agent", id: "a-sony" },
    { type: "agent", id: "a-doug" },
  ],
  [VENTO]: [
    { type: "person", id: ME_ID },
    { type: "agent", id: "a-sony" },
    { type: "agent", id: "a-doug" },
  ],
  [IPE]: [
    { type: "person", id: ME_ID },
    { type: "person", id: "u-leo" },
    { type: "person", id: "u-bia" },
    { type: "agent", id: "a-rosa" },
    { type: "agent", id: "a-sony" },
    { type: "agent", id: "a-kiara" },
    { type: "agent", id: "a-junin" },
    { type: "agent", id: "a-doug" },
  ],
};

// ── Files, approvals and reviews ─────────────────────────────────────────────

const PORTRAIT = { width: 1080, height: 1350 };
const POST_CACAU = id(301);
const POST_CANELA = id(302);
const POST_INVERNO = id(303);
const REEL_HTML = id(304);
const CAPA_IPE = id(305);
const VISTA_MAR = id(306);

const file = (
  artifactId: string,
  title: string,
  contentType: string,
  size: number,
  extra: { image?: string; channelId?: string; width?: number; height?: number } = {},
) => ({
  id: artifactId,
  kind: "file",
  title,
  version: 1,
  shownVersion: 1,
  channelId: extra.channelId ?? AURORA,
  threadId: null,
  createdBy: { type: "agent", id: "a-rosa" },
  updatedBy: { type: "agent", id: "a-rosa" },
  createdAt: at(9, 19),
  updatedAt: at(9, 19),
  canEdit: true,
  untrusted: false,
  inDrive: true,
  audience: { kind: "channel", name: "Café Aurora", private: true },
  content: {
    kind: "file",
    name: title,
    contentType,
    size,
    sha256: artifactId.replace(/-/g, ""),
    ...(extra.width ? { width: extra.width, height: extra.height } : {}),
  },
  image: extra.image,
});

export const ARTIFACTS: Record<string, Record<string, unknown>> = {
  // Made in Mídia: the picture viewer's Variar and its details sheet (the request, format and cost).
  [POST_CACAU]: {
    ...file(POST_CACAU, "Notas de cacau & canela.jpg", "image/jpeg", 412_000, { image: "cacau", ...PORTRAIT }),
    generation: {
      id: id(901),
      kind: "image",
      model: "nano-banana-pro",
      prompt:
        "Xícara de chocolate quente com canela em pau sobre mesa de madeira, luz de fim de tarde, vapor subindo, foco raso",
      quality: "2K",
      aspect: "4:5",
      seconds: null,
      credits: 24,
      agentId: "a-rosa",
      createdAt: at(9, 18),
    },
  },
  [POST_CANELA]: file(POST_CANELA, "Cacau & canela.jpg", "image/jpeg", 398_000, { image: "canela", ...PORTRAIT }),
  [POST_INVERNO]: file(POST_INVERNO, "O inverno tem cheiro.jpg", "image/jpeg", 405_000, {
    image: "inverno",
    ...PORTRAIT,
  }),
  [REEL_HTML]: file(REEL_HTML, "reel-c-v2-emb.html", "text/html", 1_800_000, { channelId: IPE }),
  [CAPA_IPE]: file(CAPA_IPE, "Capa do carrossel.jpg", "image/jpeg", 380_000, {
    image: "carrossel",
    channelId: IPE,
    ...PORTRAIT,
  }),
  [VISTA_MAR]: file(VISTA_MAR, "Vista Mar v3.mp4", "video/mp4", 48_000_000, { image: "mar", channelId: VENTO }),
};

const APPROVAL_POST = id(401);
export const APPROVALS = [
  {
    id: APPROVAL_POST,
    runId: "r-rosa-1",
    agentId: "a-doug",
    channelId: DM_DOUG,
    threadId: null,
    messageId: "m-dm-1",
    tool: "instagram_post",
    scope: "instagram:publish",
    title: "Post “Cacau e canela”",
    detail: "Instagram · amanhã 10h",
    params: { artifactId: POST_CACAU },
    status: "pending",
    expiresAt: ahead(60 * 20),
    createdAt: at(7, 50),
    decidedByUserId: null,
    decidedAt: null,
    reason: null,
    canDecide: true,
  },
  // Junin's ads test in Ipê's channel (the `dec` mockup's "R$ 40 em anúncio"): money, so it is seen before approved.
  // Meta Ads' own budget tool, as the connector names it: a made-up one ("ads_spend") read "Quer ads spend".
  {
    id: id(402),
    runId: "r-junin-ads",
    agentId: "a-junin",
    channelId: IPE,
    threadId: null,
    messageId: "m-ipe-ads",
    tool: "meta_ads_set_budget",
    connector: "meta-ads",
    scope: "ads:spend",
    title: "R$ 40 em anúncio",
    detail: "Ipê · teste de 3 dias",
    params: {},
    status: "pending",
    expiresAt: ahead(60 * 30),
    createdAt: ago(70),
    decidedByUserId: null,
    decidedAt: null,
    reason: null,
    canDecide: true,
  },
];

const REVIEW_CAPA = id(501);
const REVIEW_VISTA = id(502);
export const REVIEWS = [
  {
    id: REVIEW_VISTA,
    medium: "video",
    title: "Vista Mar",
    client: "Vento Sul",
    status: "in_review",
    version: 3,
    artifactId: VISTA_MAR,
    cover: VISTA_MAR,
    agent: { id: "a-sony", name: "Sony", handle: "sony" },
    channelId: VENTO,
    threadId: null,
    openNotes: 1,
    updatedAt: ago(40),
    createdAt: ago(60 * 26),
  },
  {
    id: REVIEW_CAPA,
    medium: "design",
    title: "Capa do carrossel · Conta de cem dólares",
    client: "Ipê Investimentos",
    status: "in_review",
    version: 2,
    artifactId: CAPA_IPE,
    cover: CAPA_IPE,
    agent: { id: "a-rosa", name: "Rosa", handle: "rosa" },
    channelId: IPE,
    threadId: null,
    openNotes: 0,
    updatedAt: ago(30),
    createdAt: ago(60 * 5),
  },
];

// ── Messages ─────────────────────────────────────────────────────────────────

type Author = { type: "person" | "agent"; id: string };
const msg = (
  messageId: string,
  channelId: string,
  author: Author,
  body: string,
  createdAt: string,
  meta: Record<string, unknown> = {},
) => ({
  id: messageId,
  channelId,
  threadId: null,
  author,
  body,
  mentionedAgentIds: [] as string[],
  agentRunId: author.type === "agent" ? `r-${messageId}` : null,
  meta,
  createdAt,
});
const DOUG: Author = { type: "agent", id: "a-doug" };
const ROSA: Author = { type: "agent", id: "a-rosa" };
const SONY: Author = { type: "agent", id: "a-sony" };
const ANA: Author = { type: "person", id: ME_ID };
const LEO: Author = { type: "person", id: "u-leo" };

export const MESSAGES: Record<string, ReturnType<typeof msg>[]> = {
  [DM_DOUG]: [
    msg(
      "m-dm-0",
      DM_DOUG,
      DOUG,
      "Bom dia, Ana. Enquanto você dormia a Rosa fez as capas do Café Aurora. Só preciso de um ok seu:",
      at(9, 20),
    ),
    msg("m-dm-1", DM_DOUG, DOUG, "", at(9, 20), { approvalId: APPROVAL_POST, approval: { id: APPROVAL_POST } }),
    msg("m-dm-2", DM_DOUG, ANA, "Pode. E monta o relatório da semana pros 3 clientes?", at(9, 22)),
    msg("m-dm-3", DM_DOUG, DOUG, "Deixa comigo. Te mostro antes de mandar.", at(9, 24)),
  ],
  [AURORA]: [
    msg("m-au-1", AURORA, ANA, "@Rosa 3 capas pro post de cacau e canela, estilo de outubro", at(9, 12)),
    msg("m-au-2", AURORA, ROSA, "Prontas. Eu postaria a primeira.", at(9, 19), {
      artifacts: [
        { id: POST_CACAU, version: 1, title: "Notas de cacau & canela.jpg", width: 1080, height: 1350 },
        { id: POST_CANELA, version: 1, title: "Cacau & canela.jpg", width: 1080, height: 1350 },
        { id: POST_INVERNO, version: 1, title: "O inverno tem cheiro.jpg", width: 1080, height: 1350 },
      ],
      // The one Rosa would use (`suggest_file`) and what her run saved in the Drive (doug-0040's proof).
      pick: { artifactId: POST_CACAU },
      proof: [
        { kind: "file", label: "Notas de cacau & canela.jpg", ref: POST_CACAU },
        { kind: "file", label: "Cacau & canela.jpg", ref: POST_CANELA },
        { kind: "file", label: "O inverno tem cheiro.jpg", ref: POST_INVERNO },
      ],
    }),
    msg("m-au-3", AURORA, SONY, "Quer que eu faça um reels com elas?", at(9, 21)),
  ],
  [IPE]: [
    msg("m-ipe-1", IPE, LEO, "Rosa, a Mariana pediu a capa com o logo maior.", at(21, 30, 1)),
    msg(
      "m-ipe-2",
      IPE,
      ROSA,
      `Fiz a versão 2 com o logo maior e mandei para revisão: https://talos.app/org/${ORG}/review/${REVIEW_CAPA}`,
      at(7, 38),
      {
        artifacts: [
          { id: CAPA_IPE, version: 1, title: "Capa do carrossel.jpg", width: 1080, height: 1350 },
          { id: REEL_HTML, version: 1, title: "reel-c-v2-emb.html" },
        ],
      },
    ),
    msg("m-ipe-3", IPE, SONY, "Já deixo o reels pronto para quando aprovarem.", at(7, 39)),
    msg("m-ipe-4", IPE, ROSA, "Mandei a capa nova do carrossel.", at(7, 40), { work: { steps: 4 } }),
  ],
};

// ── Work in progress ─────────────────────────────────────────────────────────

export const RUNS = [
  {
    runId: "r-doug-report",
    agentId: "a-doug",
    channelId: DM_DOUG,
    channelKind: "dm",
    channelName: null,
    threadId: null,
    status: "running",
    startedAt: ago(6),
    createdAt: ago(6),
    label: "Lendo os posts da semana",
    work: {
      id: "w-report",
      title: "Relatório da semana",
      plan: { done: 2, total: 4 },
      // The `passos` mockup's plan, in Doug's words, with what each step found or uses.
      steps: [
        { text: "Li os posts da semana", state: "done", detail: "18 posts em 3 contas" },
        { text: "Vi o que os clientes aprovaram", state: "done", detail: "94% de primeira" },
        { text: "Montando a planilha", state: "doing", detail: "Planilhas Google" },
        { text: "Te mostrar antes de enviar", state: "todo", detail: null },
      ],
      since: ago(6),
    },
  },
  {
    runId: "r-sony-cut",
    agentId: "a-sony",
    channelId: VENTO,
    channelKind: "channel",
    channelName: "vento-sul",
    threadId: null,
    status: "running",
    startedAt: ago(12),
    createdAt: ago(12),
    label: "Cortando o vídeo",
    // Long work with its plan (ADR 0121): 24 of its 25 cuts done, the 96% at its row's right on Conversas.
    work: {
      id: "w-cut",
      title: "Cortando o vídeo",
      plan: { done: 24, total: 25 },
      steps: [
        { text: "Cortei as 24 cenas aprovadas", state: "done", detail: null },
        { text: "Corte da cena final", state: "doing", detail: null },
      ],
      since: ago(12),
    },
  },
];

// ── Routes ───────────────────────────────────────────────────────────────────

const channelOf = (cid: string) => CHANNELS.find((c) => c.id === cid);

/**
 * `HARNESS_CLOUD=1`: the server says it is TALOS Cloud, as talos.app does, the app's default server: its sign-in only
 * signs in, and the first question's own-server door has no server of its own to go on to.
 */
const cloud = process.env.HARNESS_CLOUD === "1";

/** The core answers: the workspace, its people, conversations and files (`server.ts` puts each area's before them). */
export const FIXTURES: Fixture[] = [
  fixed("GET", "/api/app/auth-config", {
    socialProviders: { google: true, github: false, apple: true },
    signupOpen: !cloud,
    cloud,
    firstRun: false,
    passwordReset: true,
    feedback: true,
    approvalPortal: true,
    approvalPortalEmbedded: true,
    zimMedia: true,
    // Doug Wallet through TALOS's relay, as a self-hosted server (docs/adr/doug-0135-doug-wallet.md §2).
    wallet: "relay",
    mobileErrorReports: null,
    errorReports: null,
  }),
  // The server's check (`readInstance`): `name` is what a TALOS server answers, and its own
  // address is wherever this answers, so a second harness or a proxy in front of it is still "this server".
  fixed("GET", "/api/instance", (_m: RegExpMatchArray, url: URL) => ({
    name: "talos",
    version: "harness",
    api: 99,
    minApi: 1,
    url: url.origin,
    signIn: { email: true, google: true, github: false, apple: true },
    signup: cloud ? "invite" : "open",
    cloud,
  })),
  get("/agents", { agents: AGENTS }),
  get(`/agents/${ID}`, (m: RegExpMatchArray) => AGENTS.find((a) => a.id === m[1]) ?? {}),
  get("/members", { members: PEOPLE }),
  // Equipe and Seu time agora: the agents and people as the team's page reads them.
  get("/team", {
    agents: AGENTS.map((a) => ({
      id: a.id,
      name: a.name,
      handle: a.handle,
      role: a.role,
      appearance: null,
      ownerUserId: a.ownerUserId,
      reportsToAgentId: (a as { reportsToAgentId?: string }).reportsToAgentId ?? null,
      capabilities: [],
      busy: a.id === "a-sony",
      channelIds: [],
      canTalk: true,
      canManage: true,
    })),
    people: PEOPLE.map((p) => ({ id: p.userId, name: p.name, image: null })),
    consultations: [],
  }),
  get("/people", { people: PEOPLE }),
  get("/channels", { channels: CHANNELS }),
  get(`/channels/${ID}`, (m: RegExpMatchArray) => {
    const dm = DMS.find((d) => d.channelId === m[1]);
    if (dm)
      return {
        id: dm.channelId,
        name: "dm",
        topic: "",
        visibility: "private",
        isMember: true,
        createdAt: "2026-09-02T12:00:00.000Z",
        kind: "dm",
      };
    return channelOf(m[1] ?? "") ?? {};
  }),
  get(`/channels/${ID}/members`, (m: RegExpMatchArray) => ({ members: MEMBERS[m[1] ?? ""] ?? [] })),
  get(`/channels/${ID}/roster`, (m: RegExpMatchArray) => ({ members: MEMBERS[m[1] ?? ""] ?? [] })),
  get(`/channels/${ID}/messages`, (m: RegExpMatchArray) => ({ messages: MESSAGES[m[1] ?? ""] ?? [] })),
  get(`/channels/${ID}/active-runs`, (m: RegExpMatchArray) => ({ runs: RUNS.filter((r) => r.channelId === m[1]) })),
  get("/dms", { dms: DMS }),
  get("/active-runs", { runs: RUNS }),
  get("/approvals", { approvals: APPROVALS }),
  get(`/approvals/${ID}`, (m: RegExpMatchArray) => APPROVALS.find((a) => a.id === m[1]) ?? {}),
  get("/video-reviews", { reviews: REVIEWS }),
  get(`/video-reviews/${ID}`, (m: RegExpMatchArray) => {
    const r = REVIEWS.find((x) => x.id === m[1]);
    if (!r) return {};
    // The mockups' two notes on the timeline: one the editor solved, one from the client through the portal.
    const notes =
      r.medium === "video"
        ? [
            {
              id: "note-1",
              version: 3,
              atMs: 11_000,
              body: "Logo maior no começo",
              author: { id: ME_ID, name: "Ana Ribeiro" },
              sent: true,
              createdAt: ago(60 * 20),
            },
            {
              id: "note-2",
              version: 3,
              atMs: 31_000,
              body: "Trocar a música",
              author: { id: "c-mariana", name: "Mariana" },
              fromClient: true,
              sent: false,
              createdAt: ago(60 * 3),
            },
          ]
        : [];
    return { ...r, versions: [{ version: r.version, artifactId: r.artifactId, createdAt: r.updatedAt }], notes };
  }),
  get(`/artifacts/${ID}`, (m: RegExpMatchArray) => ARTIFACTS[m[1] ?? ""] ?? {}),
  // A file's short-lived link: this server's own `…/file` (the sample picture behind it), on the address it was asked
  // at, so a harness on other ports (or behind a proxy) draws its own pictures.
  get(`/artifacts/${ID}/download`, (m: RegExpMatchArray, url: URL) => ({
    url: `${url.origin}/api/app/organizations/${ORG}/artifacts/${m[1]}/file`,
    expiresAt: ahead(60),
  })),
  get("/unread-threads", { count: 0 }),
  // Voice messages on (the composer's mic), as on a server with speech.
  // The workspace's own settings (Editar workspace, Geral): its name, zone and what every agent knows about it.
  get("/settings", {
    name: "Estúdio Farol",
    timezone: "America/Sao_Paulo",
    context:
      "Estúdio de conteúdo para marcas de café, turismo e investimentos. Atendemos Café Aurora, Vento Sul e Ipê Investimentos com posts, vídeos e relatórios semanais.",
    voiceAvailable: true,
    voiceMessages: true,
  }),
  // Every agent thinks (no "connect an AI" banner).
  get("/ai-status", { any: true, agents: AGENTS.map((a) => ({ agentId: a.id, ok: true })) }),
];

/** Sample pictures as SVG (the mockups' warm photo stand-ins), served at `/img/<name>.svg`. */
const photo = (
  a: string,
  b: string,
  c: string,
  glow: string,
  words?: { brand: string; lines: string[]; ink: string },
) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="750" viewBox="0 0 600 750"><defs><linearGradient id="g" x1="0" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="0.6" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient><radialGradient id="r" cx="0.7" cy="0.3" r="0.45"><stop offset="0" stop-color="${glow}"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient></defs><rect width="600" height="750" fill="url(#g)"/><rect width="600" height="750" fill="url(#r)"/>${
    words
      ? // As the mockups set a post's words: 12 in from the side of a standing tile (which crops a 4:5 post's sides),
        // the brand small and spaced, the lines in a serif at 17 on a tile 105 wide.
        `<text x="96" y="${690 - (words.lines.length - 1) * 82 - 76}" font-family="Inter, sans-serif" font-size="40" letter-spacing="6" fill="${words.ink}" opacity="0.8">${words.brand}</text>${words.lines
          .map(
            (line, i) =>
              `<text x="96" y="${690 - (words.lines.length - 1 - i) * 82}" font-family="Georgia, serif" font-size="82" fill="${words.ink}">${line}</text>`,
          )
          .join("")}`
      : ""
  }</svg>`;

/** A client's logo: its initial on its own color (the mockups' portal marks). */
const logo = (fill: string, letter: string, ink = "#FFFFFF") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="22" fill="${fill}"/><text x="48" y="64" text-anchor="middle" font-family="Georgia, serif" font-size="48" font-weight="700" fill="${ink}">${letter}</text></svg>`;

export const IMAGES: Record<string, string> = {
  cacau: photo("#7a4a26", "#3a1e0b", "#1a0d05", "rgba(255,220,170,0.5)", {
    brand: "CAFÉ AURORA",
    lines: ["Notas de", "cacau &amp;", "canela"],
    ink: "#F6EBDD",
  }),
  canela: photo("#c9a27c", "#7a4f2d", "#3d2412", "rgba(255,240,220,0.5)", {
    brand: "CAFÉ AURORA",
    lines: ["Cacau &amp;", "canela"],
    ink: "#3A2412",
  }),
  inverno: photo("#3a2a1f", "#1b130d", "#120c08", "rgba(255,200,150,0.3)", {
    brand: "CAFÉ AURORA",
    lines: ["O inverno", "tem cheiro"],
    ink: "#F6EBDD",
  }),
  mar: photo("#3b3f43", "#1d1f21", "#141516", "rgba(255,230,200,0.25)"),
  carrossel: photo("#2f4a44", "#1c2e2a", "#0f1a18", "rgba(220,230,210,0.25)"),
  "logo-aurora": logo("#B4622B", "A"),
  "logo-vento": logo("#2E5E8C", "V"),
  "logo-ipe": logo("#2F6B4A", "I"),
};

/** The picture behind an artifact's file, by artifact id (served for its `…/file` address). */
export const imageOfArtifact = (artifactId: string) => {
  const a = ARTIFACTS[artifactId];
  return typeof a?.image === "string" ? IMAGES[a.image] : undefined;
};
