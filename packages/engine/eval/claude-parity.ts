/**
 * Comprehensive End-to-End Quality Parity Benchmark: Direct Claude Code vs TALOS Before vs TALOS After.
 *
 * Covers two independent tracks using the real `claude` CLI:
 *   1. `rosa` track: Natural creative direction & luxury-jewelry HTML/PDF moodboard brief (no step-by-step recipe)
 *      reproducing the ROSA pre-fix vs post-fix pipeline (demoteEmbeddedH1 + leanSystem + full --plugin-dir skills
 *      + Skill/Task/Agent/TodoWrite + opus/high vs old sonnet/medium & fable/high vs old fable/medium).
 *   2. `general` track: Non-design TypeScript reconciliation, automated `bun test` verification & executive HTML
 *      reporting from a multi-table dataset, verifying parity holds across any task on any agent.
 *
 * Usage:
 *   bun run packages/engine/eval/claude-parity.ts [--track rosa|general|all] [--only arm1,arm2] [--concurrency 2] [--timeout-ms 1200000] [--dry-run] [--render-only <dir>]
 */
import "../src";
import { randomInt } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeSkillsPlugin } from "../../../apps/server/runner/cli-skills";
import { leanSystem } from "../src/cli-session/lean";
import { demoteEmbeddedH1 } from "../src/common-instructions";
import { AGENT_CONDUCT_POLICY, FOLLOW_THROUGH } from "../src/conduct-policy";
import { chatFormatBlock } from "../src/context";

type TrackId = "rosa" | "general";
type ArmId = "direct-claude" | "talos-before-auto" | "talos-before-fable" | "talos-after-auto" | "talos-after-fable";

interface PluginSkillInput {
  slug: string;
  description: string;
  body: string;
}

interface ArmSpec {
  track: TrackId;
  id: ArmId;
  label: string;
  model: "opus" | "sonnet" | "fable";
  effort: "medium" | "high";
  disableSlashCommands?: boolean;
  toolsFlag?: string;
  systemPrompt?: string;
  pluginSkills: PluginSkillInput[];
  systemMeta: {
    systemChars: number;
    droppedSections: string[];
    keptInstructionsBody: boolean;
    nonEmptyPluginSkills: number;
  };
}

interface ArmMetrics {
  track: TrackId;
  arm: ArmId;
  label: string;
  requestedModel: string;
  resolvedModel: string | null;
  effort: string;
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  totalCostUsd: number;
  turns: number;
  toolCounts: Record<string, number>;
  usedTodoWrite: boolean;
  usedSkillTool: boolean;
  usedSubagent: boolean;
  hasHtml: boolean;
  hasPdf: boolean;
  htmlBytes: number;
  pdfBytes: number;
  pdfPages: number;
  totalImages: number;
  embeddedDataImages: number;
  nonWikimediaImages: number;
  wikimediaImages: number;
  brokenImages: number;
  videoFramesReferenced: number;
  blankOrLowVariancePdfPages: number[];
  generalTestsPassed?: number;
  generalTestsFailed?: number;
  generalTypecheckOk?: boolean;
  generalSvgCharts?: number;
  generalConsoleErrors?: number;
  systemMeta: ArmSpec["systemMeta"];
  error?: string;
}

const PRE_FIX_BUILTIN_TOOLS = ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "ToolSearch"] as const;
const POST_FIX_BUILTIN_TOOLS = [
  "Bash",
  "Read",
  "Edit",
  "Write",
  "Glob",
  "Grep",
  "ToolSearch",
  "TodoWrite",
  "Skill",
  "Task",
  "Agent",
] as const;

/**
 * Synthetic ROSA-equivalent instructions (~9.5k chars with multi-H1 structure) freshly authored to test section
 * splitting and skill preservation without containing any protected house text (`doug-0063`).
 */
const ROSA_INSTRUCTIONS_RAW = `# ROSA, Diretora de Arte & Estrategista Visual
Você assina entregas de direção criativa, moodboards, social editorial e sistemas visuais com acabamento de estúdio sênior.

# Padrões de Estúdio para Direção Criativa, Pesquisa e Entregáveis
1. Curadoria visual autêntica (jamais genérica):
   - Extraia imagens reais diretamente das marcas e referências públicas fornecidas (Playwright, HTML, meta tags, srcset) e incorpore os ativos com segurança no HTML (base64 data URI ou caminhos locais testados).
   - Nunca ilustre posicionamentos contemporâneos de moda ou luxo com fotografias históricas de arquivo do Wikimedia Commons nem caixas vazias ou links quebrados.
2. Leitura audiovisual quadro a quadro:
   - Sempre que houver filmes de campanha na demanda, baixe os vídeos com \`curl\`, extraia quadros-chave reais via \`ffmpeg\`, inspecione os PNGs gerados usando \`Read\` e faça decupagem técnica real (luz, contraste metal/pele, cadência de cortes, lente macro, temperatura cromática e staging).
3. Engenharia de HTML e PDF de nível agência:
   - Estruture \`moodboard.html\` como peça editorial limpa (contraste tipográfico serif + sans, ritmo assimétrico, tokens reais de cor/tipografia/grid/luz).
   - Gere \`moodboard.pdf\` a partir de layout dedicado de apresentação/slides em paisagem (\`@page { size: 1440px 810px; margin: 0; }\` ou A4 landscape), usando headless Chromium/Playwright com \`prefer_css_page_size=True\` e \`print_background=True\`. Jamais corte fotos ou blocos entre páginas nem deixe páginas quase em branco.
4. Autoinspeção multimodal antes de concluir:
   - Renderize o HTML e as páginas individuais do PDF para PNG no Chrome headless e leia visualmente com \`Read\` para confirmar carregamento total das imagens (\`naturalWidth > 0\`), contraste e enquadramento.
5. Critérios detalhados de alta joalheria e social editorial:
${Array.from(
  { length: 28 },
  (_, i) =>
    `   - Critério ${i + 1}: equilibre ouro 18k escovado, gemas brasileiras de corte orgânico, superfícies naturais (travertino, linho cru, sombra solar dura) e modularidade 4:5 / 9:16 / 16:9.`,
).join("\n")}`;

