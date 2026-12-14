import { cutText } from "./format";
import type { Judge } from "./judge";

/**
 * The first words of an agent (docs/adr/doug-0037-conversation-pace.md): a person who asks for work hears a short line
 * from the agent in about a second, before any context or model call, and its answer then comes as the result itself.
 * A calibrated judge (Jev) decides, beside the run's start; the line is picked from fixed lists by what the message asks
 * (`ackKind`), no model writes it.
 * Small talk ("oi", "valeu", "ok") never gets one: its answer is already quick.
 */

/** The judge's wait: an answer that comes later than this is dropped and the run goes on as before. */
export const QUICK_ACK_TIMEOUT_MS = 1200;
/** The line goes out at this probability that the message asks for work, or more. */
export const QUICK_ACK_THRESHOLD = 0.6;

/** A greeting, thanks, an ok, a laugh or emoji alone: messages whose answer is a line, never work. */
const SMALL_TALK =
  /^(?:oi+|ol[aá]|e a[ií]|eai|opa|bom dia|boa tarde|boa noite|tudo (?:bem|certo|bom)|td bem|blz|beleza|valeu|vlw|obrigad[oa]|obg|brigad[oa]|ok(?:ay)?|okk+|certo|fechado|show|top|perfeito|massa|legal|isso|sim|n[aã]o|entendi|beleza então|hi|hey|hello|thanks?|thank you|thx|cool|great|nice|yes|no|sure|got it|k+|(?:ha|ka|rs|hue)+|👍|🙏|❤️|😂)$/i;

/** No letters or digits at all: emoji, punctuation. */
const NO_WORDS = /^[^\p{L}\p{N}]*$/u;

/**
 * Whether a message is small talk: no work to look for in it, so the run skips the judges that size its work (tools,
 * the "Automático" model) and gets no first line. Files are never small talk.
 */
export function isSmallTalk(body: string, meta?: Record<string, unknown> | null): boolean {
  if (Array.isArray(meta?.artifacts) && meta.artifacts.length > 0) return false;
  // The agent's own mention ("@dev oi") is how the person calls it, not what they say.
  const text = body
    .replace(/@[a-z0-9_-]+/gi, " ")
    .trim()
    .toLowerCase()
    .replace(/[!.?,;~…\s]+$/u, "")
    .replace(/\s+/g, " ");
  if (text.length === 0) return true;
  if (text.length > 40) return false;
  return NO_WORDS.test(text) || SMALL_TALK.test(text);
}

/**
 * Whether the message just before a short reply is an agent's question ("Quer que eu crie os 3 posts?"): a "sim", an
 * "ok" or a "fechado" then is the go-ahead for that work, never small talk, so the run is sized as the work it starts
 * (docs/adr/doug-0052-smart-routing.md, addendum 2026-11-24). `recent` as `recentForJudge` reads it, oldest first.
 */
export function answersAgentQuestion(recent: readonly string[]): boolean {
  const last = recent.at(-1);
  return last?.startsWith("agent:") === true && /[?？¿]/u.test(last);
}

/** A yes or a no: the words that can answer the agent's question. A greeting or a thanks never does. */
const GO_AHEAD =
  /^(?:ok(?:ay)?|okk+|certo|fechado|show|top|perfeito|massa|legal|isso|sim|n[aã]o|beleza|blz|beleza então|entendi|yes|no|sure|got it|k|👍)$/i;

/** Whether small talk is a yes or a no (`GO_AHEAD`), the only kind worth reading the conversation for. */
export function isGoAheadWord(body: string): boolean {
  const text = body
    .replace(/@[a-z0-9_-]+/gi, " ")
    .trim()
    .toLowerCase()
    .replace(/[!.?,;~…\s]+$/u, "")
    .replace(/\s+/g, " ");
  return GO_AHEAD.test(text);
}

/**
 * What a go-ahead is sized by: the agent's proposal it accepts, with the person's word ("sim"), so the judge sizes the
 * work and not the word. `null` when `answersAgentQuestion` doesn't hold.
 */
export function acceptedProposal(message: string, recent: readonly string[]): string | null {
  if (!answersAgentQuestion(recent)) return null;
  const proposal = (recent.at(-1) ?? "").replace(/^agent:\s*/, "");
  return `The person answered "${message.trim()}" to the agent's proposal, so the work is what it proposed: ${proposal}`;
}

