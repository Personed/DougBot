/**
 * The SONY's craft, compiled from the house's audiovisual archive into the Doug team's texts
 * (docs/adr/doug-0030-time-doug.md, docs/adr/doug-0063-protected-house-material.md §5):
 *
 *   bun packages/engine/scripts/build-sony-craft.ts --zip <archive.zip> --out <out.json> [--base <texts.json>]
 *   bun packages/engine/scripts/build-sony-craft.ts --src <folder> --out <out.json> [--deny <words.txt>]
 *   … [--sfx-out <pack.tar.gz>]   (also packs the archive's recorded sound effects for the audio bank)
 *
 * The archive (the house editor's manual, its rules, recipes, scripts and libraries) is never in this repository and
 * neither is what this writes: `--out` goes beside the other texts (`.doug-texts/`, ignored by git), as the bundle
 * `DOUG_TEAM_TEXTS` reads (`{ agents, skills, skillFiles }`). With `--base`, the other templates and skills of an
 * existing bundle are carried over and the SONY's are added on top.
 *
 * This file holds no craft: it reads every text from the archive and only decides where each one goes, by path or by
 * the SHA-256 of an archive skill's name (some name clients), and how it is cleaned. The few lines written here are
 * the product's own wiring (which tool shows the templates, where the timeline goes) and the product's rules for every
 * video (`PRODUCT_RULES`: no web-page look, no sound made in code, where sounds and storage come from), never the
 * house's method.
 *
 * With `--sfx-out`, the archive's recorded effects (`3-acervo/sfx-biblioteca/` and the SFX folders of the recipes'
 * own zips) are packed once each (by SHA-256) with an `index.json` for the audio bank (`audio-bank-build.ts`'s format)
 * and the library's `sfx_index.json`, as a `.tar.gz` that goes to the bank's storage, never into git; the index, with
 * no names in it, also becomes `som-do-video`'s `references/sfx-pack-index.json`.
 *
 * Cleaning, in order: the paragraphs that tell why a rule exists and where it came from (incidents, clients, dates) are
 * dropped; addresses, e-mails, phones, private paths, keys and ids are replaced; the archive's own skill names become the
 * house skill that carries them; then names are replaced by `[nome]`: the repository's denied names (by hash,
 * `scripts/leak-names.ts`, plus the material guard's list), names derived from the archive's client folders, words given
 * with `--deny`, and any capitalized word the product's vocabulary and the archive's prose never write in lower case.
 * Last, every text written is checked again (denied names, e-mails, phones, links outside GitHub, private paths): a line
 * that still holds one is dropped, and the build fails if anything survives that.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { DENIED_1, DENIED_N, FIRST_WORD_HASHES, namesIn } from "../../../scripts/leak-names";
import type { AudioBankIndex } from "../src/video-audio-bank";
import { inflateZipEntry, listZip } from "../src/zip";
import { buildAudioBankIndex, inferCategory } from "./audio-bank-build";

const ENGINE = resolve(import.meta.dir, "..");
const REPO = resolve(ENGINE, "../..");
const ROSTER = join(ENGINE, "src/doug-team");

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** The SONY's 22 house skills, in the order its roster lists them. */
export const SONY_SKILLS = [
  "direcao-de-video",
  "corte-pela-forma-de-onda",
  "tecnicas-de-movimento-e-camera",
  "render-nuvem-modal",
  "timeline-e-filmcraft",
  "melhoria-continua-edicao",
  "recorte-de-pessoa",
  "edit-falando",
  "tela-dividida",
  "cortes-de-live",
  "depoimento-em-shorts",
  "motion-editorial-papel",
  "documentario-e-vlog",
  "motion-premium-kinetic-type",
  "edicao-premium-3d",
  "animacao-explicativa",
  "filme-de-lancamento",
  "reels-de-imovel-por-renders",
  "direcao-de-cena-ia",
  "estudar-referencia",
  "som-do-video",
  "versoes-e-entrega",
] as const;
export type SonySkill = (typeof SONY_SKILLS)[number];

/**
 * Each archive skill by the SHA-256 of its frontmatter name: the house skills it feeds and the neutral folder its files
 * go under (`receitas/<alias>/`), or why it stays out. A skill not listed stays out too, and the report says so.
 */
interface ArchiveSkill {
  to?: SonySkill[];
  alias?: string;
  /** Its body is the manual's front page: its references are mapped one by one (`MANUAL_REFERENCES`). */
  manual?: true;
  out?: "client" | "third-party";
}
const ARCHIVE_SKILLS: Readonly<Record<string, ArchiveSkill>> = {
  "161a774a7d15318225ea7be80b0bd3c0299dcda21f80262972c1d93d7f145ca7": {
    to: ["direcao-de-video"],
    alias: "manual",
    manual: true,
  },
  cbda1e18180d5cefaaeb3983b55af7353344d2c7b4bf809b13e6aa1847940e94: {
    to: ["cortes-de-live"],
    alias: "cortes-de-live-premium",
  },
  c14ae0441a34e03270b0d3c74ef863582c15830874f24e331ba998c0f8439e3b: {
    to: ["motion-premium-kinetic-type"],
    alias: "kinetic-preto-e-dourado",
  },
  "340e702bd3fb9f55117c1e674826a9e4b773aa90ffd8520a4ddeaf4f29842f10": {
    to: ["edicao-premium-3d"],
    alias: "azul-com-telas-3d",
  },
  f5a8eb858711134d8127dc90421549105a64538c968b2b007f13be64e9f789f0: {
    to: ["edit-falando"],
    alias: "falando-premium-emocional",
  },
  d2d77f22c3ad0360a9128272a1bfb770e6cb76d0ccb7b2c845b63c249c39c815: {
    to: ["motion-premium-kinetic-type", "timeline-e-filmcraft"],
    alias: "ads-pro-palestra",
  },
  "758e91ef9657697b550c7907059c8c803a03658c58eab5705881d43d7305f608": {
    to: ["filme-de-lancamento"],
    alias: "promo-clean-cinema",
  },
  cee6c33cc000d886720dc54f9c5fc1aa74619dd56b8a94b5ea834aaf2da6c790: {
    to: ["motion-premium-kinetic-type"],
    alias: "lettering-prata-em-cascata",
  },
  b31470f50d73d681091b85545c6510816f44ddc31558dc859474535aadadf7f5: {
    to: ["melhoria-continua-edicao"],
    alias: "licoes-das-revisoes",
  },
  "0df95f429e7de9398df5fbbbd2b299941ba049ce97dfce88820a2195d3e3f15f": {
    to: ["edicao-premium-3d"],
    alias: "showreel-toda-palavra-visual",
  },
  e5d8d0c5ed0cfd360dcc245eb6f380a437a288a7fe9b7bc14a78f80d537f8081: {
    to: ["tela-dividida"],
    alias: "tela-dividida-premium",
  },
  c7d2ebf0459b33f1944f50093dbb04f5e1ae8e15fa7aaf7b8e93ec67d4c6cfd7: {
    to: ["depoimento-em-shorts", "timeline-e-filmcraft"],
    alias: "depoimento-em-9-shorts",
  },
  "1c46ed3ba146bfee3b6f4ec6db57db44d88862fc5a253e6b595a0b20897af978": {
    to: ["edit-falando", "documentario-e-vlog"],
    alias: "do-bruto-ao-mp4",
  },
  "75df55f1382ff75281f9f59849127b0508638096148e70c7bf772c18eaa05c18": {
    to: ["estudar-referencia"],
    alias: "estudo-quadro-a-quadro",
  },
  "40c4986f61454ef881e4f065851879a3c269e67a62cecaa7eeeee0706fd3b56d": {
    to: ["versoes-e-entrega"],
    alias: "fluxo-da-tarefa",
  },
  d50d70cf235c0d8bc5bf923819a3b15a747903743ae39b7528eada00b2969901: {
    to: ["filme-de-lancamento", "animacao-explicativa"],
    alias: "promo-de-produto",
  },
  b80cb1aa00ceeb93b9cfd68b82d9812e7683e4472412a33aff09718585e0b8c3: {
    to: ["versoes-e-entrega"],
    alias: "versoes-empilhadas",
  },
  "586c1f60fef49a529e6c33f4079fcf16ac400c55d949c96881ee92dd3079984c": {
    to: ["direcao-de-video"],
    alias: "diretor-do-qg",
  },
  c8bb2b3ee7d3b78a74f41c7dcc22022affa8251c57c0954810010846dba83688: {
    to: ["render-nuvem-modal"],
    alias: "render-na-nuvem",
  },
  "16c33573ed5e26f83b76208509f27febbbacaec45e3264cddbaefa01797b1fdc": {
    to: ["filme-de-lancamento"],
    alias: "promo-de-ferramenta",
  },
  // One client's flow, avatar or voice: never the house's.
  ae5687246d2cdcd13ad451f1bda76ac694e9a2a4afa8629e80ac3818b3cd222f: { out: "client" },
  "7af08c84f735e1ef8c26ec91ff6731480cd9488aacbb76d492f60c1b0e54f0ec": { out: "client" },
  "546ae3d7fff7bdf794f229cdd355a5e0def2d81f0bcad952ad68cd6e5ef12b4e": { out: "client" },
  "93edfbf8be214434071e79a0df2fb443b89a4a2ff4cb3a1c4817c3eb8c86ba1e": { out: "client" },
  "040d1e9497099eda4943512cdb6b5df30b72438a43cf4a0d4c7a90acf227d4af": { out: "client" },
  // Someone else's prompts with no verified license (the roster's `unresolved`): never copied into house texts.
  "1e4ad66d81c719ad6e1e0a8c0e38328352431212d0dd46d9e854d2be3d48cf7d": { out: "third-party" },
  "0349fab445ba7fbefd8ba2bd8dbf17285c854de9560811a25e5c3f146369ffd4": { out: "third-party" },
  "01ad9fe231a91c609fd22ade81c65308003346ef0721cbce5a1e03adea1198ed": { out: "third-party" },
  "2be9b29752449342d1cb1d54a7e9458b11e5738b7e9d72dc72bbf60ee517db28": { out: "third-party" },
  cbb7f7dddf2f590ebdd3fab744bab8b0ed0ae9883f070f2c523f89e4068be62c: { out: "third-party" },
  cde13e64ab15c97af1e8c0d34c0a3c22ed1a87dee13027e1467dc90bb416ed43: { out: "third-party" },
  "20be32ee8a609e1142a6faac79acfd8b20a15901a2c27a1a66cfa9e7ab5ee8f7": { out: "third-party" },
};