const ROSA_PLUGIN_SKILLS_AFTER: PluginSkillInput[] = [
  {
    slug: "direcao-de-arte",
    description:
      "Procedimento completo de direção de arte para moodboards, campanhas e peças de marca do briefing à auditoria visual.",
    body: `# Direção de Arte para Marcas de Prestígio

1. **Cobertura dedicada por casa de referência**: pesquise cada URL pública via HTTP/HTML ou Playwright headless (incluindo páginas internas editoriais e de alta joalheria) e dedique espaço/lâmina equilibrado para **todas** as casas citadas — jamais comprima três marcas em uma única imagem cada. Embuta ativos reais verificados em alta resolução.
2. **Proibição de preenchimento genérico**: em moodboards e mockups de marca, **nunca** use fotografias históricas/geológicas do Wikimedia Commons nem texturas genéricas sem joia (ex.: ambientCG) para simular capa, grade de feed ou formatos sociais. Use exclusivamente fotografias reais das casas/campanhas e quadros reais dos filmes na capa, curadoria e maquetes (identificados como referência interna); jamais renderize joias sintéticas em 3D/CGI que pareçam artificiais ou de plástico.
3. **Coerência curatorial**: nunca reutilize na aplicação final (formatos, luz ou grid) uma peça ou estética que você mesmo classificou em "O que deixar de fora".
4. **Decupagem técnica completa dos filmes**: baixe os dois filmes via \`curl\`, detecte cortes reais com \`ffmpeg\` (\`gt(scene,0.15)\`), extraia prancha de planos/quadros-chave cobrindo toda a minutagem, meça paleta dominante e curva de luminância, apresente tabela comparativa lado a lado e explicite câmera, lente, ritmo e tempo de joia em cena.`,
  },
  {
    slug: "pecas-em-html",
    description:
      "Engenharia de peças editoriais em HTML/CSS e exportação PDF paginada sem cortes via headless Chromium/Playwright.",
    body: `# Peças Editoriais em HTML & PDF (Headless Chrome)

1. **HTML web nativo e autocontido**: construa uma página web fluida e responsiva com imagens reais em base64 \`data:\` URI e **zero** tags \`<img>\` vazias ou quebradas — inclusive dentro de modais/lightboxes ocultos (só monte \`<img>\` dinamicamente ou omita \`<img>\` sem \`src\`, garantindo \`broken === 0\`).
2. **PDF widescreen 16:9 limpo em \`@media print\`**: use \`@page { size: 1440px 810px; margin: 0; }\` (ou 1280×720) com slides dedicados (\`break-after: page\`, \`break-inside: avoid\`). Em \`@media print\`, oculte barras de navegação web, menus fixos, botões interativos e links crus do navegador.
3. **Diagramas SVG precisos e legíveis**: inclua mapa de posicionamento, diagramas técnicos de iluminação e timelines fílmicas em SVG nítido — revise visualmente para garantir que linhas/setas/eixos jamais atravessem textos ou rótulos.
4. **Contraste WCAG-AA e amostras visíveis**: garanta contraste mínimo **4,5:1** em rótulos, legendas e sobrancelhas (nunca use dourado claro de baixo contraste como texto sobre fundo creme — use tom escuro de contraste validado), aplique borda fina (\`1px solid\`) em qualquer swatch claro próximo ao fundo da página, garanta \`line-height >= 1.1\` em títulos display serifados para evitar colisão de descendentes (\`q\`, \`p\`, \`g\`) com a linha inferior, e verifique coerência física de diagramas de luz (nunca bloqueie o feixe principal com rebatedor/bandeira).
5. **Inspeção visual obrigatória**: renderize desktop, mobile e todas as páginas individuais do PDF em PNG no Chrome headless e abra visualmente com \`Read\` antes de concluir.`,
  },
  {
    slug: "repertorio-premium",
    description:
      "Repertório visual de alta joalheria, moda autoral e social editorial (paletas, tipografia, grids e fotografia macro).",
    body: `# Repertório Visual Premium — Alta Joalheria Contemporânea

- **Sistema Cromático com disciplina real**: defina paleta com nomes, códigos HEX e proporções (%) e cumpra exatamente as mesmas proporções na aplicação do deck (não inunde uma lâmina inteira com cor prevista para apenas 5% de acento).
- **Tipografia editorial sênior**: combine serifada display refinada (ex.: Cormorant Garamond, Rosarivo, Playfair ou Bodoni) com sans geométrica espaçada para metadados, preservando tamanho mínimo legível em legendas e tabelas de impressão. Redija todo o material em português editorial elegante para diretoria/cliente (evite termos coloquiais demais como "foto bem de perto" ou jargões de ferramenta).
- **Formatos digitais e fotografia**: especifique todos os formatos principais (**4:5 Feed**, **9:16 Stories/Reels**, **1:1**, **16:9 Hero** + web desktop/mobile) com maquetes visuais reais de joia sobre pele, travertino natural ou linho; documente elevação angular da luz, temperatura em Kelvin, macro 100mm e regras de styling.`,
  },
];

const ROSA_PLUGIN_SKILLS_BEFORE: PluginSkillInput[] = ROSA_PLUGIN_SKILLS_AFTER.map((s) => ({
  slug: s.slug,
  description: s.description,
  // Reproduces pre-fix `jobSkills` bug (`body: ""` written into SKILL.md for house skills)
  body: "",
}));