/**
 * What a message asks for, read in code from its words, so the first line fits it: "onde eu pego a chave?" hears "Vou
 * ver onde fica isso.", never "Bora, já faço.". Questions that open the message (where, how, give me, tell me, a
 * question word) decide first; otherwise the request's earliest verb does; a "?" left over is a question.
 */
export type AckKind =
  | "where"
  | "how"
  | "question"
  | "bring"
  | "look"
  | "find"
  | "fix"
  | "make"
  | "change"
  | "send"
  | "read"
  | "general";

/** A word or words alone, never a piece of a longer word; letters with accents count as letters. */
const word = (alternatives: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, "iu");
const opening = (alternatives: string) => new RegExp(`^(?:${alternatives})(?![\\p{L}\\p{N}])`, "iu");

/** Greetings, "por favor" and "você pode": words in front of the request, dropped until none is left. */
const LEAD_INS = [
  /^(?:por favor|pfvr?|pf|pls|plz|please|ei|ô|oi|ol[aá]|opa|hey|hi|hello|bom dia|boa tarde|boa noite|ent[aã]o|e a[ií]|eai|cara|mano|amigo|ok|okay|beleza|blz|agora|tamb[eé]m|ah|a[ií]|e|and|so|also)(?:[\s,!.:;-]+|$)/iu,
  /^(?:voc[eê]|vc|tu|you)\s+/iu,
  /^(?:pode|poderia|podia|consegue|conseguiria|daria pra|d[aá] pra|tem como|sabe|saberia|preciso que|quero que|gostaria que|queria que|me ajuda a|me ajude a|can you|could you|would you|will you|can u|i need you to|i want you to)\s+/iu,
];

const WHERE = opening("onde|aonde|d[eê] onde|em que lugar|where");
const HOW = opening("como|how");
/** "Como tá o pedido?" asks how a thing is, not how to do it. */
const HOW_IS =
  /^(?:como|how)\s+(?:t[aá]|est[aá]|est[aã]o|anda|andam|ficou|ficaram|foi|vai|v[aã]o|is|are|was|were|did)(?![\p{L}])/iu;
const EXPLAIN = opening(
  "(?:me )?(?:explica|explique|explicar|ensina|ensine|ensinar)|explain|teach me|walk me through|show me how",
);
const BRING = opening(
  "me (?:manda|mande|mandar|passa|passe|passar|envia|envie|enviar|d[aá]|dar|traz|traga|trazer|mostra|mostre|mostrar|arranja|consegue|consiga)|(?:send|give|get|show|bring) me",
);
const TELL = opening(
  "me (?:diz|diga|dizer|fala|fale|falar|conta|conte|contar|responde|responda|lembra)|tell me|let me know",
);
const QUESTION = opening(
  "qual|quais|quanto|quantos|quantas|quando|quem|por ?qu[eê]|pq|o que|oq|oque|ser[aá]|tem|existe|h[aá]|est[aá]|t[aá]|what|what's|which|when|who|why|is|are|do|does|did|has|have|should|can i|is there",
);