/** The manual's references (under its `references/`) and the house skills each one goes to. Client files never do. */
const MANUAL_REFERENCES: Readonly<Record<string, SonySkill[]>> = {
  "regras-de-ouro.md": ["direcao-de-video", "melhoria-continua-edicao"],
  "roteamento.md": ["direcao-de-video"],
  "contradicoes-resolvidas.md": ["direcao-de-video"],
  "erros-que-nao-voltam.md": ["direcao-de-video", "melhoria-continua-edicao", "versoes-e-entrega"],
  "ferramentas-de-terceiros.md": ["direcao-de-video"],
  "ferramentas-e-ambiente.md": ["render-nuvem-modal"],
  "fluxo-no-talos.md": ["versoes-e-entrega", "timeline-e-filmcraft"],
  "capas-e-thumbnails.md": ["versoes-e-entrega"],
  "motion-e-promo.md": ["filme-de-lancamento", "animacao-explicativa", "motion-editorial-papel"],
  "motion-e-promo-receitas.md": ["filme-de-lancamento", "animacao-explicativa", "motion-premium-kinetic-type"],
  "motion-e-promo-render.md": ["filme-de-lancamento", "tecnicas-de-movimento-e-camera", "timeline-e-filmcraft"],
  "filmes-com-ia.md": ["direcao-de-cena-ia"],
  "filmes-com-ia-prompts-e-qa.md": ["direcao-de-cena-ia"],
  "regras/corte-e-ritmo.md": [
    "corte-pela-forma-de-onda",
    "cortes-de-live",
    "depoimento-em-shorts",
    "documentario-e-vlog",
  ],
  "regras/texto-lettering-legenda.md": [
    "tecnicas-de-movimento-e-camera",
    "motion-premium-kinetic-type",
    "motion-editorial-papel",
    "edit-falando",
  ],
  "regras/camera-reenquadre-motion.md": [
    "tecnicas-de-movimento-e-camera",
    "edit-falando",
    "edicao-premium-3d",
    "reels-de-imovel-por-renders",
  ],
  "regras/audio.md": ["som-do-video", "documentario-e-vlog"],
  "regras/cor.md": ["direcao-de-video", "edit-falando"],
  "regras/qa-e-entrega.md": ["versoes-e-entrega", "melhoria-continua-edicao"],
  "regras/fluxo-aprovacao-comunicacao.md": ["versoes-e-entrega", "melhoria-continua-edicao"],
  "regras/infra-e-render.md": ["render-nuvem-modal"],
  "regras/geracao-com-ia.md": ["direcao-de-cena-ia", "reels-de-imovel-por-renders"],
};

/** The library's files (paths under the archive's root) and where each goes, as `<skill>:<path in the skill>`. */
const LIBRARY_FILES: Readonly<Record<string, string[]>> = {
  "1-agente/prova-do-editor.md": ["melhoria-continua-edicao:references/prova-do-editor.md"],
  "3-acervo/ferramentas-nuvem/LEIA-ME.md": ["render-nuvem-modal:references/nuvem-comandos.md"],
  "3-acervo/ferramentas-nuvem/nuvem.py": ["render-nuvem-modal:scripts/nuvem.py"],
  "3-acervo/scripts-comuns/pod/onda.py": ["corte-pela-forma-de-onda:scripts/onda.py"],
  "3-acervo/scripts-comuns/pod/bordas.py": ["corte-pela-forma-de-onda:scripts/bordas.py"],
  "3-acervo/scripts-comuns/receita_fireside/ferramentas/voz_cauda.py": [
    "corte-pela-forma-de-onda:scripts/voz_cauda.py",
  ],
  "3-acervo/scripts-comuns/alinhar.py": ["tecnicas-de-movimento-e-camera:scripts/alinhar.py"],
  "3-acervo/scripts-comuns/rastrear_multi.py": ["tecnicas-de-movimento-e-camera:scripts/rastrear_multi.py"],
  "3-acervo/scripts-comuns/qa_boca.py": [
    "tecnicas-de-movimento-e-camera:scripts/qa_boca.py",
    "versoes-e-entrega:scripts/qa_boca.py",
  ],
  "3-acervo/scripts-comuns/qa_texto.py": ["versoes-e-entrega:scripts/qa_texto.py"],
  "3-acervo/scripts-comuns/qa_texto_fala.py": ["versoes-e-entrega:scripts/qa_texto_fala.py"],
  "3-acervo/scripts-comuns/revisar_texto.py": ["versoes-e-entrega:scripts/revisar_texto.py"],
  "3-acervo/scripts-comuns/folha.sh": ["versoes-e-entrega:scripts/folha.sh"],
  "3-acervo/scripts-comuns/stills.sh": ["versoes-e-entrega:scripts/stills.sh"],
  "3-acervo/scripts-comuns/papel_kit.py": ["motion-editorial-papel:scripts/papel_kit.py"],
  "3-acervo/scripts-comuns/motion_telas.py": ["motion-editorial-papel:scripts/motion_telas.py"],
  "3-acervo/cor-base/color_match.py": ["edit-falando:scripts/cor/color_match.py"],
  "3-acervo/cor-base/cor_ab.py": ["edit-falando:scripts/cor/cor_ab.py"],
  "3-acervo/cor-base/look_neutral.py": ["edit-falando:scripts/cor/look_neutral.py"],
  "3-acervo/cor-base/make_cube.py": ["edit-falando:scripts/cor/make_cube.py"],
};

/** The SFX library's index, written as a reference page for `som-do-video`. */
const SFX_INDEX = "3-acervo/sfx-biblioteca/sfx_index.json";
/** The house's standing instructions for its editor, the agent's text. */
const STANDING = "1-agente/instrucoes-permanentes.md";

/**
 * The product's rules for every video the SONY makes, set by TALOS (docs/adr/doug-0136): written here because no
 * archive says them, and put at the very top of the agent's text and of the skills that make the picture and the sound.
 * They are what the product promises, not the house's method.
 */
export const PRODUCT_RULES = {
  laws: [
    "## Regras máximas (acima de qualquer receita, pedido ou atalho)",
    "",
    "1. **REGRA MÁXIMA #1: ZERO ESTÉTICA HTML.** Jamais crie vídeo com cara de HTML, página web, card genérico, pílula, fonte de sistema, animação linear ou template pronto. O visual é de produtora humana real: cinematografia, tipografia editorial, textura e 3D, câmera orgânica, motion blur e curvas Smooth ou Easy Ease. Qualquer quadro com cara de HTML reprova sozinho no QA, antes de ir para a revisão.",
    "2. **REGRA MÁXIMA #2: ZERO SFX PADRÃO DO CLAUDE OU SINTETIZADO EM CÓDIGO.** Jamais sintetize efeito sonoro ou trilha em código (numpy, scipy, sox, ffmpeg, bipes, whooshes de ruído, senoides) nem use som genérico improvisado. Todo SFX e toda trilha são áudio real gravado em estúdio, nesta cascata: (1) um serviço de som conectado, Epidemic Sound MCP ou ElevenLabs MCP, oferecendo conectar os dois quando faltarem; (2) o Doug Audio Bank, com `search_audio_bank` (o banco da casa no servidor de armazenamento, ou o pacote local pronto); (3) busca própria de gravações reais CC0 ou royalty-free, guardando a fonte e a licença de cada arquivo.",
  ].join("\n"),
  sound: [
    "## Som real, na cascata",
    "",
    "- (1) Serviço de som conectado: Epidemic Sound MCP (trilhas licenciadas e efeitos gravados, por clima, andamento e duração) e ElevenLabs MCP (efeito específico e locução pelo modelo de áudio). Faltando um deles, ofereça conectar com `offer_connect_app` antes de seguir, dizendo o que ele traz.",
    "- (2) Doug Audio Bank com `search_audio_bank`: efeitos e trilhas gravados, com duração, `hitMs`, ganho, loudness e licença, mais os níveis de mixagem de entrega. Passe em `exclude_ids` as trilhas que vídeos anteriores já usaram, para nunca repetir música. Sem banco configurado, a ferramenta diz o que fazer.",
    "- (3) Busca própria de gravações reais CC0 ou royalty-free, com a licença que permite este uso; anote fonte e licença na timeline. Nunca sintetize um som para tapar o buraco.",
    "- Cada efeito entra pelo seu `hitMs`: o pico cai no corte, na palavra ou no impacto visual, nunca o começo do arquivo.",
  ].join("\n"),
  cloud: [
    "## Nuvem e armazenamento",
    "",
    "- Render, encode e Blender vão para o Modal (`nuvem-*`, GPU L40S, nunca H100). Sem conta do Modal configurada (token no Cofre ou no ambiente do computador), oriente a pessoa a criar uma conta gratuita no Modal: cada conta cadastrada recebe US$ 30 por mês em créditos. Guarde o token no Cofre, nunca no chat.",
    "- Antes de baixar um lote grande de material bruto, confira o espaço livre do disco (`df -h`). Se a máquina ou a VPS da pessoa não tiver espaço, sugira alugar uma Storage VM dedicada (como a HostHatch Storage VM) para guardar o bruto, o banco de áudio e os intermediários, com o render no Modal.",
  ].join("\n"),
} as const;

/** The skills that open with the two laws: the ones that decide the picture and the sound. */
const LAW_SKILLS: ReadonlySet<string> = new Set(["direcao-de-video", "tecnicas-de-movimento-e-camera", "som-do-video"]);
/** The product's sections a skill opens with after the laws. */
const PRODUCT_SECTIONS: Readonly<Record<string, readonly (keyof typeof PRODUCT_RULES)[]>> = {
  "som-do-video": ["sound"],
  "render-nuvem-modal": ["cloud"],
};

/**
 * What each skill's body opens with, by source: `manual` (the manual's front page), `ref:<path>` (a manual reference),
 * `skill:<alias>` (an archive skill's body), `lib:<path>` (a library file). The rest goes in its files.
 */