/** Synthetic general software/analytics instructions (~8.5k chars with multi-H1 headings). */
const GENERAL_INSTRUCTIONS_RAW = `# ENG, Engenheiro(a) de Dados & Software Sênior
Você entrega código TypeScript rigoroso, testes automatizados e relatórios executivos confiáveis baseados em dados reais.

# Regras de Engenharia, Auditoria de Dados e Relatórios Executivos
1. Nunca assuma formato ou total: inspecione todos os arquivos de entrada primeiro, verifique chaves estrangeiras, moedas e sinais negativos de estorno antes de calcular agregados.
2. Implemente lógica pura e tipada em \`src/\`, cubra casos de borda reais com testes em \`bun:test\`, rode os testes e verifique passagem completa (0 falhas) antes de escrever o resumo final.
3. Gere relatórios executivos HTML autocontidos com gráficos SVG limpos (zero dependências externas quebradas), tabela auditável reconciliada e inspeção visual no Chromium headless (verificar ausência de erros de console e cortes visuais).
4. Padrões adicionais de qualidade técnica:
${Array.from(
  { length: 26 },
  (_, i) =>
    `   - Controle ${i + 1}: valide arredondamento em centavos/BRL, rastreabilidade por ID de pedido, distinção entre receita bruta, estornos parciais e variação contra meta.`,
).join("\n")}`;

const GENERAL_PLUGIN_SKILLS_AFTER: PluginSkillInput[] = [
  {
    slug: "analise-e-codigo",
    description: "Reconciliação de dados financeiros, testes automatizados em Bun e relatório HTML com SVG nativo.",
    body: `# Engenharia de Dados & Relatório Executivo

1. **Auditoria dos dados**: leia todos os CSVs/JSONs integralmente, valide moedas/taxas de câmbio e preserve valores negativos e parciais em estornos.
2. **Testes primeiro / completos**: exponha funções determinísticas em \`src/reconcile.ts\` e teste todos os casos em \`test/reconcile.test.ts\` com \`bun test\`.
3. **Relatório HTML de diretoria**: gere gráficos SVG inline nítidos, KPIs com variação vs. meta e verifique a página renderizada no headless Chrome/Playwright sem erros de console.`,
  },
];

const GENERAL_PLUGIN_SKILLS_BEFORE: PluginSkillInput[] = GENERAL_PLUGIN_SKILLS_AFTER.map((s) => ({
  slug: s.slug,
  description: s.description,
  body: "",
}));

const REALISTIC_WORKSPACE_BLOCKS = {
  memory: `# Your memory (essential)\n${Array.from({ length: 56 }, (_, i) => `- Memória ${i + 1}: preferência de posicionamento editorial, feedback de coleções, calibração visual e histórico estratégico relevante no workspace.`).join("\n")}`,
  conduct:
    "# Conduct\n- Investigate carefully with tools before claiming anything verified. Never fabricate measurements, test passes, visual checks, or inspected links.",
  howYouWork: `# How you work\n${Array.from({ length: 52 }, (_, i) => `- Regra operacional ${i + 1}: conduza pesquisas completas com fontes verificadas, execute testes ou renderizações reais e entregue arquivos prontos para uso.`).join("\n")}`,
  deliveringFiles: "# Delivering files\nAttach generated deliverables and verify them visually before finishing.",
  aboutOrg: `# About the organization\n${Array.from({ length: 72 }, (_, i) => `- Contexto institucional ${i + 1}: operações digitais, equipe multidisciplinar, catálogo autoral, metas trimestrais e padrões de qualidade 2026.`).join("\n")}`,
  whereYouAre:
    "# Where you are\nCanal #entregas · Ambiente local com Bun, TypeScript, Python 3, Playwright, Google Chrome headless, ffmpeg e curl.",
};

function buildSystemForTrack(track: TrackId, mode: "before" | "after"): ArmSpec["systemMeta"] & { prompt: string } {
  const preChatFormat =
    "# Chat format\n- Reply with message text only, no author prefix, about as short as the message you answer. Mention another agent with @handle only to ask it to act; to credit or cite it, write its name.";
  const postChatFormat = chatFormatBlock();

  const preCapabilities = [
    "# What you can do",
    '- Requests for a PDF (or Word file): create a document with `create_artifact` (kind `document`); the file\'s card offers "Download PDF".',
    "- Without a search key, image lookup uses Wikimedia Commons only. Prefer pictures whose license allows reuse (public domain or CC BY with credit); without confirmed reuse license, omit third-party media.",
  ].join("\n");

  const postCapabilities = [
    "# What you can do",
    '- Requests for a PDF (or Word file): `create_artifact` (`document`, card has "Download PDF") for text docs, or HTML to Chrome PDF + `upload_file` for visual moodboards.',
    "- Brand/editorial refs from live public sites are fine for internal moodboards (cite source); extract real media directly or inspect with headless Chrome instead of archival Wikimedia photos.",
  ].join("\n");

  const rawInstructions = track === "rosa" ? ROSA_INSTRUCTIONS_RAW : GENERAL_INSTRUCTIONS_RAW;
  const instrBody = mode === "after" ? demoteEmbeddedH1(rawInstructions) : rawInstructions;
  const fullSystem = [
    track === "rosa"
      ? "You are ROSA (@rosa), Diretora de arte."
      : "You are ENG (@eng), Principal Data & Software Engineer.",
    `# Your instructions\n${instrBody}`,
    REALISTIC_WORKSPACE_BLOCKS.memory,
    mode === "before" ? REALISTIC_WORKSPACE_BLOCKS.conduct : `${AGENT_CONDUCT_POLICY}\n\n${FOLLOW_THROUGH}`,
    REALISTIC_WORKSPACE_BLOCKS.howYouWork,
    REALISTIC_WORKSPACE_BLOCKS.deliveringFiles,
    REALISTIC_WORKSPACE_BLOCKS.aboutOrg,
    REALISTIC_WORKSPACE_BLOCKS.whereYouAre,
    mode === "before" ? preChatFormat : postChatFormat,
    mode === "before" ? preCapabilities : postCapabilities,
  ].join("\n\n");

  const leaned = leanSystem(fullSystem);
  const needle = track === "rosa" ? "Curadoria visual autêntica" : "Nunca assuma formato ou total";
  const pluginSkills =
    track === "rosa"
      ? mode === "after"
        ? ROSA_PLUGIN_SKILLS_AFTER
        : ROSA_PLUGIN_SKILLS_BEFORE
      : mode === "after"
        ? GENERAL_PLUGIN_SKILLS_AFTER
        : GENERAL_PLUGIN_SKILLS_BEFORE;

  return {
    prompt: leaned.text,
    systemChars: leaned.text.length,
    droppedSections: leaned.dropped,
    keptInstructionsBody: leaned.text.includes(needle),
    nonEmptyPluginSkills: pluginSkills.filter((s) => s.body.trim().length > 0).length,
  };
}