/** The request's verbs; the one that comes first in the message says what it asks. */
const VERBS: readonly (readonly [AckKind, RegExp])[] = [
  [
    "fix",
    word(
      "corrig(?:e|ir)|corrija|consert(?:a|e|ar)|resolv(?:e|a|er)|erros?|bugs?|quebr(?:ou|ado|ada)|trav(?:ou|ado|ada|ando)|ca[ií]u|falh(?:ou|ando|a)|n[aã]o (?:t[aá] |est[aá] )?(?:funciona|funcionando|abre|carrega|entra)|fix|errors?|broken|crash(?:ed|es|ing)?|failing|fails|not working|doesn'?t work|won'?t (?:load|open|work)",
    ),
  ],
  [
    "read",
    word(
      "fa(?:z|zer|ça|ca) (?:um |uma )?(?:resumo|an[aá]lise|leitura)|resum(?:e|a|ir|o)|analis(?:a|e|ar)|compar(?:a|e|ar)|l[eê]|leia|ler|avali(?:a|e|ar)|transcrev(?:e|a|er)|lida|summari[sz]e|analy[sz]e|compare|read|transcribe|go through",
    ),
  ],
  [
    "find",
    word(
      "fa(?:z|zer|ça|ca) (?:uma )?(?:pesquisa|busca)|procur(?:a|e|ar)|busc(?:a|ar)|busque|pesquis(?:a|e|ar)|ach(?:a|e|ar)|encontr(?:a|e|ar)|levant(?:a|e|ar)|descobr(?:e|a|ir)|cad[eê]|find|search|look up|research|dig up|track down",
    ),
  ],
  [
    "send",
    word(
      "mand(?:a|e|ar)|envi(?:a|e|ar)|post(?:a|e|ar)|publi(?:ca|que|car)|agend(?:a|e|ar)|respond(?:e|a|er)|encaminh(?:a|e|ar)|dispar(?:a|e|ar)|compartilh(?:a|e|ar)|lig(?:a|ue|ar) pr[ao]|send|post (?:it|this|that|on|to)|publish|schedule|reply|forward|share",
    ),
  ],
  [
    "change",
    word(
      "mud(?:a|e|ar)|troc(?:a|ar)|troque|alter(?:a|e|ar)|atualiz(?:a|e|ar)|edit(?:a|e|ar)?|ajust(?:a|e|ar)|remov(?:e|a|er)|apag(?:a|ar)|apague|tir(?:a|e|ar)(?! (?:um |uns )?prints?)|adicion(?:a|e|ar)|coloc(?:a|ar)|coloque|p[oõ]e|renome(?:ia|ie|ar)|mov(?:e|a|er)|arrum(?:a|e|ar)|inclu(?:i|a|ir)|exclu(?:i|a|ir)|change|update|rename|remove|delete|add|replace|tweak|adjust",
    ),
  ],
  [
    "make",
    word(
      "cri(?:a|e|ar)|fa(?:z|zer|ça|ca)|mont(?:a|e|ar)|escrev(?:e|a|er)|ger(?:a|e|ar)|prepar(?:a|e|ar)|redij(?:a)|redig(?:e|ir)|desenh(?:a|e|ar)|produz(?:a|ir)?|elabor(?:a|e|ar)|organiz(?:a|e|ar)|planej(?:a|e|ar)|traduz(?:a|ir)?|bol(?:a|e|ar)|configur(?:a|e|ar)|instal(?:a|e|ar)|conect(?:a|e|ar)|integr(?:a|e|ar)|create|make|write|build|draft|generate|prepare|design|plan|translate|set up|configure|install|connect",
    ),
  ],
  [
    "look",
    word(
      "tir(?:a|e|ar) (?:um |uns )?prints?|olh(?:a|e|ar|ada)|checada|conferida|espiada|v[eê]|veja|ver|confer(?:e|a|ir)|verific(?:a|ar)|verifique|chec(?:a|ar)|cheque|revis(?:a|e|ar)|abr(?:e|a|ir)|test(?:a|e|ar)|check|look|review|verify|open|test|see",
    ),
  ],
];

/** What `body` asks for, by its words alone (`AckKind`). */
export function ackKind(body: string): AckKind {
  let text = body
    .replace(/@[a-z0-9_-]+/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+/u, "");
  for (let i = 0; i < 8; i++) {
    const before = text;
    for (const lead of LEAD_INS) text = text.replace(lead, "");
    if (text === before) break;
  }
  if (WHERE.test(text)) return "where";
  if (HOW.test(text)) return HOW_IS.test(text) ? "question" : "how";
  if (EXPLAIN.test(text)) return "how";
  if (BRING.test(text)) return "bring";
  if (TELL.test(text) || QUESTION.test(text)) return "question";
  let first: { kind: AckKind; at: number } | null = null;
  for (const [kind, verb] of VERBS) {
    const at = text.search(verb);
    if (at >= 0 && (first === null || at < first.at)) first = { kind, at };
  }
  if (first) return first.kind;
  return /[?？¿]/u.test(text) ? "question" : "general";
}

/** A picture, as people name one: what an image tool makes. */
const IMAGE_NOUN =
  /^(?:imagem|imagens|img|foto|fotos|fotografia|figura|figurinha|ilustra[cç][aã]o|ilustra[cç][oõ]es|arte|artes|logo|logos|logotipo|logomarca|banner|banners|thumbnail|thumb|capa|capas|desenho|desenhos|wallpaper|avatar|[ií]cone|poster|p[oô]ster|mockup|meme|image|images|picture|pictures|pic|photo|photos|illustration|drawing|artwork|cover|icon|sticker)$/iu;