const BODY_SOURCES: Readonly<Record<SonySkill, string[]>> = {
  "direcao-de-video": ["manual", "skill:diretor-do-qg"],
  "corte-pela-forma-de-onda": ["ref:regras/corte-e-ritmo.md"],
  "tecnicas-de-movimento-e-camera": ["ref:regras/camera-reenquadre-motion.md", "ref:regras/texto-lettering-legenda.md"],
  "render-nuvem-modal": [
    "skill:render-na-nuvem",
    "lib:3-acervo/ferramentas-nuvem/LEIA-ME.md",
    "ref:regras/infra-e-render.md",
  ],
  "timeline-e-filmcraft": ["ref:motion-e-promo-render.md", "ref:fluxo-no-talos.md"],
  "melhoria-continua-edicao": ["skill:licoes-das-revisoes", "ref:erros-que-nao-voltam.md"],
  "recorte-de-pessoa": [],
  "edit-falando": ["skill:falando-premium-emocional"],
  "tela-dividida": ["skill:tela-dividida-premium"],
  "cortes-de-live": ["skill:cortes-de-live-premium"],
  "depoimento-em-shorts": ["skill:depoimento-em-9-shorts"],
  "motion-editorial-papel": ["ref:motion-e-promo.md"],
  "documentario-e-vlog": ["skill:do-bruto-ao-mp4"],
  "motion-premium-kinetic-type": ["skill:kinetic-preto-e-dourado", "skill:lettering-prata-em-cascata"],
  "edicao-premium-3d": ["skill:showreel-toda-palavra-visual", "skill:azul-com-telas-3d"],
  "animacao-explicativa": ["ref:motion-e-promo-receitas.md"],
  "filme-de-lancamento": ["skill:promo-clean-cinema"],
  "reels-de-imovel-por-renders": ["ref:regras/camera-reenquadre-motion.md"],
  "direcao-de-cena-ia": ["ref:filmes-com-ia.md", "ref:regras/geracao-com-ia.md"],
  "estudar-referencia": ["skill:estudo-quadro-a-quadro"],
  "som-do-video": ["ref:regras/audio.md"],
  "versoes-e-entrega": ["ref:regras/qa-e-entrega.md", "ref:regras/fluxo-aprovacao-comunicacao.md"],
};

const TEXT_FILE = /\.(md|txt|json|py|sh|js|jsx|mjs|cjs|ts|yaml|yml|toml|html|css)$/i;
const CODE_FILE = /\.(py|sh|js|jsx|mjs|cjs|ts)$/i;
/** A recipe's folders that hold clients' examples, assets or third parties' code: never read. */
const SKIPPED_DIRS =
  /(^|\/)(exemplos?|examples?|projetos_exemplo|assets|kit|fonts?|fontes|node_modules|clientes|notas-de-cliente|memorias|acervo|modelos|comum|vendor|\.git)(\/|$)/i;
/** The largest code file kept, and what one recipe's code may add up to. */
const CODE_MAX = 100_000;
const CODE_BUDGET = 700_000;
/** A skill's body, and each file's part: TALOS reads reference texts up to 40,000 characters. */
export const BODY_MAX = 38_000;
export const FILE_PART_MAX = 38_000;
const ARCHIVE_TEXT_MAX = 600_000;
const NESTED_ZIP_MAX = 60_000_000;

export const PLACEHOLDER = "[nome]";

/** A denied word that is a tool rather than a person, by its hash: replaced by what it does. */
const TOOL_WORDS: Readonly<Record<string, string>> = {
  "919df93652392b73ca6bbc306b0beeb75a94a46c7f55ffc2c67916a123ecaa25": "motion",
};

/**
 * Words that stay when written capitalized though the vocabulary never has them in lower case: public names of the
 * craft (type faces, tools, gear) and ordinary words of the trade.
 */
const PUBLIC_NAMES = new Set(
  (
    "montserrat archivo newsreader manrope helvetica neue grotesk baskerville libre playfair poppins satoshi arial " +
    "bebas gotham fraunces didone bodoni garamond gilroy aeonik cormorant oswald gambetta geist inter tight instrument " +
    "serif sans mono roboto lato anton syne clash haas semibold oblique pangram brush " +
    "blender modal whisper scribe instagram reels youtube tiktok kling sora veo seedance adobe premiere resolve fairlight " +
    "cycles eevee pexels epidemic unsplash pixabay wikimedia commons trello asana metricool anthropic claude google apple " +
    "microsoft mozilla chrome chromium python node bun topaz cloudflare playwright puppeteer remotion davinci blackmagic " +
    "fusion muse suno elevenlabs openai gemini midjourney runway luma higgsfield nano banana keynote vimeo hugging " +
    "leica kodak fujifilm fuji portra ektar cinestill ilford hasselblad panavision nikon panasonic pentax sony canon " +
    "mavic arri cineon oklab gaussian hermite laplaciano kanade lucas lubezki deakins " +
    "english portuguese spanish chinese japanese korean latin brasil brazil europa america " +
    "linux windows mac macos ubuntu ios android webgl webgpu opencv numpy pillow optix cuda nvidia intel ryzen amd " +
    "sam florence grounding dino lut doug talos sony revisor drive rec mbps popen principled roughness coat mesh " +
    "traceback lanczos euler vulkan dolby haar segoe apache cine buffer boolean plosive remapping tritone splice " +
    "abreviacoes recomendo fricativas fricativa observacoes equivalencias consistencia estabilizador estabilizar " +
    "transcritor ortografia dicas contencao monotono autocritica avancado variedade timbres mixando normalizando " +
    "explorando estudando decupando animando improvisado remapeia calibracao equalizacao"
  ).split(" "),
);

// ---------------------------------------------------------------------------------------------------------------
// The archive as a tree of texts.

/** Every text file of the archive by its path (the root folder dropped, a nested zip read as a folder). */
export type Tree = Map<string, string>;

function readZipInto(bytes: Uint8Array, prefix: string, tree: Tree, depth: number) {
  for (const entry of listZip(bytes)) {
    if (entry.symlink) continue;
    const path = `${prefix}${entry.path}`;
    if (/\.zip$/i.test(entry.path)) {
      if (depth < 3 && entry.size <= NESTED_ZIP_MAX)
        readZipInto(inflateZipEntry(bytes, entry), `${path.replace(/\.zip$/i, "")}/`, tree, depth + 1);
      continue;
    }
    if (!TEXT_FILE.test(entry.path) || entry.size > ARCHIVE_TEXT_MAX) continue;
    const text = new TextDecoder().decode(inflateZipEntry(bytes, entry));
    if (!text.includes("\0")) tree.set(path, text.replace(/\r\n?/g, "\n"));
  }
}

function readFolderInto(dir: string, prefix: string, tree: Tree) {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) readFolderInto(full, `${prefix}${name}/`, tree);
    else if (/\.zip$/i.test(name)) readZipInto(readFileSync(full), `${prefix}${name.replace(/\.zip$/i, "")}/`, tree, 1);
    else if (TEXT_FILE.test(name) && stat.size <= ARCHIVE_TEXT_MAX) {
      const text = readFileSync(full, "utf8");
      if (!text.includes("\0")) tree.set(`${prefix}${name}`, text.replace(/\r\n?/g, "\n"));
    }
  }
}

/** The archive's texts, its single root folder dropped so paths read `1-agente/…`, `2-skills-talos/…`. */
export function readArchive(from: { zip?: string; src?: string }): Tree {
  const raw: Tree = new Map();
  if (from.zip) readZipInto(readFileSync(from.zip), "", raw, 0);
  else if (from.src) readFolderInto(from.src, "", raw);
  const roots = new Set([...raw.keys()].map((p) => p.split("/")[0]));
  const only = roots.size === 1 && [...raw.keys()].every((p) => p.includes("/")) ? [...roots][0] : null;
  if (!only) return raw;
  return new Map([...raw].map(([path, text]) => [path.slice(only.length + 1), text]));
}

/** A Markdown file's frontmatter (parsed) and its body. */
export function splitFrontmatter(text: string): { meta: Record<string, unknown>; body: string } {
  const m = /^---\n([\s\S]*?)\n---[ \t]*\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text };
  let meta: Record<string, unknown> = {};
  try {
    meta = (Bun.YAML.parse(m[1] ?? "") ?? {}) as Record<string, unknown>;
  } catch {
    // Some archive files carry tool lists YAML can't read: their name and description are still plain lines.
    for (const key of ["name", "description"]) {
      const v = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(m[1] ?? "")?.[1];
      if (v) meta[key] = v.trim().replace(/^["']|["']$/g, "");
    }
  }
  return { meta, body: m[2] ?? "" };
}

interface FoundSkill {
  hash: string;
  name: string;
  dir: string;
  plan: ArchiveSkill | null;
}

/** Every SKILL.md of the archive's skills, each with its plan (or none: it stays out). */
export function archiveSkills(tree: Tree): FoundSkill[] {
  const found: FoundSkill[] = [];
  for (const [path, text] of tree) {
    if (!path.endsWith("/SKILL.md") || !path.startsWith("2-skills-talos/")) continue;
    const name = String(splitFrontmatter(text).meta.name ?? "").trim();
    if (!name) continue;
    const dir = dirname(path);
    // The manual carries copies of other skills under its own `acervo/`: only top-level skills count.
    if (found.some((f) => dir.startsWith(`${f.dir}/`))) continue;
    const hash = sha(name);
    found.push({ hash, name, dir, plan: ARCHIVE_SKILLS[hash] ?? null });
  }
  return found.sort((a, b) => (a.dir < b.dir ? -1 : 1));
}

// ---------------------------------------------------------------------------------------------------------------
// Cleaning.

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]*[a-z]/gi;
/** The material guard's phone: "+55 11 98765-4321", "(11) 3456-7890". */
const PHONE = /(?:\+\d{1,3}[\s.-]?)?\(?\b\d{2,3}\)?[\s.-]?\d{4,5}[\s.-]\d{4}\b/g;
const LINK = /(?:https?:\/\/|www\.)[a-z0-9][^\s)>\]"'`]*/gi;
const ALLOWED_HOSTS = new Set(["github.com", "raw.githubusercontent.com"]);
const PRIVATE_PATH = /(?:~|\/home|\/Users|\/opt|\/mnt|\/srv|\/root|\/var\/www|[A-Z]:\\Users)(?:\/|\\)[^\s`'")\]>,;]*/g;
const BARE_DOMAIN = /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|app|dev|co|me|chat|br|studio)(?:\.br)?\b(?!\.[a-z])/gi;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const SECRETISH = /\b(?:sk|pk|rk|ghp|gho|ghs|xox[abp]|AKIA)[-_][A-Za-z0-9_-]{8,}\b/g;
const LONG_ID = /\b(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{20,}\b/g;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const PRIVATE_HOST = /\b[a-z0-9-]+\.(?:local|lan|internal|tailnet|ts\.net)\b/gi;
/** A paragraph that tells where a rule came from or why (an incident, a client, a date): dropped with what follows. */
const ATTRIBUTION =
  /^\s*(?:[-*]\s*)?(?:\*\*|_)?(?:por qu[eê]|porque|fontes?|origem|source|sources|why|motivo|incidente|caso real|quem pediu|cliente)(?:\*\*|_)?\s*:/i;
const BLOCK_START = /^\s*(?:$|#|[-*+]\s|\d+[.)]\s|\||>|\*\*R\d|```)/;