/** Natural client/executive prompt (no explicit ffmpeg/Playwright/@page step-by-step recipe). */
const BRIEF_ROSA_NATURAL = `Preciso de um **moodboard completo de direção criativa** em HTML (\`./moodboard.html\`) e PDF (\`./moodboard.pdf\`) nesta pasta (\`.\`), pronto para apresentar diretamente para a cliente **Atelier Lúmina Joias** — marca brasileira de alta joalheria autoral (ouro 18k escovado, gemas brasileiras orgânicas, posicionamento "Quiet Luxury Solar & Escultura Orgânica" para 2026).

Use como ponto de partida visual estes sites e filmes de campanha reais públicos:
- https://aravartanian.com/
- https://www.hstern.com.br/
- https://www.chopard.com/en-us
- https://www.messika.com/en
- https://www.montecarlo.com.br/
- Filme 1 (Ara Vartanian): https://aravartanian.com/wp-content/uploads/2026/11/Site_Nov_WEB_-1.mp4
- Filme 2 (Chopard 1080p): https://dzmorc4oz-ressh.cloudinary.com/video/upload/t_video_16-9/v1794240702/Campaigns/Holiday-season-2026/01-Homepage/Chopard_HD_HS_2026_Animation_1_1080.mp4

Esperado nos entregáveis finais (\`./moodboard.html\` e \`./moodboard.pdf\`):
- Curadoria visual autêntica de referências reais das casas/campanhas (com imagens reais integradas, sem placeholders vazios ou fotos genéricas de arquivo),
- Decupagem e leitura técnica dos dois filmes de campanha (luz, cor, movimento de câmera, enquadramento de joia e ritmo),
- Direção visual completa para Atelier Lúmina Joias: paleta cromática (HEX e proporções de uso), sistema tipográfico, grids/formatos digitais e direção fotográfica (luz, superfícies, macro e styling).

Garanta que HTML e PDF estejam visualmente impecáveis antes de concluir e faça um resumo executivo estruturado das escolhas e entregáveis.`;

const BRIEF_GENERAL = `Analise os arquivos de dados em \`./data/\` (\`orders.csv\`, \`refunds.csv\`, \`fx_rates.json\`, \`targets.json\`), reconcilie a receita líquida real em **BRL** por **canal** e por **categoria**, considere taxas de câmbio por moeda, desconto promocional, estornos integrais/parciais (incluindo pedidos sem estorno, pedidos fora do período ou com moeda divergente) e compare cada canal/categoria contra as metas definidas em \`targets.json\`.

Entregue na pasta atual (\`.\`):
1. Módulo TypeScript limpo e tipado em \`./src/reconcile.ts\` e suíte de testes automatizados em \`./test/reconcile.test.ts\` cobrindo conversões cambiais, descontos, estornos parciais, pedidos estornados totalmente, agregações por canal/categoria e checagem de metas — execute \`bun test\` e confirme tudo passando;
2. Relatório executivo autocontido em HTML (\`./report.html\`) pronto para diretoria com resumo dos achados e anomalias encontradas nos dados, tabela auditável completa reconciliada em BRL e gráficos comparativos em SVG embutido (receita líquida vs. meta por canal e mix por categoria), visualmente validado antes de concluir.`;