/** Verbs that are a picture by themselves ("desenha um gato"). */
const IMAGE_VERB = word("desenh(?:a|e|ar)|draw|paint");
/** A make or change verb ("gera", "cria", "edita", "troca"), whose object may be a picture. */
const MAKE_OR_CHANGE = VERBS.filter(([kind]) => kind === "make" || kind === "change").map(([, verb]) => verb);
/** Words between a verb and its object that say nothing of what it is. */
const FILLERS = new Set(
  "pra para pro me mim a o as os um uma uns umas nova novo novas novos outra outro outras outros de do da dos das dessa desse desta deste nessa nesse essa esse esta este minha meu sua seu linda lindo bonita bonito an a the my this that new another some of for me".split(
    " ",
  ),
);

/**
 * Whether a message asks for a picture to be made or changed ("gera uma imagem de…", "cria um logo", "desenha um
 * gato", "troca o fundo dessa foto"), read in code from its words in no time: the conversation shows the picture's
 * wait (`GenCard`) as the agent starts, not once it calls its image tool, seconds later (docs/adr/doug-0011-media-
 * generation.md, addendum 2026-12-10). A make or change verb counts when a picture is among the next two words that
 * say something; a question or a request to read or fetch one never does.
 */
export function asksForImage(body: string): boolean {
  const kind = ackKind(body);
  if (kind !== "make" && kind !== "change" && kind !== "general") return false;
  const text = body.replace(/@[a-z0-9_-]+/gi, " ").toLowerCase();
  if (IMAGE_VERB.test(text)) return true;
  for (const verb of MAKE_OR_CHANGE) {
    const all = new RegExp(verb.source, "giu");
    for (const m of text.matchAll(all)) {
      const after = text
        .slice((m.index ?? 0) + m[0].length)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w && !FILLERS.has(w))
        .slice(0, 2);
      if (after.some((w) => IMAGE_NOUN.test(w))) return true;
    }
  }
  return false;
}