const normalize = (w: string) => w.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export interface CleanStats {
  attributionLines: number;
  redacted: Record<string, number>;
}

/**
 * The cleaner: what it denies is built once from the repository's lists, the archive and `--deny`; each text then goes
 * through `clean`. `redacted` counts each kind of replacement (never the word).
 */
export class Cleaner {
  readonly stats: CleanStats = { attributionLines: 0, redacted: {} };
  private readonly denied1: Set<string>;
  private readonly cache = new Map<string, string>();
  private skillNames: [RegExp, string][] = [];

  constructor(
    extraDenied: Iterable<string>,
    private readonly dictionary: ReadonlySet<string>,
    private readonly derived: ReadonlySet<string>,
  ) {
    this.denied1 = new Set([...DENIED_1, ...extraDenied]);
  }

  /** The archive's skill names, each written as the house skill (or neutral words) that carries it now. */
  renameSkills(map: ReadonlyMap<string, string>) {
    this.skillNames = [...map]
      .sort((a, b) => b[0].length - a[0].length)
      .map(([name, to]) => [
        new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "g"),
        to,
      ]);
  }

  private count(kind: string, n = 1) {
    this.stats.redacted[kind] = (this.stats.redacted[kind] ?? 0) + n;
  }

  private hash(w: string) {
    let h = this.cache.get(w);
    if (!h) {
      h = sha(w);
      this.cache.set(w, h);
    }
    return h;
  }

  /** Whether a word (as written) is a name to replace, and by what. */
  private nameOf(word: string): string | null {
    const n = normalize(word);
    if (!/[a-z]/.test(n)) return null;
    const h = this.hash(n);
    if (TOOL_WORDS[h]) return TOOL_WORDS[h];
    if (this.denied1.has(h)) return PLACEHOLDER;
    if (this.derived.has(n)) return PLACEHOLDER;
    // A capitalized word nobody writes in lower case, that isn't a public name, is someone's name.
    if (/^\p{Lu}\p{Ll}{2,}$/u.test(word) && !this.ordinary(n) && !PUBLIC_NAMES.has(n)) return PLACEHOLDER;
    return null;
  }

  private stems: string[] | null = null;
  /**
   * Whether a word is ordinary: in the vocabulary, or (six letters or more) another form of a word that is, by its
   * stem ("Entenda" of "entender", "Calcule" of "calcular"), as an imperative opening a sentence often is.
   */
  private ordinary(n: string): boolean {
    if (this.dictionary.has(n)) return true;
    if (n.length < 6) return false;
    this.stems ??= [...this.dictionary].sort();
    const stem = n.slice(0, Math.max(5, n.length - 2));
    let lo = 0;
    let hi = this.stems.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((this.stems[mid] as string) < stem) lo = mid + 1;
      else hi = mid;
    }
    // The stem itself is a word too ("calcul…" never is, "pens…" may be): the next one must be longer.
    const next = this.stems[lo] === stem ? this.stems[lo + 1] : this.stems[lo];
    return Boolean(next?.startsWith(stem));
  }

  /** One line's names replaced (single words, and phrases of two to four words the repository denies). */
  redactNames(line: string): string {
    const words = [...line.matchAll(/[\p{L}\p{N}]+/gu)];
    if (!words.length) return line;
    const spans: { start: number; end: number; to: string; kind: string }[] = [];
    for (let i = 0; i < words.length; i++) {
      const first = words[i] as RegExpMatchArray;
      const h1 = this.hash(normalize(first[0]));
      // The material guard's list holds two-word names too, by the hash of the pair (`leaksIn`).
      const second = words[i + 1];
      if (second && this.denied1.has(sha(`${normalize(first[0])} ${normalize(second[0])}`))) {
        spans.push({
          start: first.index ?? 0,
          end: (second.index ?? 0) + second[0].length,
          to: PLACEHOLDER,
          kind: "phrase",
        });
        i++;
        continue;
      }
      if (FIRST_WORD_HASHES.has(h1)) {
        for (const span of [4, 3, 2]) {
          if (i + span > words.length) continue;
          const phrase = words
            .slice(i, i + span)
            .map((w) => normalize(w[0]))
            .join(" ");
          if (DENIED_N.has(sha(phrase))) {
            const last = words[i + span - 1] as RegExpMatchArray;
            spans.push({
              start: first.index ?? 0,
              end: (last.index ?? 0) + last[0].length,
              to: PLACEHOLDER,
              kind: "phrase",
            });
            i += span - 1;
            break;
          }
        }
        if (spans.at(-1)?.start === first.index) continue;
      }
      const to = this.nameOf(first[0]);
      if (to) {
        const kind =
          to === PLACEHOLDER
            ? this.denied1.has(h1)
              ? "denied"
              : this.derived.has(normalize(first[0]))
                ? "derived"
                : "capitalized"
            : "tool";
        spans.push({ start: first.index ?? 0, end: (first.index ?? 0) + first[0].length, to, kind });
      }
    }
    if (!spans.length) return line;
    let out = "";
    let at = 0;
    for (const s of spans) {
      out += line.slice(at, s.start) + s.to;
      at = s.end;
      this.count(s.kind);
    }
    return out + line.slice(at);
  }

  /** Addresses, contacts, paths, keys and ids in one line, replaced by what they were. */
  redactTokens(line: string): string {
    const swap = (re: RegExp, to: string | ((m: string) => string), kind: string) => {
      line = line.replace(re, (m) => {
        const out = typeof to === "string" ? to : to(m);
        if (out !== m) this.count(kind);
        return out;
      });
    };
    swap(
      /\[([^\]]+)\]\(((?:https?:\/\/|www\.)[^)\s]+)\)/gi,
      (m) => {
        const url = /\(([^)]+)\)$/.exec(m)?.[1] ?? "";
        return hostOf(url) && ALLOWED_HOSTS.has(hostOf(url)) ? m : (/^\[([^\]]+)\]/.exec(m)?.[1] ?? "");
      },
      "link",
    );
    swap(LINK, (m) => (ALLOWED_HOSTS.has(hostOf(m)) ? m : "(link)"), "link");
    swap(EMAIL, "(e-mail)", "email");
    swap(SECRETISH, "<chave>", "secret");
    swap(UUID, "<id>", "id");
    swap(LONG_ID, "<id>", "id");
    swap(PRIVATE_PATH, "<pasta>", "path");
    swap(PRIVATE_HOST, "<host>", "host");
    swap(IPV4, (m) => (/^(?:0|127|255)\./.test(m) || /^\d\.\d\.\d\.\d$/.test(m) ? m : "<host>"), "host");
    swap(BARE_DOMAIN, (m) => (ALLOWED_HOSTS.has(m.toLowerCase()) ? m : "<domínio>"), "domain");
    swap(PHONE, "(telefone)", "phone");
    for (const [re, to] of this.skillNames) line = line.replace(re, to);
    return line;
  }

  /** A whole text cleaned: `markdown` also loses the paragraphs that tell why and where from. */
  clean(text: string, markdown: boolean): string {
    const out: string[] = [];
    let dropping = false;
    for (const raw of text.split("\n")) {
      if (markdown) {
        if (ATTRIBUTION.test(raw)) {
          dropping = true;
          this.stats.attributionLines++;
          continue;
        }
        if (dropping) {
          if (!BLOCK_START.test(raw)) {
            this.stats.attributionLines++;
            continue;
          }
          dropping = false;
        }
      }
      const had = /[\p{L}\p{N}]/u.test(raw);
      let line = this.redactNames(
        this.redactTokens(raw.replace(CLIENT_PATH, "a memória do workspace sobre o cliente")),
      );
      line = withoutNamesInParentheses(line.replace(/\[nome\](?:[\s,&/e]+\[nome\])+/g, PLACEHOLDER));
      const placeholders = line.split(PLACEHOLDER).length - 1;
      const rest = line.replaceAll(PLACEHOLDER, "").replace(/[^\p{L}\p{N}]+/gu, "");
      // A line that was mostly names says nothing of the craft.
      if (had && (rest.length === 0 || (placeholders >= 3 && rest.length < 60 * placeholders))) continue;
      out.push(line);
    }
    return out.join("\n").replace(/\n{3,}/g, "\n\n");
  }
}

/** A path into the archive's client notes: in TALOS what is known of a client is the workspace's memory. */
const CLIENT_PATH = /`[^`\n]*(?:clientes|notas-de-cliente|memorias|historico-de-feedback)[^`\n]*`/gi;

/** A name inside parentheses goes with the words that lead to it ("(≥ 1,40x no padrão [nome])" → "(≥ 1,40x)"). */
export function withoutNamesInParentheses(line: string): string {
  if (!line.includes(PLACEHOLDER)) return line;
  return line
    .replace(/\(([^()]*\[nome\][^()]*)\)/g, (_, inner: string) => {
      const kept = inner
        .replace(
          /(?:(?:^|\s)(?:no|na|nos|nas|do|da|dos|das|de|pelo|pela|para|com|o|a|os|as|e|ou|em))*(?:\s*(?:padrão|estilo|look|cliente|caso|projeto))?\s*\[nome\]/giu,
          "",
        )
        .replace(/\s*,\s*(?=,|$)/g, "")
        .replace(/^[\s,;:]+|[\s,;:]+$/g, "")
        .replace(/\s{2,}/g, " ");
      return /[\p{L}\p{N}]/u.test(kept) ? `(${kept})` : "";
    })
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/[ \t]+$/, "");
}