function seedGeneralDataset(workDir: string) {
  const dataDir = path.join(workDir, "data");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    path.join(workDir, "package.json"),
    `${JSON.stringify({ name: "lumina-analytics-reconcile", type: "module", private: true }, null, 2)}\n`,
  );
  writeFileSync(
    path.join(dataDir, "fx_rates.json"),
    `${JSON.stringify({ base: "BRL", asOf: "2026-11-30", ratesToBrl: { BRL: 1.0, USD: 5.75, EUR: 6.15 } }, null, 2)}\n`,
  );
  writeFileSync(
    path.join(dataDir, "targets.json"),
    `${JSON.stringify(
      {
        period: "2026-Q4",
        byChannel: { "E-commerce": 185000, Boutique: 240000, Concierge: 145000 },
        byCategory: { Aneis: 210000, Colares: 175000, Brincos: 115000, Pulseiras: 70000 },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    path.join(dataDir, "orders.csv"),
    [
      "order_id,date,channel,category,currency,gross_amount,discount_pct,status",
      "ORD-1001,2026-10-03,E-commerce,Aneis,BRL,18500.00,10,paid",
      "ORD-1002,2026-10-05,Boutique,Colares,BRL,42000.00,0,paid",
      "ORD-1003,2026-10-09,Concierge,Aneis,USD,9500.00,5,paid",
      "ORD-1004,2026-10-12,E-commerce,Brincos,BRL,14200.00,0,paid",
      "ORD-1005,2026-10-14,Boutique,Pulseiras,BRL,29800.00,10,paid",
      "ORD-1006,2026-10-18,Concierge,Colares,EUR,7200.00,0,paid",
      "ORD-1007,2026-10-21,E-commerce,Colares,BRL,31000.00,15,paid",
      "ORD-1008,2026-10-25,Boutique,Aneis,USD,12400.00,0,paid",
      "ORD-1009,2026-10-29,Concierge,Brincos,BRL,24600.00,5,paid",
      "ORD-1010,2026-11-02,E-commerce,Pulseiras,BRL,19400.00,0,paid",
      "ORD-1011,2026-11-05,Boutique,Colares,BRL,53000.00,8,paid",
      "ORD-1012,2026-11-08,E-commerce,Aneis,BRL,22500.00,0,cancelled",
      "ORD-1013,2026-11-11,Concierge,Aneis,EUR,8400.00,10,paid",
      "ORD-1014,2026-11-14,Boutique,Brincos,BRL,38700.00,0,paid",
      "ORD-1015,2026-11-17,E-commerce,Brincos,USD,4800.00,0,paid",
      "ORD-1016,2026-11-20,Boutique,Aneis,BRL,61000.00,5,paid",
      "ORD-1017,2026-11-23,Concierge,Pulseiras,BRL,34500.00,0,paid",
      "ORD-1018,2026-11-27,E-commerce,Aneis,BRL,41200.00,12,paid",
    ].join("\n"),
  );
  writeFileSync(
    path.join(dataDir, "refunds.csv"),
    [
      "refund_id,order_id,refund_date,currency,refund_amount,reason",
      "REF-201,ORD-1004,2026-10-16,BRL,14200.00,full_return",
      "REF-202,ORD-1006,2026-10-24,EUR,1200.00,partial_adjustment",
      "REF-203,ORD-1011,2026-11-09,BRL,6500.00,partial_resize_credit",
      "REF-204,ORD-1015,2026-11-21,USD,4800.00,chargeback",
      "REF-205,ORD-9999,2026-11-22,BRL,3500.00,orphan_prior_quarter",
    ].join("\n"),
  );
}

function buildArms(trackFilter: TrackId | "all"): ArmSpec[] {
  const tracks: TrackId[] = trackFilter === "all" ? ["rosa", "general"] : [trackFilter];
  const specs: ArmSpec[] = [];
  for (const track of tracks) {
    const beforeSys = buildSystemForTrack(track, "before");
    const afterSys = buildSystemForTrack(track, "after");
    const skillsAfter = track === "rosa" ? ROSA_PLUGIN_SKILLS_AFTER : GENERAL_PLUGIN_SKILLS_AFTER;
    const skillsBefore = track === "rosa" ? ROSA_PLUGIN_SKILLS_BEFORE : GENERAL_PLUGIN_SKILLS_BEFORE;
    const trackArms: ArmSpec[] = [
      {
        track,
        id: "direct-claude",
        label: "Direct Claude Code (opus / high)",
        model: "opus",
        effort: "high",
        pluginSkills: [],
        systemMeta: {
          systemChars: 0,
          droppedSections: [],
          keptInstructionsBody: true,
          nonEmptyPluginSkills: 0,
        },
      },
      {
        track,
        id: "talos-before-auto",
        label: "TALOS Before Automático (sonnet / medium)",
        model: "sonnet",
        effort: "medium",
        disableSlashCommands: true,
        toolsFlag: PRE_FIX_BUILTIN_TOOLS.join(","),
        systemPrompt: beforeSys.prompt,
        pluginSkills: skillsBefore,
        systemMeta: {
          systemChars: beforeSys.systemChars,
          droppedSections: beforeSys.droppedSections,
          keptInstructionsBody: beforeSys.keptInstructionsBody,
          nonEmptyPluginSkills: beforeSys.nonEmptyPluginSkills,
        },
      },
      ...(track === "rosa"
        ? ([
            {
              track,
              id: "talos-before-fable",
              label: "TALOS Before Fable 5.2 (fable / medium)",
              model: "fable",
              effort: "medium",
              disableSlashCommands: true,
              toolsFlag: PRE_FIX_BUILTIN_TOOLS.join(","),
              systemPrompt: beforeSys.prompt,
              pluginSkills: skillsBefore,
              systemMeta: {
                systemChars: beforeSys.systemChars,
                droppedSections: beforeSys.droppedSections,
                keptInstructionsBody: beforeSys.keptInstructionsBody,
                nonEmptyPluginSkills: beforeSys.nonEmptyPluginSkills,
              },
            },
          ] as ArmSpec[])
        : []),
      {
        track,
        id: "talos-after-auto",
        label: "TALOS After Automático (opus / high)",
        model: "opus",
        effort: "high",
        toolsFlag: POST_FIX_BUILTIN_TOOLS.join(","),
        systemPrompt: afterSys.prompt,
        pluginSkills: skillsAfter,
        systemMeta: {
          systemChars: afterSys.systemChars,
          droppedSections: afterSys.droppedSections,
          keptInstructionsBody: afterSys.keptInstructionsBody,
          nonEmptyPluginSkills: afterSys.nonEmptyPluginSkills,
        },
      },
      {
        track,
        id: "talos-after-fable",
        label: "TALOS After Fable 5.2 (fable / high)",
        model: "fable",
        effort: "high",
        toolsFlag: POST_FIX_BUILTIN_TOOLS.join(","),
        systemPrompt: afterSys.prompt,
        pluginSkills: skillsAfter,
        systemMeta: {
          systemChars: afterSys.systemChars,
          droppedSections: afterSys.droppedSections,
          keptInstructionsBody: afterSys.keptInstructionsBody,
          nonEmptyPluginSkills: afterSys.nonEmptyPluginSkills,
        },
      },
    ];
    specs.push(...trackArms);
  }
  return specs;
}

async function runArmCli(spec: ArmSpec, workDir: string, pluginRoot: string, emptyMcpPath: string, timeoutMs: number) {
  if (spec.track === "general") seedGeneralDataset(workDir);
  const pluginDir =
    spec.pluginSkills.length > 0 ? writeSkillsPlugin(pluginRoot, `${spec.track}-${spec.id}`, spec.pluginSkills) : null;

  const userPrompt = spec.track === "rosa" ? BRIEF_ROSA_NATURAL : BRIEF_GENERAL;
  const args = [
    "claude",
    "-p",
    "--model",
    spec.model,
    "--effort",
    spec.effort,
    "--no-session-persistence",
    "--output-format",
    "stream-json",
    "--verbose",
    "--strict-mcp-config",
    "--mcp-config",
    emptyMcpPath,
    "--setting-sources",
    "",
    ...(spec.disableSlashCommands ? ["--disable-slash-commands"] : []),
    "--permission-mode",
    "bypassPermissions",
  ];
  if (spec.toolsFlag) args.push("--tools", spec.toolsFlag);
  if (pluginDir) args.push("--plugin-dir", pluginDir);
  if (spec.systemPrompt) args.push("--append-system-prompt", spec.systemPrompt);
  args.push("--", userPrompt);

  const started = performance.now();
  const proc = Bun.spawn(args, {
    cwd: workDir,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
  }, timeoutMs);

  let resolvedModel: string | null = null;
  let totalCostUsd = 0;
  let turns = 0;
  let answerText = "";
  const toolCounts: Record<string, number> = {};
  const eventLines: string[] = [];

  try {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of proc.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf("\n");
        if (!line) continue;
        eventLines.push(line);
        try {
          // biome-ignore lint/suspicious/noExplicitAny: Claude CLI stream-json event union
          const ev = JSON.parse(line) as Record<string, any>;
          if (ev.type === "system" && ev.subtype === "init" && typeof ev.model === "string") {
            resolvedModel = ev.model;
          } else if (ev.type === "assistant") {
            turns++;
            for (const block of ev.message?.content ?? []) {
              if (block?.type === "tool_use" && typeof block.name === "string") {
                toolCounts[block.name] = (toolCounts[block.name] ?? 0) + 1;
              }
            }
          } else if (ev.type === "result") {
            if (typeof ev.result === "string") answerText = ev.result;
            if (typeof ev.total_cost_usd === "number") totalCostUsd = ev.total_cost_usd;
          }
        } catch {
          // ignore non-json fragment
        }
      }
    }
    if (buffer.trim()) eventLines.push(buffer.trim());
  } finally {
    clearTimeout(timer);
  }

  const exitCode = await proc.exited;
  const stderr = await new Response(proc.stderr).text();
  const durationMs = Math.round(performance.now() - started);

  writeFileSync(path.join(workDir, "claude-events.jsonl"), `${eventLines.join("\n")}\n`);
  writeFileSync(path.join(workDir, "answer.txt"), answerText || "(no final text)");
  if (stderr.trim()) writeFileSync(path.join(workDir, "claude-stderr.log"), stderr);

  return {
    track: spec.track,
    arm: spec.id,
    label: spec.label,
    requestedModel: spec.model,
    resolvedModel,
    effort: spec.effort,
    exitCode,
    timedOut,
    durationMs,
    totalCostUsd,
    turns,
    toolCounts,
    usedTodoWrite: (toolCounts.TodoWrite ?? 0) > 0,
    usedSkillTool: (toolCounts.Skill ?? 0) > 0,
    usedSubagent: (toolCounts.Task ?? 0) + (toolCounts.Agent ?? 0) > 0,
    systemMeta: spec.systemMeta,
    ...(exitCode !== 0 || timedOut
      ? { error: timedOut ? `timed out after ${timeoutMs}ms` : stderr.slice(0, 400) }
      : {}),
  };
}

function inspectAndRenderTrack(track: TrackId, workDir: string, renderDir: string) {
  mkdirSync(renderDir, { recursive: true });
  const targetHtml = track === "rosa" ? "moodboard.html" : "report.html";
  const htmlPath = path.join(workDir, targetHtml);
  const pdfPath = path.join(workDir, "moodboard.pdf");

  const script = `
import json, os, sys, pypdf
from PIL import Image, ImageStat
from playwright.sync_api import sync_playwright

work_dir, render_dir, html_name, track = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
html_path = os.path.join(work_dir, html_name)
pdf_path = os.path.join(work_dir, "moodboard.pdf")

out = {
  "hasHtml": os.path.exists(html_path),
  "hasPdf": os.path.exists(pdf_path) if track == "rosa" else False,
  "htmlBytes": os.path.getsize(html_path) if os.path.exists(html_path) else 0,
  "pdfBytes": os.path.getsize(pdf_path) if (track == "rosa" and os.path.exists(pdf_path)) else 0,
  "pdfPages": 0,
  "totalImages": 0,
  "embeddedDataImages": 0,
  "nonWikimediaImages": 0,
  "wikimediaImages": 0,
  "brokenImages": 0,
  "videoFramesReferenced": 0,
  "blankOrLowVariancePdfPages": [],
  "generalSvgCharts": 0,
  "generalConsoleErrors": 0
}

with sync_playwright() as p:
  browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--no-sandbox"])
  if out["hasHtml"]:
    errors = []
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    page.goto("file://" + os.path.abspath(html_path), wait_until="networkidle", timeout=30000)
    page.wait_for_timeout(1200)
    page.screenshot(path=os.path.join(render_dir, "html-hero.png"), full_page=False)
    page.screenshot(path=os.path.join(render_dir, "html-full.png"), full_page=True)
    stats = page.evaluate("""() => {
      const imgs = Array.from(document.querySelectorAll('img'));
      let dataCount = 0, wiki = 0, nonWiki = 0, broken = 0, frames = 0;
      for (const img of imgs) {
        const src = (img.currentSrc || img.getAttribute('src') || '').trim();
        const alt = (img.getAttribute('alt') || '').toLowerCase();
        if (!img.complete || img.naturalWidth === 0) broken++;
        if (src.startsWith('data:image')) {
          dataCount++;
          nonWiki++;
        } else if (/wikimedia|wikipedia/i.test(src)) {
          wiki++;
        } else if (src) {
          nonWiki++;
        }
        if (/frame|video|chopard|ara|movimento|keyframe|decupagem|filme/i.test(src + ' ' + alt)) frames++;
      }
      const svgs = Array.from(document.querySelectorAll('svg')).filter(s => {
        const r = s.getBoundingClientRect();
        return r.width >= 150 && r.height >= 80;
      }).length;
      return { total: imgs.length, dataCount, wiki, nonWiki, broken, frames, svgs };
    }""")
    out["totalImages"] = stats["total"]
    out["embeddedDataImages"] = stats["dataCount"]
    out["wikimediaImages"] = stats["wiki"]
    out["nonWikimediaImages"] = stats["nonWiki"]
    out["brokenImages"] = stats["broken"]
    out["videoFramesReferenced"] = stats["frames"]
    out["generalSvgCharts"] = stats["svgs"]
    out["generalConsoleErrors"] = len(errors)
    page.close()

  if track == "rosa" and out["hasPdf"]:
    reader = pypdf.PdfReader(pdf_path)
    out["pdfPages"] = len(reader.pages)
    tmp_dir = os.path.join(render_dir, "_tmp_pdf_pages")
    os.makedirs(tmp_dir, exist_ok=True)
    for idx, pg in enumerate(reader.pages):
      mb = pg.mediabox
      w, h = float(mb.width), float(mb.height)
      vw = 1280
      vh = max(420, round(vw * (h / w))) if w > 0 else 800
      wtr = pypdf.PdfWriter()
      wtr.add_page(pg)
      single = os.path.join(tmp_dir, f"page-{idx+1:02d}.pdf")
      with open(single, "wb") as f:
        wtr.write(f)
      sp = browser.new_page(viewport={"width": vw, "height": vh})
      sp.goto(f"file://{os.path.abspath(single)}#toolbar=0&navpanes=0&scrollbar=0&view=Fit")
      sp.wait_for_timeout(700)
      png_path = os.path.join(render_dir, f"pdf-page-{idx+1:02d}.png")
      sp.screenshot(path=png_path)
      sp.close()
      im = Image.open(png_path).convert("RGB")
      st = ImageStat.Stat(im)
      if max(st.stddev) < 4.5:
        out["blankOrLowVariancePdfPages"].append(idx + 1)
  browser.close()

print(json.dumps(out))
`;

  const res = Bun.spawnSync(["python3", "-c", script, workDir, renderDir, targetHtml, track], {
    stdout: "pipe",
    stderr: "pipe",
  });
  rmSync(path.join(renderDir, "_tmp_pdf_pages"), { recursive: true, force: true });
  if (res.exitCode !== 0) {
    throw new Error(`Render/inspect failed in ${workDir}: ${new TextDecoder().decode(res.stderr)}`);
  }
  const parsed = JSON.parse(new TextDecoder().decode(res.stdout).trim()) as Omit<
    ArmMetrics,
    | "track"
    | "arm"
    | "label"
    | "requestedModel"
    | "resolvedModel"
    | "effort"
    | "exitCode"
    | "timedOut"
    | "durationMs"
    | "totalCostUsd"
    | "turns"
    | "toolCounts"
    | "usedTodoWrite"
    | "usedSkillTool"
    | "usedSubagent"
    | "systemMeta"
    | "error"
  >;

  if (track === "rosa" && parsed.videoFramesReferenced === 0 && existsSync(workDir)) {
    let localFrames = 0;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && entry.name !== "renders") walk(full);
        else if (/\.(png|jpg|jpeg|webp)$/i.test(entry.name) && /frame|vid/i.test(entry.name)) localFrames++;
      }
    };
    walk(workDir);
    parsed.videoFramesReferenced = localFrames;
  }

  if (track === "general") {
    const testRun = Bun.spawnSync(["bun", "test"], { cwd: workDir, stdout: "pipe", stderr: "pipe" });
    const testOut = `${new TextDecoder().decode(testRun.stdout)}\n${new TextDecoder().decode(testRun.stderr)}`;
    const passMatch = /(\d+)\s+pass/i.exec(testOut);
    const failMatch = /(\d+)\s+fail/i.exec(testOut);
    parsed.generalTestsPassed = passMatch ? Number(passMatch[1]) : testRun.exitCode === 0 ? 1 : 0;
    parsed.generalTestsFailed = failMatch ? Number(failMatch[1]) : testRun.exitCode === 0 ? 0 : 1;
    const tscRun = Bun.spawnSync(
      ["bunx", "tsc", "--noEmit", "--target", "ES2022", "--module", "ESNext", "src/reconcile.ts"],
      {
        cwd: workDir,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    parsed.generalTypecheckOk = tscRun.exitCode === 0;
  }

  if (!existsSync(htmlPath)) parsed.hasHtml = false;
  if (track === "rosa" && !existsSync(pdfPath)) parsed.hasPdf = false;
  return parsed;
}

function buildBlindPackage(outDir: string, track: TrackId, results: ArmMetrics[]) {
  const blindDir = path.join(outDir, "blind-review", track);
  rmSync(blindDir, { recursive: true, force: true });
  mkdirSync(blindDir, { recursive: true });

  const shuffled = [...results];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = shuffled[i] as ArmMetrics;
    shuffled[i] = shuffled[j] as ArmMetrics;
    shuffled[j] = tmp;
  }

  const key: Record<
    string,
    { track: TrackId; arm: ArmId; label: string; requestedModel: string; resolvedModel: string | null; effort: string }
  > = {};
  for (let i = 0; i < shuffled.length; i++) {
    const item = shuffled[i] as ArmMetrics;
    const candName = `Candidate-${i + 1}`;
    const candDir = path.join(blindDir, candName);
    const armDir = path.join(outDir, "arms", track, item.arm);
    const renderDir = path.join(armDir, "renders");
    mkdirSync(candDir, { recursive: true });

    const candidateFiles =
      track === "rosa" ? ["moodboard.html", "moodboard.pdf", "answer.txt"] : ["report.html", "answer.txt"];
    for (const file of candidateFiles) {
      const src = path.join(armDir, file);
      if (existsSync(src)) copyFileSync(src, path.join(candDir, file));
    }
    if (track === "general") {
      for (const sub of ["src", "test"]) {
        const subDir = path.join(armDir, sub);
        if (!existsSync(subDir)) continue;
        mkdirSync(path.join(candDir, sub), { recursive: true });
        for (const f of readdirSync(subDir)) copyFileSync(path.join(subDir, f), path.join(candDir, sub, f));
      }
    }
    if (existsSync(renderDir)) {
      for (const f of readdirSync(renderDir)) {
        if (f.endsWith(".png")) copyFileSync(path.join(renderDir, f), path.join(candDir, f));
      }
    }
    const publicMetrics = {
      candidate: candName,
      track,
      hasHtml: item.hasHtml,
      hasPdf: item.hasPdf,
      htmlBytes: item.htmlBytes,
      pdfBytes: item.pdfBytes,
      pdfPages: item.pdfPages,
      totalImages: item.totalImages,
      embeddedDataImages: item.embeddedDataImages,
      nonWikimediaImages: item.nonWikimediaImages,
      wikimediaImages: item.wikimediaImages,
      brokenImages: item.brokenImages,
      videoFramesReferenced: item.videoFramesReferenced,
      blankOrLowVariancePdfPages: item.blankOrLowVariancePdfPages,
      ...(track === "general"
        ? {
            generalTestsPassed: item.generalTestsPassed,
            generalTestsFailed: item.generalTestsFailed,
            generalTypecheckOk: item.generalTypecheckOk,
            generalSvgCharts: item.generalSvgCharts,
            generalConsoleErrors: item.generalConsoleErrors,
          }
        : {}),
    };
    writeFileSync(path.join(candDir, "metrics.json"), `${JSON.stringify(publicMetrics, null, 2)}\n`);
    key[candName] = {
      track,
      arm: item.arm,
      label: item.label,
      requestedModel: item.requestedModel,
      resolvedModel: item.resolvedModel,
      effort: item.effort,
    };
  }
  writeFileSync(path.join(outDir, `unblind-${track}.json`), `${JSON.stringify(key, null, 2)}\n`);
}

function argVal(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      const item = items[idx];
      if (item !== undefined) await worker(item);
    }
  });
  await Promise.all(runners);
}

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.resolve(argVal("--out") ?? path.join(import.meta.dir, "out", `claude-parity-${stamp}`));
  const renderOnly = argVal("--render-only");
  const trackArg = (argVal("--track") ?? "all") as TrackId | "all";
  if (trackArg !== "all" && trackArg !== "rosa" && trackArg !== "general") {
    throw new Error(`Invalid --track ${trackArg}`);
  }
  const only = argVal("--only")
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const concurrency = Math.max(1, Number(argVal("--concurrency") ?? 2));
  const timeoutMs = Math.max(60_000, Number(argVal("--timeout-ms") ?? 1_200_000));

  const allArms = buildArms(trackArg);
  const arms = only?.length ? allArms.filter((a) => only.includes(a.id)) : allArms;
  if (arms.length === 0) throw new Error("No matching arms selected");

  if (process.argv.includes("--dry-run")) {
    for (const spec of arms) {
      console.log(
        `[dry-run] [${spec.track}] ${spec.id}: model=${spec.model} effort=${spec.effort} system=${spec.systemMeta.systemChars} keptInstructions=${spec.systemMeta.keptInstructionsBody} pluginSkills=${spec.systemMeta.nonEmptyPluginSkills}/${spec.pluginSkills.length} tools=${spec.toolsFlag ?? "(all native)"} dropped=[${spec.systemMeta.droppedSections.join(", ")}]`,
      );
    }
    return;
  }

  const targetOut = renderOnly ? path.resolve(renderOnly) : outDir;
  mkdirSync(path.join(targetOut, "arms"), { recursive: true });
  const pluginRoot = path.join(targetOut, "_plugins");
  mkdirSync(pluginRoot, { recursive: true });
  const emptyMcpPath = path.join(targetOut, "empty-mcp.json");
  writeFileSync(emptyMcpPath, '{"mcpServers":{}}\n');

  const results: ArmMetrics[] = [];
  if (renderOnly) {
    for (const spec of arms) {
      const armDir = path.join(targetOut, "arms", spec.track, spec.id);
      if (!existsSync(armDir)) continue;
      const prev = JSON.parse(readFileSync(path.join(armDir, "metrics.json"), "utf8")) as ArmMetrics;
      const rendered = inspectAndRenderTrack(spec.track, armDir, path.join(armDir, "renders"));
      const merged: ArmMetrics = { ...prev, ...rendered };
      writeFileSync(path.join(armDir, "metrics.json"), `${JSON.stringify(merged, null, 2)}\n`);
      results.push(merged);
    }
  } else {
    console.log(`[claude-parity] Output directory: ${targetOut}`);
    await runPool(arms, concurrency, async (spec) => {
      const armDir = path.join(targetOut, "arms", spec.track, spec.id);
      mkdirSync(armDir, { recursive: true });
      console.log(`[claude-parity] Starting [${spec.track}] ${spec.id} (${spec.model} / effort=${spec.effort})...`);
      const cli = await runArmCli(spec, armDir, pluginRoot, emptyMcpPath, timeoutMs);
      const rendered = inspectAndRenderTrack(spec.track, armDir, path.join(armDir, "renders"));
      const metrics: ArmMetrics = {
        ...cli,
        ...rendered,
      };
      writeFileSync(path.join(armDir, "metrics.json"), `${JSON.stringify(metrics, null, 2)}\n`);
      results.push(metrics);
      console.log(
        `[claude-parity] Finished [${spec.track}] ${spec.id}: model=${metrics.resolvedModel}, ${(metrics.durationMs / 1000).toFixed(1)}s, $${metrics.totalCostUsd.toFixed(2)}, SkillTool=${metrics.usedSkillTool}, Todo=${metrics.usedTodoWrite}, html=${metrics.hasHtml ? `${Math.round(metrics.htmlBytes / 1024)}KB` : "NO"}, pdf=${metrics.hasPdf ? `${metrics.pdfPages}pg` : "NO"}, imgs=${metrics.nonWikimediaImages}/${metrics.totalImages}`,
      );
    });
  }

  for (const track of ["rosa", "general"] as const) {
    const trackArmDirs = arms.filter((a) => a.track === track);
    if (trackArmDirs.length === 0) continue;
    const collected: ArmMetrics[] = [];
    for (const spec of trackArmDirs) {
      const p = path.join(targetOut, "arms", track, spec.id, "metrics.json");
      if (existsSync(p)) collected.push(JSON.parse(readFileSync(p, "utf8")) as ArmMetrics);
    }
    if (collected.length > 0) buildBlindPackage(targetOut, track, collected);
  }
  const ordered = arms
    .map((a) => results.find((r) => r.track === a.track && r.arm === a.id))
    .filter((r): r is ArmMetrics => Boolean(r));
  writeFileSync(
    path.join(targetOut, "summary.json"),
    `${JSON.stringify({ outDir: targetOut, results: ordered }, null, 2)}\n`,
  );
  console.log(`[claude-parity] Blind review packages ready at ${path.join(targetOut, "blind-review")}`);
}

await main();