/** Short lines a person would say in a chat, one list per kind of request; none promises how it ends. */
export const ACK_LINES: Record<"pt" | "en", Record<AckKind, readonly string[]>> = {
  pt: {
    where: [
      "Vou ver onde fica isso.",
      "Deixa eu achar onde fica.",
      "Já te digo onde encontrar.",
      "Vou procurar onde fica e te falo.",
      "Deixa eu ver onde pega isso.",
      "Já descubro onde fica.",
      "Vou achar o caminho pra você.",
      "Deixa eu ver onde isso fica certinho.",
      "Um instante, vou ver onde encontra.",
      "Vou localizar e já te mostro.",
    ],
    how: [
      "Deixa eu ver o jeito certo de fazer.",
      "Vou ver o passo a passo.",
      "Já te explico como faz.",
      "Deixa eu conferir como funciona.",
      "Vou ver o melhor caminho.",
      "Boa pergunta, deixa eu checar.",
      "Já te mostro como faz.",
      "Vou conferir o passo a passo e te falo.",
      "Deixa eu ver como isso funciona aqui.",
      "Já te passo o caminho.",
    ],
    question: [
      "Vou conferir e já te digo.",
      "Deixa eu checar.",
      "Já te respondo.",
      "Vou ver aqui e te falo.",
      "Deixa eu confirmar isso.",
      "Vou olhar e já te conto.",
      "Um segundo, vou conferir.",
      "Já te digo.",
      "Deixa eu dar uma checada.",
      "Vou ver certinho e te respondo.",
    ],
    bring: [
      "Já te passo.",
      "Vou pegar aqui.",
      "Deixa eu achar e já te mando.",
      "Já te mando.",
      "Vou buscar pra você.",
      "Um instante, já te passo.",
      "Deixa eu pegar isso.",
      "Já separo pra você.",
      "Vou achar e te mando aqui.",
      "Só um instante, já pego.",
    ],
    look: [
      "Vou dar uma olhada.",
      "Deixa eu ver.",
      "Já estou olhando.",
      "Vou conferir.",
      "Já dou uma olhada.",
      "Deixa comigo, vou olhar.",
      "Vou checar isso.",
      "Já olho.",
      "Deixa eu conferir com calma.",
      "Vou ver isso agora.",
    ],
    find: [
      "Vou procurar.",
      "Deixa eu pesquisar.",
      "Já vou atrás.",
      "Vou garimpar isso.",
      "Deixa eu buscar.",
      "Já começo a procurar.",
      "Vou levantar isso.",
      "Entendi, vou atrás.",
      "Deixa eu caçar isso.",
      "Vou pesquisar e te trago.",
    ],
    fix: [
      "Vou ver o que está acontecendo.",
      "Deixa eu entender o problema.",
      "Já vejo o que houve.",
      "Vou investigar.",
      "Deixa comigo, vou ver o que pegou.",
      "Já vou olhar o que deu errado.",
      "Vou atrás do problema.",
      "Deixa eu ver o que está pegando.",
      "Já estou vendo o que aconteceu.",
      "Vou ver como resolver.",
    ],
    make: [
      "Bora, já faço.",
      "Deixa comigo.",
      "Já começo.",
      "Fechado, já preparo.",
      "Pode deixar, já monto.",
      "Certo, já começo.",
      "Já vou preparando.",
      "Deixa que eu faço.",
      "Já começo a montar.",
      "Fechado, mão na massa.",
    ],
    change: [
      "Já mexo nisso.",
      "Deixa comigo, já ajusto.",
      "Fechado, já altero.",
      "Pode deixar, já mudo.",
      "Já faço o ajuste.",
      "Certo, já arrumo isso.",
      "Vou ajustar.",
      "Já mexo aqui.",
      "Beleza, já atualizo.",
      "Deixa eu fazer essa mudança.",
    ],
    send: [
      "Já preparo.",
      "Deixa comigo, já cuido disso.",
      "Pode deixar.",
      "Já organizo isso.",
      "Fechado, já vou ajeitando.",
      "Deixa que eu cuido.",
      "Beleza, já preparo tudo.",
      "Certo, já providencio.",
      "Já providencio.",
      "Já vou nisso.",
    ],
    read: [
      "Vou ler com calma.",
      "Deixa eu ler tudo.",
      "Já leio e te digo.",
      "Vou analisar.",
      "Deixa eu dar uma lida.",
      "Já te resumo.",
      "Vou ler e já te conto.",
      "Deixa eu destrinchar isso.",
      "Vou analisar e te falo.",
      "Já dou uma lida.",
    ],
    general: [
      "Deixa comigo.",
      "Pode deixar.",
      "Já vejo isso.",
      "Certo, já cuido disso.",
      "Entendi, vou ver.",
      "Beleza, já vejo.",
      "Fechado.",
      "Vou ver aqui.",
      "Deixa eu ver.",
      "Tá, já vejo.",
    ],
  },
  en: {
    where: [
      "Let me find where that is.",
      "I'll track that down for you.",
      "Let me check where that lives.",
      "Finding it now.",
      "One sec, I'll find where it is.",
      "I'll look up where to get it.",
      "Let me see where you'd find that.",
    ],
    how: [
      "Let me check how that's done.",
      "I'll find the steps for you.",
      "Let me look up the right way.",
      "I'll walk you through it in a sec.",
      "Let me see how that works here.",
      "Checking the steps now.",
      "Good question, let me check.",
    ],
    question: [
      "Let me check.",
      "I'll find out.",
      "Checking now.",
      "One sec, let me confirm.",
      "Let me look into that.",
      "I'll check and get back to you.",
      "Let me see.",
    ],
    bring: [
      "Getting it for you.",
      "One sec, grabbing it.",
      "I'll pull that up.",
      "Let me get that.",
      "Coming right up.",
      "I'll find it and send it over.",
      "Grabbing it now.",
    ],
    look: [
      "Taking a look.",
      "Let me take a look.",
      "Looking now.",
      "I'll check it out.",
      "On it, looking now.",
      "Let me review it.",
      "I'll go through it.",
    ],
    find: [
      "I'll look for it.",
      "Searching now.",
      "Let me dig into that.",
      "I'll go find it.",
      "Let me search.",
      "On it, searching.",
      "I'll hunt that down.",
    ],
    fix: [
      "Let me see what's going on.",
      "I'll look into what broke.",
      "Checking what happened.",
      "Let me dig into the problem.",
      "I'll figure out what's wrong.",
      "On it, looking at the issue.",
      "Let me see what went wrong.",
    ],
    make: [
      "On it.",
      "Starting now.",
      "Got it, starting now.",
      "Leave it with me.",
      "Sure, on it.",
      "I'll get started.",
      "On it, putting it together.",
    ],
    change: [
      "I'll make that change.",
      "On it, updating now.",
      "Sure, changing it.",
      "Got it, I'll adjust it.",
      "I'll update it.",
      "Making the change now.",
      "Leave it with me.",
    ],
    send: [
      "I'll get that ready.",
      "On it.",
      "Sure, I'll take care of it.",
      "Leave it with me.",
      "Got it, setting it up.",
      "I'll handle it.",
      "Getting it ready now.",
    ],
    read: [
      "Let me read through it.",
      "I'll go through it.",
      "Reading it now.",
      "Let me take a close look.",
      "I'll read it and get back to you.",
      "Going through it now.",
      "Let me dig in.",
    ],
    general: [
      "On it.",
      "Let me check.",
      "Looking into it.",
      "Sure, on it.",
      "Leave it with me.",
      "Checking now.",
      "Let me take a look.",
    ],
  },
};