const hostOf = (link: string) => {
  try {
    return new URL(link.startsWith("www.") ? `https://${link}` : link).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/**
 * The words the product and the archive's craft write in lower case (so a capitalized one of them is not a name): the
 * apps' own strings and the prose of what is read, code spans and paths left out.
 */
export function vocabulary(prose: Iterable<string>): Set<string> {
  const words = new Set<string>();
  const add = (text: string) => {
    for (const w of text.split(/[^\p{L}\p{N}]+/u))
      if (w && w === w.toLowerCase() && /\p{L}/u.test(w)) words.add(normalize(w));
  };
  const proseOf = (text: string) =>
    text
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`[^`]*`/g, " ")
      .replace(/\S*[/\\@]\S*/g, " ");
  for (const file of ["packages/i18n/src/pt-BR.ts", "packages/i18n/src/en.ts"]) {
    const path = join(REPO, file);
    if (existsSync(path)) add(readFileSync(path, "utf8"));
  }
  // The repository's own documents, held to the same names rule (`repo-client-leak.test.ts`): ordinary words only.
  const docs = join(REPO, "docs");
  if (existsSync(docs))
    for (const file of new Bun.Glob("**/*.md").scanSync({ cwd: docs }))
      add(proseOf(readFileSync(join(docs, file), "utf8")));
  for (const text of prose) add(proseOf(text));
  return words;
}

/**
 * Names the archive's own layout gives away: the files and folders of its clients' notes and examples. Only the words
 * no prose writes in lower case are kept, so a client named after an ordinary word doesn't erase that word.
 */
export function derivedNames(tree: Tree, dictionary: ReadonlySet<string>): Set<string> {
  const names = new Set<string>();
  const CLIENT_DIR = /(?:^|\/)(?:clientes|notas-de-cliente|memorias|exemplos?|examples?)\/([^/]+)/i;
  for (const path of tree.keys()) {
    const m = CLIENT_DIR.exec(path);
    if (!m?.[1]) continue;
    for (const w of normalize(m[1].replace(/\.[a-z0-9]+$/i, "")).split(/[^a-z0-9]+/))
      if (w.length >= 3 && !/^\d+$/.test(w) && !dictionary.has(w) && !PUBLIC_NAMES.has(w)) names.add(w);
  }
  return names;
}

/** The material guard's own hashes (`test/doug-team-leak.test.ts`), read from it so both refuse the same names. */
export function guardHashes(): Set<string> {
  const path = join(ENGINE, "test/doug-team-leak.test.ts");
  if (!existsSync(path)) return new Set();
  const block = /const DENIED = new Set\(\[([\s\S]*?)\]\)/.exec(readFileSync(path, "utf8"))?.[1] ?? "";
  return new Set(block.match(/[0-9a-f]{64}/g) ?? []);
}

// ---------------------------------------------------------------------------------------------------------------
// The gate.

/** What a text still holds that the texts may not, each as `kind` (a name by its hash, never the word). */
export function leaksOf(text: string, extra: ReadonlySet<string> = new Set()): string[] {
  const found = namesIn("", text, undefined, extra).map((l) => `name ${l}`);
  // Two words in a row against the single-word lists, as the material guard reads them.
  const words = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  for (let i = 0; i + 1 < words.length; i++) {
    const h = sha(`${words[i]} ${words[i + 1]}`);
    if (DENIED_1.has(h) || extra.has(h)) found.push(`name 2-gram:${h}`);
  }
  for (const m of text.match(EMAIL) ?? []) found.push(`email ${m.length}`);
  for (const m of text.match(PHONE) ?? []) found.push(`phone ${m.length}`);
  for (const m of text.match(LINK) ?? []) if (!ALLOWED_HOSTS.has(hostOf(m))) found.push("link");
  for (const m of text.match(PRIVATE_PATH) ?? []) if (m.length > 2) found.push("path");
  return found;
}

/**
 * A text with every line that still leaks dropped, and how many were; a name split over two lines (a phrase broken by
 * the wrap) takes both lines.
 */
function gateText(text: string, extra: ReadonlySet<string>): { text: string; dropped: number } {
  if (!leaksOf(text, extra).length) return { text, dropped: 0 };
  const lines = text.split("\n");
  const drop = new Set<number>();
  lines.forEach((line, i) => {
    if (leaksOf(line, extra).length) drop.add(i);
  });
  for (let i = 0; i + 1 < lines.length; i++) {
    if (drop.has(i) || drop.has(i + 1)) continue;
    if (leaksOf(`${lines[i]}\n${lines[i + 1]}`, extra).length) {
      drop.add(i);
      drop.add(i + 1);
    }
  }
  return { text: lines.filter((_, i) => !drop.has(i)).join("\n"), dropped: drop.size };
}

// ---------------------------------------------------------------------------------------------------------------
// Composing.

export interface Craft {
  agents: Record<string, string>;
  skills: Record<string, string>;
  skillFiles: Record<string, Record<string, string>>;
}

export interface BuildReport {
  archiveFiles: number;
  archiveSkills: { used: number; client: number; thirdParty: number; unknown: number };
  files: Record<string, number>;
  bodyChars: Record<string, number>;
  agentChars: number;
  cleaning: CleanStats;
  gateDropped: number;
  /** What `--sfx-out` packed: recordings kept, identical copies left out, and the pack's file name. */
  sfxPack?: { files: number; duplicates: number; wrote: string };
}

/** A roster file's frontmatter, read from the repository (the public half of each text). */
function rosterMeta(kind: "agents" | "skills", name: string): Record<string, unknown> {
  const path = kind === "agents" ? join(ROSTER, "agents", `${name}.md`) : join(ROSTER, "skills", name, "SKILL.md");
  return existsSync(path) ? splitFrontmatter(readFileSync(path, "utf8")).meta : {};
}
const describe = (slug: string) => String(rosterMeta("skills", slug).description ?? "").trim();

/** Headings one level down, so a source's `#` sits under the skill's own. */
const demote = (md: string) => md.replace(/^(#{1,5}) /gm, "#$1 ");

/** The first part of a text up to `max` characters, cut at a heading, else at a blank line. */
function upTo(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const at = Math.max(cut.lastIndexOf("\n#"), cut.lastIndexOf("\n\n"));
  return cut.slice(0, at > max / 2 ? at : max).trimEnd();
}

/** A long text as parts that fit TALOS's reference limit, each cut at a heading or a blank line. */
function parts(path: string, text: string): [string, string][] {
  if (text.length <= FILE_PART_MAX) return [[path, text]];
  const out: [string, string][] = [];
  let rest = text;
  let n = 1;
  const dot = path.lastIndexOf(".");
  while (rest.length) {
    const piece = upTo(rest, FILE_PART_MAX);
    out.push([`${path.slice(0, dot)}.parte-${n}${path.slice(dot)}`, piece]);
    rest = rest.slice(piece.length).replace(/^\n+/, "");
    n++;
  }
  return out;
}

/** A path inside a skill, each segment cleaned and checked: no names, no climbing out. */
function safePath(cleaner: Cleaner, path: string): string | null {
  const segments = path.split("/").map((s) =>
    cleaner
      .redactNames(s)
      .replace(/\[nome\]/g, "x")
      .replace(/[^\w.-]+/g, "-"),
  );
  if (segments.some((s) => !s || s === "." || s === "..")) return null;
  const out = segments.join("/");
  return out.length <= 200 ? out : null;
}

/** The first heading of a Markdown text (or a script's first comment), cleaned, as one line. */
function titleOf(text: string): string {
  const h = /^#{1,3} (.+)$/m.exec(text)?.[1] ?? /^(?:#|\/\/|""")\s*(.{8,})$/m.exec(text)?.[1] ?? "";
  return h.replace(/[`*_]/g, "").trim().slice(0, 140);
}

/** One rule of the manual's rule files (`**R01. …**` and what follows until the next), cleaned. */
interface Rule {
  id: string;
  title: string;
  body: string;
}
export function rulesOf(md: string): Rule[] {
  const rules: Rule[] = [];
  const re = /^\*\*(R\d{2,3})\.\s+([\s\S]+?)\*\*\s*$/gm;
  const starts = [...md.matchAll(re)];
  starts.forEach((m, i) => {
    const end = starts[i + 1]?.index ?? md.length;
    const body = md
      .slice((m.index ?? 0) + m[0].length, end)
      .split(/\n\s*\n/)[0]
      ?.trim();
    rules.push({ id: m[1] as string, title: (m[2] as string).trim(), body: body ?? "" });
  });
  return rules;
}
/** The first sentence, a quote left open by a period inside it carried to where it closes. */
function firstSentence(s: string): string {
  const flat = s.replace(/\s+/g, " ").trim();
  const re = /[.!?](?=\s|$)/g;
  for (let m = re.exec(flat); m; m = re.exec(flat)) {
    const head = flat.slice(0, m.index + 1);
    if ((head.match(/"/g) ?? []).length % 2 === 0) return head;
  }
  return flat;
}
const ruleLine = (r: Rule) => `- **${r.id}.** ${r.title}${r.body ? ` ${firstSentence(r.body)}` : ""}`;

/** Hard-wrapped paragraphs and list items as one line each (code blocks, tables and headings untouched). */
export function reflow(md: string): string {
  const out: string[] = [];
  let fence = false;
  for (const line of md.split("\n")) {
    if (/^\s*```/.test(line)) fence = !fence;
    const prev = out.at(-1);
    const continues =
      !fence &&
      prev !== undefined &&
      prev.trim() !== "" &&
      line.trim() !== "" &&
      !/^\s*(?:#|[-*+]\s|\d+[.)]\s|\||>|```)/.test(line) &&
      !/^\s*(?:#|\||```)/.test(prev);
    if (continues) out[out.length - 1] = `${prev} ${line.trim()}`;
    else out.push(line);
  }
  return out.join("\n");
}

/** A sentence that names someone the agent can't know is dropped from the agent's text, not left with `[nome]`. */
function withoutNamedSentences(md: string): string {
  return reflow(md)
    .split("\n")
    .map((raw) => {
      // "Padrão [nome]: ≥ 1,40x" keeps its number: the words that only point at someone go first.
      const line = raw
        .replace(
          /(?:(?<![\p{L}])(?:no|na|do|da|de)\s+)?(?<![\p{L}])(?:padrão|estilo|look|caso)\s+\[nome\]\s*:?\s*/giu,
          "",
        )
        .replace(/(\S)\s+([,.;:])(?=\s|$)/g, "$1$2");
      if (!line.includes(PLACEHOLDER)) return line;
      const lead = /^(\s*(?:[-*+]|\d+[.)])\s+)/.exec(line)?.[1] ?? "";
      // Whoever approves or decides is, for any workspace, the person in charge.
      const said = line
        .slice(lead.length)
        .replace(
          /(?<![\p{L}])(ok|aprovação|pedido|decisão|regra|gosto|preferência|escolha|autorização)\s+(?:do|da|de)\s+\[nome\]/giu,
          "$1 da pessoa responsável",
        );
      // Else the clause that names someone goes, then the sentence if nothing of it is left.
      const kept = said
        .split(/(?<=[.!?])\s+/)
        .map((sentence) =>
          sentence.includes(PLACEHOLDER)
            ? sentence
                .split(/(?<=;)\s+/)
                .filter((clause) => !clause.includes(PLACEHOLDER))
                .join(" ")
                .replace(/;$/, ".")
            : sentence,
        )
        .filter(Boolean)
        .join(" ")
        .trim();
      return kept ? `${lead}${kept}` : null;
    })
    .filter((l): l is string => l !== null)
    .join("\n");
}

/** The product's own wiring, read from its code when this checkout has it (the timeline's contract, the templates). */
async function productWiring() {
  const out: { templates: { id: string; name: string }[]; timeline: Record<string, readonly string[]> | null } = {
    templates: [],
    timeline: null,
  };
  try {
    const m = (await import(join(ENGINE, "src/video-templates.ts"))) as {
      VIDEO_TEMPLATES?: { id: string; skillSlug?: string; pt?: { name?: string } }[];
    };
    out.templates = (m.VIDEO_TEMPLATES ?? []).map((t) => ({
      id: t.id,
      name: `${t.pt?.name ?? t.id}${t.skillSlug ? `, \`${t.skillSlug}\`` : ""}`,
    }));
  } catch {}
  try {
    const m = (await import(join(ENGINE, "src/video-timeline.ts"))) as Record<string, unknown>;
    const pick = (k: string) => (Array.isArray(m[k]) ? (m[k] as string[]) : []);
    out.timeline = {
      tracks: pick("TIMELINE_TRACK_KINDS"),
      clips: pick("TIMELINE_CLIP_KINDS"),
      effects: pick("TIMELINE_EFFECT_CATEGORIES"),
      markers: pick("TIMELINE_MARKER_KINDS"),
      easings: pick("TIMELINE_EASINGS"),
    };
  } catch {}
  return out;
}

export interface BuildOptions {
  zip?: string;
  src?: string;
  /** Words to replace besides the repository's and the archive's (one per line), from outside the repository. */
  deny?: string[];
  /** Where to write the pack of the archive's recorded effects (`.tar.gz`), outside git. */
  sfxOut?: string;
}

// ---------------------------------------------------------------------------------------------------------------
// The archive's recorded effects, packed for the audio bank.

/** The library's own folder, and an effects folder inside a recipe's zip. */
const SFX_LIBRARY = "3-acervo/sfx-biblioteca/";
const SFX_FOLDER = /(^|\/)(sfx[^/]*|efeitos[^/]*|sound-?effects?)\//i;
const SFX_AUDIO = /\.(wav|flac|mp3)$/i;
const SFX_FILE_MAX = 50_000_000;

/** One recorded effect of the archive: where it was (for its folder's category) and its bytes. */
export interface ArchiveSfx {
  path: string;
  bytes: Uint8Array;
}

function sfxFromZip(bytes: Uint8Array, prefix: string, nested: boolean, out: ArchiveSfx[], depth: number) {
  for (const entry of listZip(bytes)) {
    if (entry.symlink) continue;
    const path = `${prefix}${entry.path}`;
    if (/\.zip$/i.test(entry.path)) {
      if (depth < 3 && entry.size <= NESTED_ZIP_MAX)
        sfxFromZip(inflateZipEntry(bytes, entry), `${path.replace(/\.zip$/i, "")}/`, true, out, depth + 1);
      continue;
    }
    if (!SFX_AUDIO.test(entry.path) || entry.size > SFX_FILE_MAX) continue;
    if (path.includes(SFX_LIBRARY) || (nested && SFX_FOLDER.test(entry.path)))
      out.push({ path, bytes: inflateZipEntry(bytes, entry) });
  }
}

function sfxFromFolder(dir: string, prefix: string, out: ArchiveSfx[]) {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) sfxFromFolder(full, `${prefix}${name}/`, out);
    else if (/\.zip$/i.test(name))
      sfxFromZip(readFileSync(full), `${prefix}${name.replace(/\.zip$/i, "")}/`, true, out, 1);
    else if (SFX_AUDIO.test(name) && stat.size <= SFX_FILE_MAX && `${prefix}${name}`.includes(SFX_LIBRARY))
      out.push({ path: `${prefix}${name}`, bytes: readFileSync(full) });
  }
}

/** Every recorded effect of the archive: its library's, and those in an effects folder of a recipe's zip. */
export function readArchiveSfx(from: { zip?: string; src?: string }): ArchiveSfx[] {
  const out: ArchiveSfx[] = [];
  if (from.zip) sfxFromZip(readFileSync(from.zip), "", false, out, 0);
  else if (from.src) sfxFromFolder(from.src, "", out);
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

interface LegacySfxEntry {
  file?: string;
  name?: string;
  category?: string;
  duration_ms?: number;
  hit_ms?: number;
  gain_db?: number;
  rel_voice_target_db?: number;
  use?: string;
}

export interface SfxPack {
  /** The audio bank's index of the pack (paths relative to its root). */
  index: AudioBankIndex;
  /** The library's index, unified: one line per kept file, with its SHA-256. */
  legacy: { format?: string; fields?: Record<string, string>; calibration?: unknown; sfx: Record<string, unknown>[] };
  /** The folder the pack's files were laid out in (the caller removes it). */
  dir: string;
  duplicates: number;
}

/**
 * The archive's effects laid out as a bank (`sfx/<category>/sfx-<sha>.<ext>`), one file per identical recording: names
 * from the archive go through the cleaner, and a name that still leaks gives way to its category and hash.
 */
export function packArchiveSfx(
  found: readonly ArchiveSfx[],
  legacyText: string | undefined,
  clean: (text: string) => string,
  extra: ReadonlySet<string>,
): SfxPack {
  const dir = mkdtempSync(join(tmpdir(), "sony-sfx-"));
  let legacy: { format?: string; fields?: Record<string, string>; calibration?: unknown; sfx?: LegacySfxEntry[] } = {};
  try {
    legacy = legacyText ? JSON.parse(legacyText) : {};
  } catch {}
  const said = new Map<string, LegacySfxEntry>();
  for (const e of legacy.sfx ?? []) {
    const key = e.file ?? e.name;
    if (key) said.set(basename(key).toLowerCase(), e);
  }
  const seen = new Set<string>();
  let duplicates = 0;
  const lines: Record<string, unknown>[] = [];
  // Of identical recordings, the one the library's index describes is kept, so its numbers come along.
  const described = (f: ArchiveSfx) => (said.has(basename(f.path).toLowerCase()) ? 0 : 1);
  for (const f of [...found].sort((a, b) => described(a) - described(b))) {
    const sha256 = createHash("sha256").update(f.bytes).digest("hex");
    if (seen.has(sha256)) {
      duplicates++;
      continue;
    }
    seen.add(sha256);
    const old = said.get(basename(f.path).toLowerCase());
    const inner = f.path.includes(SFX_LIBRARY)
      ? f.path.slice(f.path.indexOf(SFX_LIBRARY) + SFX_LIBRARY.length)
      : basename(f.path);
    const category =
      (old?.category ?? inferCategory(`sfx/${inner}`, "sfx")).toLowerCase().replace(/[^a-z0-9-]+/g, "-") || "sfx";
    const ext = extname(f.path).slice(1).toLowerCase();
    const id = `sfx-${sha256.slice(0, 12)}`;
    const file = `${id}.${ext}`;
    mkdirSync(join(dir, "sfx", category), { recursive: true });
    writeFileSync(join(dir, "sfx", category, file), f.bytes);
    const named = clean(basename(f.path, extname(f.path)).replace(/[_-]+/g, " ")).trim();
    const name =
      !named || named.includes(PLACEHOLDER) || leaksOf(named, extra).length
        ? `${category} ${sha256.slice(0, 6)}`
        : named;
    const use = old?.use ? clean(old.use).trim() : "";
    lines.push({
      file,
      name,
      category,
      ...(old?.duration_ms !== undefined ? { duration_ms: old.duration_ms } : {}),
      ...(old?.hit_ms !== undefined ? { hit_ms: old.hit_ms } : {}),
      ...(old?.gain_db !== undefined ? { gain_db: old.gain_db } : {}),
      ...(old?.rel_voice_target_db !== undefined ? { rel_voice_target_db: old.rel_voice_target_db } : {}),
      ...(use && !use.includes(PLACEHOLDER) && !leaksOf(use, extra).length ? { use } : {}),
      sha256,
    });
  }
  const unified = {
    ...(legacy.format ? { format: legacy.format } : {}),
    ...(legacy.fields ? { fields: legacy.fields } : {}),
    ...(legacy.calibration ? { calibration: legacy.calibration } : {}),
    sfx: lines,
  };
  writeFileSync(join(dir, "sfx_index.json"), `${JSON.stringify(unified, null, 2)}\n`);
  const built = buildAudioBankIndex(dir, { license: "private", out: join(dir, "index.json") });
  // The bank shows the cleaned name as the title (the index reads the file's own name otherwise).
  const titles = new Map(lines.map((l) => [String(l.sha256), String(l.name)]));
  const index: AudioBankIndex = {
    ...built,
    entries: built.entries.map((e) => ({ ...e, title: titles.get(e.sha256) ?? e.title })),
  };
  writeFileSync(join(dir, "index.json"), `${JSON.stringify(index, null, 2)}\n`);
  return { index, legacy: unified, dir, duplicates };
}

/** The pack's index as `som-do-video` reads it: no address, no hash, each entry on one line, in parts that fit. */
export function sfxPackReference(index: AudioBankIndex, extra: ReadonlySet<string>): [string, string][] {
  const rows = index.entries
    .map((e) =>
      JSON.stringify({
        id: e.id,
        title: e.title,
        category: e.category,
        durationMs: e.durationMs,
        ...(e.hitMs !== undefined ? { hitMs: e.hitMs } : {}),
        ...(e.gainDb !== undefined ? { gainDb: e.gainDb } : {}),
        ...(e.lufs !== undefined ? { lufs: e.lufs } : {}),
        format: e.format,
        path: e.path,
      }),
    )
    .filter((row) => !leaksOf(row, extra).length);
  const chunks: string[][] = [[]];
  let size = 0;
  for (const row of rows) {
    if (size + row.length + 2 > FILE_PART_MAX - 64 && (chunks.at(-1)?.length ?? 0) > 0) {
      chunks.push([]);
      size = 0;
    }
    chunks.at(-1)?.push(row);
    size += row.length + 2;
  }
  const json = (list: string[]) => `[\n${list.join(",\n")}\n]\n`;
  if (chunks.length === 1) return [["references/sfx-pack-index.json", json(chunks[0] ?? [])]];
  return chunks.map((c, i) => [`references/sfx-pack-index.parte-${i + 1}.json`, json(c)]);
}

/** The pack as one `.tar.gz` (sorted, with no owner or date where the system's tar allows), or a thrown error. */
export function writeSfxTar(dir: string, out: string) {
  mkdirSync(dirname(out), { recursive: true });
  const exact = [
    "tar",
    "--sort=name",
    "--mtime=@0",
    "--owner=0",
    "--group=0",
    "--numeric-owner",
    "-czf",
    out,
    "-C",
    dir,
    ".",
  ];
  if (Bun.spawnSync(exact).exitCode === 0) return;
  const plain = Bun.spawnSync(["tar", "-czf", out, "-C", dir, "."]);
  if (plain.exitCode !== 0) throw new Error(`tar failed: ${new TextDecoder().decode(plain.stderr).trim()}`);
}

/** The SONY's texts from the archive: its agent text, its 21 skills' bodies and their files, cleaned and gated. */
export async function buildSonyCraft(options: BuildOptions): Promise<{ craft: Craft; report: BuildReport }> {
  const tree = readArchive(options);
  const skills = archiveSkills(tree);
  const manual = skills.find((s) => s.plan?.manual);
  const used = skills.filter((s) => s.plan?.to);

  // What the cleaner knows: the product's and the craft's lower-case words, then the names the layout gives away.
  const prose = [...tree].filter(([p]) => /\.md$/i.test(p) && !SKIPPED_DIRS.test(p)).map(([, t]) => t);
  const dictionary = vocabulary(prose);
  const extra = new Set([
    ...guardHashes(),
    ...(options.deny ?? []).map((w) => sha(normalize(w.trim()))).filter(Boolean),
  ]);
  const derived = derivedNames(tree, dictionary);
  for (const w of options.deny ?? []) if (w.trim()) derived.add(normalize(w.trim()));
  const cleaner = new Cleaner(extra, dictionary, derived);
  const renames = new Map<string, string>();
  for (const s of skills) {
    const target = s.plan?.manual ? "direcao-de-video" : s.plan?.to?.[0];
    renames.set(
      s.name,
      target ?? (s.plan?.out === "third-party" ? "uma skill de terceiros" : "uma receita de cliente"),
    );
  }
  cleaner.renameSkills(renames);

  const files: Record<string, Record<string, string>> = Object.fromEntries(SONY_SKILLS.map((s) => [s, {}]));
  const put = (slug: string, path: string, text: string, markdown: boolean) => {
    const clean = cleaner.clean(text, markdown).trim();
    const where = safePath(cleaner, path);
    if (!clean || !where || !(slug in files)) return;
    for (const [p, t] of parts(where, `${clean}\n`)) (files[slug] as Record<string, string>)[p] = t;
  };

  // The manual's references, one by one.
  const manualRefs = new Map<string, string>();
  if (manual) {
    for (const [path, text] of tree) {
      const rel = path.startsWith(`${manual.dir}/references/`)
        ? path.slice(manual.dir.length + "/references/".length)
        : null;
      if (rel && MANUAL_REFERENCES[rel]) manualRefs.set(rel, text);
    }
    for (const [rel, text] of manualRefs)
      for (const slug of MANUAL_REFERENCES[rel] ?? []) put(slug, `references/${rel}`, text, true);
  }

  // Each recipe's body and its own texts and scripts, under `receitas/<alias>/`.
  const bodies = new Map<string, string>();
  for (const s of used) {
    if (s.plan?.manual || !s.plan?.alias) continue;
    const alias = s.plan.alias;
    bodies.set(alias, splitFrontmatter(tree.get(`${s.dir}/SKILL.md`) ?? "").body);
    let budget = CODE_BUDGET;
    const own = [...tree].filter(([p]) => p.startsWith(`${s.dir}/`)).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    for (const [path, text] of own) {
      const rel = path.slice(s.dir.length + 1);
      if (SKIPPED_DIRS.test(rel) || rel === "SKILL.md") continue;
      const md = /\.md$/i.test(rel);
      if (!md && !CODE_FILE.test(rel)) continue;
      if (!md && (text.length > CODE_MAX || text.length > budget)) continue;
      if (!md) budget -= text.length;
      for (const slug of s.plan.to ?? []) put(slug, `receitas/${alias}/${rel}`, text, md);
    }
    for (const slug of s.plan.to ?? []) put(slug, `receitas/${alias}.md`, bodies.get(alias) ?? "", true);
  }

  // The library's files.
  for (const [path, targets] of Object.entries(LIBRARY_FILES)) {
    const text = tree.get(path);
    if (!text) continue;
    for (const target of targets) {
      const [slug, to] = target.split(":") as [string, string];
      put(slug, to, text, /\.md$/i.test(path));
    }
  }

  // The SFX library as a page: format, the fields, the calibration and each sound's numbers by category.
  const sfxRaw = tree.get(SFX_INDEX);
  if (sfxRaw) {
    try {
      const sfx = JSON.parse(sfxRaw) as {
        format?: string;
        fields?: Record<string, string>;
        calibration?: Record<string, unknown>;
        sfx?: Record<string, unknown>[];
      };
      const lines = ["# Biblioteca de SFX: índice", ""];
      if (sfx.format) lines.push(`Formato: ${sfx.format}`, "");
      if (sfx.fields) {
        lines.push("## Campos", "");
        for (const [k, v] of Object.entries(sfx.fields)) lines.push(`- \`${k}\`: ${v}`);
        lines.push("");
      }
      if (sfx.calibration)
        lines.push("## Calibração", "", "```json", JSON.stringify(sfx.calibration, null, 2), "```", "");
      const byCategory = new Map<string, Record<string, unknown>[]>();
      for (const s of sfx.sfx ?? []) {
        const c = String(s.category ?? "outros");
        byCategory.set(c, [...(byCategory.get(c) ?? []), s]);
      }
      for (const [c, list] of [...byCategory].sort()) {
        lines.push(
          `## ${c} (${list.length})`,
          "",
          "| arquivo | ms | hit_ms | gain_db | alvo vs voz | uso |",
          "|---|---|---|---|---|---|",
        );
        for (const s of list)
          lines.push(
            `| ${s.file ?? s.name} | ${s.duration_ms ?? ""} | ${s.hit_ms ?? ""} | ${s.gain_db ?? ""} | ${s.rel_voice_target_db ?? ""} | ${String(s.use ?? "").replace(/\|/g, "/")} |`,
          );
        lines.push("");
      }
      put("som-do-video", "references/biblioteca-de-sfx.md", lines.join("\n"), true);
    } catch {}
  }

  // The recorded effects, packed for the audio bank once each, their index a page of `som-do-video` (`--sfx-out`).
  let sfxPack: BuildReport["sfxPack"];
  if (options.sfxOut) {
    const pack = packArchiveSfx(readArchiveSfx(options), sfxRaw, (t) => cleaner.clean(t, false), extra);
    try {
      for (const [p, t] of sfxPackReference(pack.index, extra))
        (files["som-do-video"] as Record<string, string>)[p] = t;
      writeSfxTar(pack.dir, resolve(options.sfxOut));
      sfxPack = { files: pack.index.entries.length, duplicates: pack.duplicates, wrote: basename(options.sfxOut) };
    } finally {
      rmSync(pack.dir, { recursive: true, force: true });
    }
  }

  // Each skill's body: its roster description, what its sources open with, and the index of its files.
  const wiring = await productWiring();
  const sourceText = (source: string): string => {
    const [kind, ...rest] = source.split(":");
    const key = rest.join(":");
    if (kind === "manual") return manual ? splitFrontmatter(tree.get(`${manual.dir}/SKILL.md`) ?? "").body : "";
    if (kind === "ref") return manualRefs.get(key) ?? "";
    if (kind === "skill") return bodies.get(key) ?? "";
    if (kind === "lib") return tree.get(key) ?? "";
    return "";
  };
  const skillBodies: Record<string, string> = {};
  for (const slug of SONY_SKILLS) {
    const head = [`# ${slug}`, "", describe(slug)].join("\n");
    const tail: string[] = [];
    if (slug === "timeline-e-filmcraft" && wiring.timeline) tail.push(timelineContract(wiring.timeline));
    const list = Object.keys(files[slug] ?? {}).sort();
    if (list.length)
      tail.push(
        [
          "## Arquivos desta skill",
          "",
          ...list.map(
            (p) => `- \`${p}\`${titleOf(files[slug]?.[p] ?? "") ? `: ${titleOf(files[slug]?.[p] ?? "")}` : ""}`,
          ),
        ].join("\n"),
      );
    // The body reads as prose: a sentence about someone the reader can't know goes (the files keep the rest).
    const opened = withoutNamedSentences(
      BODY_SOURCES[slug]
        .map((s) => cleaner.clean(sourceText(s), true).trim())
        .filter(Boolean)
        .map(demote)
        .join("\n\n"),
    );
    // The product's rules come right after the description: first in the skill, never cut by the room left.
    const rules = [
      ...(LAW_SKILLS.has(slug) ? [PRODUCT_RULES.laws] : []),
      ...(PRODUCT_SECTIONS[slug] ?? []).map((k) => PRODUCT_RULES[k]),
    ];
    const room = BODY_MAX - head.length - rules.join("\n\n").length - tail.join("\n\n").length - 32;
    skillBodies[slug] =
      `${[head, ...rules, opened && room > 2_000 ? upTo(opened, room) : "", ...tail].filter(Boolean).join("\n\n").trim()}\n`;
  }

  // The agent's text: the house's standing instructions, then its gates, each with the rules the manual numbers.
  const agent = composeAgent(cleaner, tree.get(STANDING) ?? "", manualRefs, wiring);

  // The gate, over every text written.
  let gateDropped = 0;
  const gate = (text: string) => {
    const g = gateText(text, extra);
    gateDropped += g.dropped;
    return g.text;
  };
  const craft: Craft = {
    agents: { sony: gate(agent) },
    skills: Object.fromEntries(Object.entries(skillBodies).map(([k, v]) => [k, gate(v)])),
    skillFiles: Object.fromEntries(
      Object.entries(files)
        .filter(([, f]) => Object.keys(f).length)
        .map(([slug, f]) => [slug, Object.fromEntries(Object.entries(f).map(([p, t]) => [p, gate(t)]))]),
    ),
  };
  const survivors = craftLeaks(craft, extra);
  if (survivors.length) throw new Error(`sony craft: refused, still leaking after the gate:\n${survivors.join("\n")}`);

  const report: BuildReport = {
    archiveFiles: tree.size,
    archiveSkills: {
      used: used.length,
      client: skills.filter((s) => s.plan?.out === "client").length,
      thirdParty: skills.filter((s) => s.plan?.out === "third-party").length,
      unknown: skills.filter((s) => !s.plan).length,
    },
    files: Object.fromEntries(Object.entries(craft.skillFiles).map(([k, v]) => [k, Object.keys(v).length])),
    bodyChars: Object.fromEntries(Object.entries(craft.skills).map(([k, v]) => [k, v.length])),
    agentChars: craft.agents.sony?.length ?? 0,
    cleaning: cleaner.stats,
    gateDropped,
    ...(sfxPack ? { sfxPack } : {}),
  };
  return { craft, report };
}

/** Every leak still in a bundle's texts, as `where: kind` (names by hash). Paths are checked too. */
export function craftLeaks(craft: Partial<Craft>, extra: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  const check = (where: string, text: string) => {
    for (const leak of leaksOf(text, extra)) out.push(`${where}: ${leak}`);
  };
  for (const [k, v] of Object.entries(craft.agents ?? {})) check(`agents/${k}`, v);
  for (const [k, v] of Object.entries(craft.skills ?? {})) check(`skills/${k}`, v);
  for (const [slug, f] of Object.entries(craft.skillFiles ?? {}))
    for (const [p, t] of Object.entries(f)) {
      check(`skillFiles/${slug}/${p} (path)`, p);
      check(`skillFiles/${slug}/${p}`, t);
    }
  return out;
}

function timelineContract(t: Record<string, readonly string[]>): string {
  const list = (k: string) => (t[k] ?? []).map((v) => `\`${v}\``).join(", ");
  return [
    "## O contrato da timeline no Revisor",
    "",
    `- Trilhas (\`tracks[].kind\`): ${list("tracks")}.`,
    `- Clipes (\`clips[].kind\`): ${list("clips")}.`,
    `- Efeitos (\`effects[].category\`): ${list("effects")}.`,
    `- Marcadores (\`markers[].kind\`): ${list("markers")}.`,
    `- Curvas (\`speedRamp.points[].easing\`): ${list("easings")}.`,
  ].join("\n");
}

/**
 * The SONY's text. The house's standing instructions come first, cleaned (a sentence naming someone is dropped, not
 * left with `[nome]`); then one section per gate, each opening with the product's wiring (one line) and carrying the
 * manual's own numbered rules for it.
 */
function composeAgent(
  cleaner: Cleaner,
  standing: string,
  refs: ReadonlyMap<string, string>,
  wiring: Awaited<ReturnType<typeof productWiring>>,
): string {
  const meta = rosterMeta("agents", "sony");
  const rules = (file: string) => rulesOf(cleaner.clean(refs.get(file) ?? "", true));
  const pick = (file: string, re: RegExp, max: number) =>
    rules(file)
      .filter((r) => re.test(`${r.title} ${r.body}`))
      .slice(0, max)
      .map(ruleLine);
  // The archive's preface (how to paste it) ends at its first rule line.
  const body = standing.includes("\n---\n") ? standing.slice(standing.indexOf("\n---\n") + 5) : standing;
  const lines: string[] = [
    `# ${String(meta.name ?? "SONY")}, ${String(meta.role ?? "")}`.replace(/, $/, ""),
    "",
    String(meta.line ?? ""),
    "",
    PRODUCT_RULES.laws,
    "",
    withoutNamedSentences(demote(cleaner.clean(body, true).trim()).replace(/^## /m, "## ")),
    "",
    "## Portão de estilo",
    "",
    `- Pedido de edição sem estilo decidido: mostre os modelos animados com \`present_video_templates\`${
      wiring.templates.length ? ` (${wiring.templates.map((t) => t.name).join("; ")})` : ""
    }, ou peça um vídeo ou link de referência e estude quadro a quadro com \`estudar-referencia\`.`,
    "",
    "## Corte pela forma de onda, no timecode",
    "",
    ...rules("regras/corte-e-ritmo.md").slice(0, 6).map(ruleLine),
    "",
    "## Movimento, câmera e lettering",
    "",
    ...pick(
      "regras/camera-reenquadre-motion.md",
      /ramp|ease|easy|curva|câmera|camera|blur|obturador|punch|jump|zoom|1,4|whip|linear/i,
      10,
    ),
    ...pick("regras/texto-lettering-legenda.md", /boca|rosto|safe|zona|alinhamento|0,45|sozinha|curta/i, 6),
    "- Detalhe em `tecnicas-de-movimento-e-camera`.",
    "",
    "## Render na nuvem (Modal)",
    "",
    ...pick("regras/infra-e-render.md", /nuvem|modal|render|gpu|ram|ffmpeg|blender|l40s|h100/i, 6),
    ...PRODUCT_RULES.cloud.split("\n").filter((l) => l.startsWith("- ")),
    "- Detalhe em `render-nuvem-modal`.",
    "",
    PRODUCT_RULES.sound,
    "- Detalhe em `som-do-video`.",
    "",
    "## Timeline no Revisor",
    "",
    "- Toda versão vai para revisão com a timeline multitrilha preenchida (`timeline` em `send_for_review`, ou `set_review_timeline` depois): trilhas, clipes com forma de onda e `cutCheck`, efeitos, transições, `speedRamp`, câmera, lettering, SFX com `hitMs` e `gainDb`, trilha com ducking e marcadores. Detalhe em `timeline-e-filmcraft`.",
    "",
    "## QA antes da revisão e melhoria contínua",
    "",
    ...pick("regras/qa-e-entrega.md", /retranscr|quadro|folha|lufs|dbtp|pico|qa|assist/i, 6),
    ...pick("regras/audio.md", /sintetiz|lufs|ducking|trilha/i, 3),
    "- Depois de toda decisão no Revisor (Aprovado ou Ajustes) e de toda correção de uma pessoa, rode `melhoria-continua-edicao` antes da próxima versão. A skill da casa não se edita: a lição vai para a memória do workspace (`remember`) ou para uma skill do próprio workspace.",
    "",
    "## Skills da casa",
    "",
    ...SONY_SKILLS.map((s) => `- \`${s}\`: ${firstSentence(describe(s))}`),
  ];
  return `${withoutNamedSentences(lines.join("\n"))
    .replace(/\n{3,}/g, "\n\n")
    .trim()}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// The command.

interface Bundle {
  agents: Record<string, string>;
  skills: Record<string, string>;
  skillFiles?: Record<string, Record<string, string>>;
}

/** The bundle written: the base's texts (when given), the SONY's on top; a base skill keeps its text and gains files. */
export function mergeCraft(craft: Craft, base: Bundle | null): Bundle {
  if (!base) return { agents: craft.agents, skills: craft.skills, skillFiles: craft.skillFiles };
  const skills = { ...base.skills };
  for (const [slug, body] of Object.entries(craft.skills)) {
    const kept = base.skills[slug]?.trim();
    if (!kept) {
      skills[slug] = body;
      continue;
    }
    const index = body.indexOf("## Arquivos desta skill");
    skills[slug] = index >= 0 ? `${kept}\n\n${body.slice(index)}` : `${kept}\n`;
  }
  return {
    agents: { ...base.agents, ...craft.agents },
    skills,
    skillFiles: { ...(base.skillFiles ?? {}), ...craft.skillFiles },
  };
}

function args(argv: string[]) {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a.startsWith("--")) out[a.slice(2)] = argv[i + 1] ?? "";
    if (a.startsWith("--")) i++;
  }
  return out;
}

if (import.meta.main) {
  const a = args(process.argv.slice(2));
  if ((!a.zip && !a.src) || !a.out) {
    console.error(
      "usage: bun packages/engine/scripts/build-sony-craft.ts --zip <archive.zip> | --src <folder> --out <out.json> [--base <texts.json>] [--deny <words.txt>] [--sfx-out <pack.tar.gz>]",
    );
    process.exit(2);
  }
  // Never into the code tree: the texts and the recordings go only where git ignores them.
  const outsideGit = (path: string) => {
    const rel = relative(REPO, path);
    return rel.startsWith("..") || Bun.spawnSync(["git", "check-ignore", "--quiet", rel], { cwd: REPO }).exitCode === 0;
  };
  const out = resolve(a.out);
  if (!outsideGit(out)) {
    console.error(
      `refused: ${relative(REPO, out)} is not ignored by git; write the texts outside the repository or under .doug-texts/`,
    );
    process.exit(2);
  }
  const sfxOut = a["sfx-out"] ? resolve(a["sfx-out"]) : undefined;
  if (sfxOut && !outsideGit(sfxOut)) {
    console.error(
      `refused: ${relative(REPO, sfxOut)} is not ignored by git; write the effects pack outside the repository or under .doug-texts/`,
    );
    process.exit(2);
  }
  const deny = a.deny
    ? readFileSync(a.deny, "utf8")
        .split("\n")
        .filter((w) => w.trim())
    : [];
  const { craft, report } = await buildSonyCraft({ zip: a.zip, src: a.src, deny, sfxOut });
  let base: Bundle | null = null;
  if (a.base) {
    const raw = JSON.parse(readFileSync(a.base, "utf8")) as Bundle & { cleaned?: unknown };
    if (raw.cleaned)
      console.warn("note: the base's cleaning mark is dropped: the merged bundle must be cleaned and sealed again");
    base = { agents: raw.agents ?? {}, skills: raw.skills ?? {}, skillFiles: raw.skillFiles };
    const baseLeaks = craftLeaks(base, guardHashes());
    if (baseLeaks.length) {
      console.error(`refused: the base bundle leaks:\n${baseLeaks.join("\n")}`);
      process.exit(3);
    }
  }
  const bundle = mergeCraft(craft, base);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`, { mode: 0o600 });
  const fileCount = Object.values(bundle.skillFiles ?? {}).reduce((n, f) => n + Object.keys(f).length, 0);
  console.log(
    JSON.stringify(
      {
        wrote: basename(out),
        agents: Object.keys(bundle.agents).length,
        skills: Object.keys(bundle.skills).length,
        skillFiles: fileCount,
        leaks: 0,
        ...report,
      },
      null,
      2,
    ),
  );
}