/** The language of the line: the person's app language when set, else what their message looks like. */
export function ackLanguage(locale: string | null | undefined, body: string): "pt" | "en" {
  if (locale) return locale.toLowerCase().startsWith("pt") ? "pt" : "en";
  return /[ãõçâêô]|\b(?:n[aã]o|voc[eê]|vc|pra|por favor|preciso|quero|faz|fa[cç]a|olha|v[eê])\b/i.test(body)
    ? "pt"
    : "en";
}

/** Each agent's last line here, so the next one is another. */
const lastLine = new Map<string, string>();

/** A line in `language` that fits what `body` asks (`ackKind`), never the one this agent said last. */
export function pickAckLine(
  agentId: string,
  language: "pt" | "en",
  body: string,
  random: () => number = Math.random,
): string {
  const last = lastLine.get(agentId);
  const lines = ACK_LINES[language][ackKind(body)];
  const choices = lines.filter((l) => l !== last);
  const line = choices[Math.floor(random() * choices.length)] ?? lines[0] ?? "";
  if (lastLine.size > 5000) lastLine.clear();
  lastLine.set(agentId, line);
  return line;
}

/** The meta of the line: the run it opened. Silent (no notification), routes nobody, read by nobody's context. */
export const ackMeta = (runId: string) => ({ ack: { runId } });

export const isQuickAck = (meta: Record<string, unknown> | null | undefined) =>
  typeof meta?.ack === "object" && meta.ack !== null;

/** What the run reads once its line went out: the line counts as said, and its next words are the result. */
export const quickAckNote = (line: string) =>
  `# You already answered\nThe moment their message arrived you told them: "${line}". Don't acknowledge again ("um momento", "vou verificar", "let me check"): your next words are the result itself, or a short line on where the work stands if it takes long.`;

/**
 * Whether the message asks the agent for work (looking something up, using a tool, making or changing something,
 * several steps), as opposed to a question answered from what it knows. Only a calibrated judge answers; any failure
 * or a late answer is a no.
 */
export async function asksForWork(
  judge: Judge,
  input: {
    orgId: string;
    agentId: string;
    runId: string;
    agent: { name: string; role: string };
    message: string;
    recent: string[];
    timeoutMs?: number;
  },
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), input.timeoutMs ?? QUICK_ACK_TIMEOUT_MS);
  });
  try {
    const answers = await Promise.race([
      judge.ask({
        orgId: input.orgId,
        agentId: input.agentId,
        runId: input.runId,
        kind: "quick_ack",
        calibrated: true,
        timeoutMs: input.timeoutMs ?? QUICK_ACK_TIMEOUT_MS,
        state: {
          agent: input.agent,
          message: cutText(input.message, 1500),
          recent: input.recent.map((m) => cutText(m, 300)).join("\n"),
        },
        questions: {
          work: {
            type: "noul",
            instructions:
              "An AI agent of a team (`agent`) just got `message` in a chat (`recent` is what was said before it). Does the message ask it to do work that takes more than an instant answer: look something up, open or read something, use a tool or an app, make, change or send something, or a task of several steps?",
            criteria: {
              true: "It asks for work: the agent has to go and do or check something before it can give the result.",
              false:
                "It is conversation: a greeting, thanks, an opinion, a quick question the agent answers from what it knows, or a reply to the agent.",
            },
          },
        },
      }),
      late,
    ]);
    if (answers === "late") return false;
    return (answers.work?.noul ?? 0) >= QUICK_ACK_THRESHOLD;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
