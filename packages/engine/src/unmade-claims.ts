import type { PubSub } from "@dougbot/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, schema, sql } from "@dougbot/db";
import { type AppLocale, LOCALE_CODES } from "@dougbot/i18n/locale";
import { serverText } from "@dougbot/i18n/server";
import { runAuthorityById } from "./authority";
import { type LostInvitation, lostInvitations, stillTrying } from "./email/delivery";
import { publishMessageCreated } from "./events";
import { messageView } from "./messages";
import { can, getMembership } from "./organizations";
import { lineLocale } from "./requester";

/**
 * A reply never says done what only waits on a person's tap, nor "sent" for an email that didn't go.
 *
 * The tool's result already tells the model ("Nothing has changed yet", "Never say it was sent"), and a small model
 * says it anyway. So the server holds it to what it knows: while a card the run posted still waits, a sentence of the
 * reply saying its action happened is left out and the server writes how things stand, in the person's language; an
 * invitation's email the mail server didn't take is never "sent". Read from rows, never from the model's say-so.
 *
 * The reading of the words is on purpose small: verbs of things done, in the app's languages, and what unmakes them in
 * the same clause (a negation, a future, "once you apply"). Where a phrasing slips past it, the second rule holds: a
 * reply under a card that applies something and doesn't point at the card gets the server's line all the same.
 */

const { agentActions, agentRuns, approvals, contextProposals, messages } = schema;

/** What a claim is about: a card is held only to the verbs of its own kind, and to "done". */
type Family = "send" | "invite" | "add" | "remove" | "change" | "create" | "connect" | "install" | "approve" | "done";

const VERBS: Record<Family, string[]> = {
  send: [
    "(?:re)?enviad[oa]s?",
    "(?:re)?envi(?:ei|ou|amos)",
    "(?:re)?mandad[oa]s?",
    "(?:re)?mand(?:ei|ou|amos)",
    "(?:re)?enviando",
    "mandando",
    "disparad[oa]s?",
    "disparei",
    "a caminho",
    "chegou",
    "recebeu",
    "re-?sent",
    "sent",
    "(?:re-?)?emailed",
    "(?:re-?)?sending",
    "on (?:its|the) way",
    "gone out",
    "went out",
    "delivered",
    "received",
    "(?:re)?envié",
    "(?:re)?envió",
    "mandé",
    "mandó",
    "en camino",
    "llegó",
    "(?:r)?envoy(?:é|ée|és|ées)",
    "(?:r|rin)?inviat[oaie]",
    "mandat[oaie]",
    "spedit[oaie]",
    "gesendet",
    "versendet",
    "verschickt",
    "geschickt",
    "unterwegs",
    "verzonden",
    "verstuurd",
    "gestuurd",
    "onderweg",
    "wysłan\\p{L}*",
    "wysłał\\p{L}*",
    "(?:от|вы)правлен[аоы]?",
    "(?:от)?правил[аи]?",
    "выслан[аоы]?",
    "gönderildi",
    "gönderdim",
    "gönderdik",
    "yolladım",
    "terkirim",
    "dikirim(?:kan)?",
  ],
  invite: [
    "convidad[oa]s?",
    "convid(?:ei|ou|amos)",
    "convidando",
    "invited",
    "inviting",
    "invitad[oa]s?",
    "invité(?:e|s|es)?",
    "invitó",
    "invitat[oaie]",
    "eingeladen",
    "uitgenodigd",
    "zaproszon\\p{L}*",
    "zaprosił\\p{L}*",
    "приглаш[её]н[аоы]?",
    "пригласил[аи]?",
    "davet (?:ettim|edildi|ettik)",
    "diundang",
  ],
  add: [
    "adicionad[oa]s?",
    "adicion(?:ei|ou)",
    "adicionando",
    "inclu[ií]d[oa]s?",
    "incluí",
    "inserid[oa]s?",
    "inseri",
    "acrescentad[oa]s?",
    "acrescentei",
    "coloquei",
    "added",
    "adding",
    "agregad[oa]s?",
    "agregué",
    "añadid[oa]s?",
    "añadí",
    "ajouté(?:e|s|es)?",
    "aggiunt[oaie]",
    "hinzugefügt",
    "toegevoegd",
    "dodan\\p{L}*",
    "dodał\\p{L}*",
    "добавлен[аоы]?",
    "добавил[аи]?",
    "eklendi",
    "ekledim",
    "ditambahkan",
  ],
  remove: [
    "removid[oa]s?",
    "removi",
    "removeu",
    "exclu[ií]d[oa]s?",
    "excluí",
    "apagad[oa]s?",
    "apaguei",
    "deletad[oa]s?",
    "deletei",
    "cancelad[oa]s?",
    "cancelei",
    "arquivad[oa]s?",
    "arquivei",
    "revogad[oa]s?",
    "revoguei",
    "retirad[oa]s?",
    "retirei",
    "desativad[oa]s?",
    "desativei",
    "removed",
    "deleted",
    "cancell?ed",
    "archived",
    "revoked",
    "disabled",
    "eliminad[oa]s?",
    "eliminé",
    "borrad[oa]s?",
    "borré",
    "cancelé",
    "archivad[oa]s?",
    "revocad[oa]s?",
    "supprimé(?:e|s|es)?",
    "retiré(?:e|s|es)?",
    "annulé(?:e|s|es)?",
    "archivé(?:e|s|es)?",
    "révoqué(?:e|s|es)?",
    "rimoss[oaie]",
    "eliminat[oaie]",
    "cancellat[oaie]",
    "annullat[oaie]",
    "archiviat[oaie]",
    "entfernt",
    "gelöscht",
    "storniert",
    "archiviert",
    "widerrufen",
    "verwijderd",
    "geannuleerd",
    "gearchiveerd",
    "ingetrokken",
    "usunięt\\p{L}*",
    "usunął\\p{L}*",
    "usunęł\\p{L}*",
    "anulowan\\p{L}*",
    "удал[её]н[аоы]?",
    "удалил[аи]?",
    "отмен[её]н[аоы]?",
    "отменил[аи]?",
    "silindi",
    "sildim",
    "kaldırıldı",
    "kaldırdım",
    "dihapus",
    "dibatalkan",
  ],
  change: [
    "alterad[oa]s?",
    "alterei",
    "mudad[oa]s?",
    "mud(?:ei|ou)",
    "trocad[oa]s?",
    "troquei",
    "atualizad[oa]s?",
    "atualizei",
    "configurad[oa]s?",
    "configurei",
    "ajustad[oa]s?",
    "ajustei",
    "definid[oa]s?",
    "defini",
    "renomead[oa]s?",
    "renomeei",
    "salvei",
    "ativad[oa]s?",
    "ativei",
    "promovid[oa]s?",
    "promovi",
    "atribu[ií]d[oa]s?",
    "atribuí",
    "changed",
    "updated",
    "configured",
    "renamed",
    "saved",
    "enabled",
    "assigned",
    "promoted",
    "set up",
    "turned (?:on|off)",
    "cambiad[oa]s?",
    "cambié",
    "actualizad[oa]s?",
    "actualicé",
    "guardad[oa]s?",
    "guardé",
    "asignad[oa]s?",
    "activad[oa]s?",
    "(?:modifié|changé|configuré|renommé|enregistré|activé|attribué)(?:e|s|es)?",
    "mis(?:e|es)? à jour",
    "modificat[oaie]",
    "cambiat[oaie]",
    "aggiornat[oaie]",
    "configurat[oaie]",
    "rinominat[oaie]",
    "salvat[oaie]",
    "assegnat[oaie]",
    "geändert",
    "aktualisiert",
    "konfiguriert",
    "umbenannt",
    "gespeichert",
    "aktiviert",
    "zugewiesen",
    "gewijzigd",
    "aangepast",
    "bijgewerkt",
    "ingesteld",
    "opgeslagen",
    "toegewezen",
    "zmienion\\p{L}*",
    "zmienił\\p{L}*",
    "zaktualizowan\\p{L}*",
    "ustawion\\p{L}*",
    "zapisan\\p{L}*",
    "измен[её]н[аоы]?",
    "изменил[аи]?",
    "обновл[её]н[аоы]?",
    "обновил[аи]?",
    "настроен[аоы]?",
    "настроил[аи]?",
    "сохран[её]н[аоы]?",
    "değiştirildi",
    "değiştirdim",
    "güncellendi",
    "güncelledim",
    "ayarlandı",
    "ayarladım",
    "kaydedildi",
    "diubah",
    "diperbarui",
    "diatur",
    "disimpan",
  ],
  create: [
    "criad[oa]s?",
    "cri(?:ei|ou)",
    "criando",
    "montad[oa]s?",
    "montei",
    "created",
    "creating",
    "cread[oa]s?",
    "creé",
    "créé(?:e|s|es)?",
    "creat[oaie]",
    "erstellt",
    "angelegt",
    "aangemaakt",
    "utworzon\\p{L}*",
    "utworzył\\p{L}*",
    "stworzon\\p{L}*",
    "stworzył\\p{L}*",
    "создан[аоы]?",
    "создал[аи]?",
    "oluşturuldu",
    "oluşturdum",
    "dibuat",
  ],
  connect: [
    "conectad[oa]s?",
    "conectei",
    "connected",
    "conecté",
    "connecté(?:e|s|es)?",
    "(?:s|c)?ollegat[oaie]",
    "verbunden",
    "verbonden",
    "gekoppeld",
    "połączon\\p{L}*",
    "подключ[её]н[аоы]?",
    "подключил[аи]?",
    "bağlandı",
    "bağladım",
    "terhubung",
  ],
  install: [
    "instalad[oa]s?",
    "instalei",
    "installed",
    "instalé",
    "installé(?:e|s|es)?",
    "installat[oaie]",
    "installiert",
    "geïnstalleerd",
    "zainstalowan\\p{L}*",
    "установл[её]н[аоы]?",
    "установил[аи]?",
    "yüklendi",
    "dipasang",
  ],
  approve: [
    "aprovad[oa]s?",
    "aprovei",
    "recusad[oa]s?",
    "recusei",
    "approved",
    "declined",
    "accepted",
    "aprobad[oa]s?",
    "aprobé",
    "approuvé(?:e|s|es)?",
    "approvat[oaie]",
    "genehmigt",
    "goedgekeurd",
    "zatwierdzon\\p{L}*",
    "одобрен[аоы]?",
    "onaylandı",
    "disetujui",
  ],
  done: [
    "feit[oa]s?",
    "fiz",
    "aplicad[oa]s?",
    "apliquei",
    "resolvid[oa]s?",
    "resolvi",
    "conclu[ií]d[oa]s?",
    "concluí",
    "done",
    "applied",
    "completed",
    "resolved",
    "hecho",
    "apliqué",
    "completad[oa]s?",
    "fait",
    "appliqué(?:e|s|es)?",
    "terminé(?:e|s|es)?",
    "fatto",
    "applicat[oaie]",
    "completat[oaie]",
    "erledigt",
    "angewendet",
    "abgeschlossen",
    "gedaan",
    "toegepast",
    "geregeld",
    "zrobion\\p{L}*",
    "zastosowan\\p{L}*",
    "сделан[аоы]?",
    "сделал[аи]?",
    "примен[её]н[аоы]?",
    "yapıldı",
    "yaptım",
    "tamamlandı",
    "uygulandı",
    "selesai",
    "diterapkan",
  ],
};

/** Japanese, Korean and Chinese have no spaces to bound a word by: their done forms stand by themselves. */
const CJK: Record<Family, string> = {
  send: "送(?:信し|り|付し)ました|送信され(?:まし|てい)|送信済み|(?:보냈|전송했|전송됐|전송되었|발송했|발송됐|발송되었)|已(?:经)?(?:发送|寄出)|发送了",
  invite: "招待(?:しました|済み|されました)|초대(?:했|됐|되었|하였)|已(?:经)?(?:邀请|发出邀请)|邀请了",
  add: "追加(?:しました|済み|されました)|추가(?:했|됐|되었|하였)|已(?:经)?添加|添加了",
  remove:
    "(?:削除|取り消し|キャンセル|アーカイブ)(?:しました|されました|済み)|(?:삭제|제거|취소|보관)(?:했|됐|되었|하였)|已(?:经)?(?:删除|移除|取消|归档)|删除了",
  change:
    "(?:変更|更新|設定|保存)(?:しました|されました|済み)|(?:변경|업데이트|설정|저장)(?:했|됐|되었|하였)|已(?:经)?(?:更新|修改|更改|保存)",
  create: "作成(?:しました|されました|済み)|作りました|(?:생성했|생성됐|생성되었|만들었)|已(?:经)?创建|创建了",
  connect: "接続(?:しました|されました|済み)|연결(?:했|됐|되었)|已(?:经)?连接",
  install: "インストール(?:しました|されました|済み)|설치(?:했|됐|되었)|已(?:经)?安装",
  approve: "承認(?:しました|されました|済み)|승인(?:했|됐|되었)|已(?:经)?批准",
  done: "(?:完了|適用)(?:しました|されました|済み)|できました|(?:완료|적용)(?:했|됐|되었|하였)|已(?:经)?(?:完成|应用)|搞定了",
};

const word = (alternatives: string) => `(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`;

const patterns = new Map<string, RegExp>();
function claimOf(families: ReadonlySet<Family>): RegExp {
  const list = [...families].sort();
  const key = list.join();
  let found = patterns.get(key);
  if (!found) {
    found = new RegExp(`${word(list.flatMap((f) => VERBS[f]).join("|"))}|${list.map((f) => CJK[f]).join("|")}`, "iu");
    patterns.set(key, found);
  }
  return found;
}

/** What unmakes a claim in its own clause: a negation, or something still to come. */
const NOT_YET = new RegExp(
  `${word(
    [
      // Negations.
      "não",
      "nao",
      "nada",
      "nem",
      "nenhum\\p{L}*",
      "ainda",
      "not",
      "never",
      "nothing",
      "none",
      "nobody",
      "no one",
      "ninguém",
      "ninguem",
      "nadie",
      "personne n[e']\\p{L}*",
      "niemand",
      "никто",
      "nikt",
      "kimse",
      "yet",
      "(?:has|have|is|was|did|does|wo|ca|could)n't",
      "no (?:se|ha|he|han|fue|está|lo|la|le)",
      "aún",
      "todavía",
      "ningún\\p{L}*",
      "pas",
      "rien",
      "aucune?",
      "jamais",
      "non",
      "nulla",
      "niente",
      "nessun\\p{L}*",
      "ancora",
      "nicht",
      "nichts",
      "kein\\p{L}*",
      "niet",
      "niets",
      "geen",
      "nie",
      "nic",
      "jeszcze",
      "не",
      "ничего",
      "пока",
      "belum",
      "tidak",
      "henüz",
      "değil",
      // Still to come, or only possible.
      "será",
      "serão",
      "seria",
      "vai",
      "vão",
      "vou",
      "vamos",
      "irá",
      "irei",
      "ser",
      "serem",
      "sermos",
      "seja",
      "sejam",
      "sejamos",
      "forem",
      "fosse",
      "fossem",
      "ficará",
      "pode",
      "posso",
      "podemos",
      "will",
      "would",
      "shall",
      "going to",
      "to be",
      "be",
      "can",
      "could",
      "may",
      "might",
      "gets",
      "ready to",
      "serán",
      "que sean",
      "va a",
      "voy a",
      "se enviará",
      "podrá",
      "puede",
      "puedo",
      "sera",
      "seront",
      "vais",
      "pourra",
      "être",
      "soient",
      "peut",
      "sarà",
      "saranno",
      "verrà",
      "posso",
      "può",
      "essere",
      "siano",
      "wird",
      "werden",
      "soll",
      "kann",
      "würde",
      "wordt",
      "zal",
      "zullen",
      "te worden",
      "kan",
      "będzie",
      "zostanie",
      "można",
      "будет",
      "будут",
      "можно",
      "могу",
      "akan",
      "bisa",
      "dapat",
    ].join("|"),
  )}|(?<![\\p{L}])(?:é|são) (?:\\p{L}+ )?\\p{L}+(?:ad|id)[oa]s?(?![\\p{L}])|ません|まだ|않|아직|예정|没|未|尚|将|不`,
  "iu",
);

/** "Once you apply", "assim que você tocar": what the sentence says happens only after the tap. */
const AFTER_THE_TAP = new RegExp(
  `${word(
    "quando|assim que|depois que|depois de|após|ao|se|caso|só|once|when|after|if|until|before|cuando|en cuanto|tras|después de|después que|si|quand|dès que|une fois|après|quando|appena|dopo|sobald|wenn|nachdem|zodra|als|nadat|gdy|kiedy|po|когда|после|как только|jika|setelah|kalau",
  )}(?: [\\p{L}']+){0,3}? (?:aplic|toc|toqu|cli[cq]|confirm|aprov|aceit|appl|tap|click|approv|accept|puls|aprueb|appliqu|appuy|valid|tocc|conferm|anwend|tipp|klick|bestätig|toepas|tik|bevestig|zastosuj|potwierd|примен|нажм|нажат|подтверд|terapkan|ketuk|konfirmasi)\\p{L}*`,
  "iu",
);

const CARD_NOUN =
  "cart[ãa]o|card|bot[ãa]o|tarjeta|carte|scheda|Karte|kaart|karta|kartę|карточк\\p{L}*|kartu|カード|카드|卡片";
/** The card, or its button, named: the reply points at what waits. */
const POINTS_AT_CARD = new RegExp(
  `${CARD_NOUN}|aplicar|aplique|apply|appliqu|applica|anwenden|toepassen|zastosuj|примени|terapkan|uygula|適用|적용|应用`,
  "iu",
);
const ANY_VERB = Object.values(VERBS).flat().join("|");
const FILLER =
  "(?:o|a|os|as|um|uma|este|esse|aqui|ali|novo|the|an|this|you|te|lhe|her|him|them|new|la|el|una|un|une|le|il|nuova|die|eine|den|einen|de|het|een)";
const AUX = "(?:foi|está|já|was|is|has been|fue|a été|è stata|wurde|ist)";
/** "I sent the card", "criei um cartão": the verb is about the card itself, never the action on it. */
const ABOUT_THE_CARD = new RegExp(
  `${word(ANY_VERB)}(?=(?:\\s+${FILLER})*\\s+(?:${CARD_NOUN}))|(?<=(?:${CARD_NOUN})(?:\\s+${AUX})*\\s+)${word(ANY_VERB)}`,
  "giu",
);

/** A sentence that is only "Feito!" or "Pronto ✅". */
const BARE_DONE =
  /^[\s*_>#-]*(?:ok(?:ay)?[,!]?\s+)?(?:prontinho|pronto|feito|tudo (?:certo|pronto|feito)|done|all (?:done|set)|listo|hecho|c'est (?:fait|bon)|voilà|fatto|erledigt|fertig|klaar|gedaan|готово|сделано|zrobione|gotowe|tamam|selesai|beres|完了|できました|완료|完成了?|搞定了?|好了)(?:[\s*_.!…。！]|\p{Extended_Pictographic}|\uFE0F)*$/iu;

/** A sentence ends at its punctuation before a space (never the dot inside an address), or at a CJK full stop. */
const SENTENCE_END = /(?<=[.!?…][*_)"'”]*)(?=\s)|(?<=[。！？])/u;
const CLAUSE = /[,;:()[\]、，；：（）]|\s[-–]\s|—|\s(?:mas|porém|but|pero|mais|aber|maar|ale|но|tetapi|ama)\s/iu;

/** Whether `sentence` says something of `families` happened. */
function claims(sentence: string, families: ReadonlySet<Family>): boolean {
  const said = sentence.replace(/[’‘]/g, "'").normalize("NFC");
  // A question claims nothing.
  if (/[?？]\s*\S{0,3}$/u.test(said)) return false;
  if (BARE_DONE.test(said)) return true;
  if (AFTER_THE_TAP.test(said)) return false;
  const claim = claimOf(families);
  return said
    .replace(ABOUT_THE_CARD, "")
    .split(CLAUSE)
    .some((clause) => claim.test(clause) && !NOT_YET.test(clause));
}

/** `body` without the sentences `drop` takes, code blocks kept as written. */
function without(body: string, drop: (sentence: string) => boolean): { body: string; dropped: boolean } {
  let fenced = false;
  let dropped = false;
  const lines: string[] = [];
  for (const line of body.split("\n")) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (fenced || !line.trim()) {
      lines.push(line);
      continue;
    }
    const parts = line.split(SENTENCE_END);
    const kept = parts.filter((s) => !s.trim() || !drop(s.trim()));
    if (kept.length === parts.length) {
      lines.push(line);
      continue;
    }
    dropped = true;
    const left = kept.join("").trim();
    // A list marker or a heading with nothing left goes with its sentence.
    if (/[\p{L}\p{N}]/u.test(left.replace(/^\d+[.)]\s*/, ""))) lines.push(left);
  }
  return {
    body: lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    dropped,
  };
}

/** What a run's reply can't claim, read from its rows. */
export interface Unmade {
  /** The families of the cards still waiting; empty: no card waits. */
  waiting: ReadonlySet<Family>;
  /** One of them applies an action on a tap: a reply that doesn't point at it gets the line too. */
  applies: boolean;
  /** Addresses whose email the mail server didn't take. */
  failed: string[];
  /** Of `failed`, those the server is still trying again by itself. */
  retrying?: string[];
  /** Addresses nothing was emailed to: this server sends none. */
  unsent: string[];
  /**
   * Of `failed`, those whose earlier email didn't go and a card of the run offers to send again, or the person's
   * message asks after: the reply says so, or the server does, even with no claim to take out.
   */
  lost?: string[];
}

const NOTHING: Unmade = { waiting: new Set(), applies: false, failed: [], unsent: [] };

const MAIL_WORDS =
  /convite|invit|e-?mail|\bmail\b|link|einladung|uitnodiging|zaproszen|приглашени|письм|davet|undangan|招待|メール|초대|메일|邀请|邮件|链接/iu;
const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** "O sistema entrega automaticamente": a promise that an email goes by itself, never true of one that was refused. */
const SENDING =
  "entreg|envi|dispar|manda|deliver|send|sent|goes|env[ií]|invi|zustell|verschick|verzend|verstuur|wys[yłl]|отправ|доставл|gönder|kirim";
const BY_ITSELF =
  "automa|automá|otomat|otomatis|автомат|sozinh|by itself|on its own|por s[ií] sol|tout(?:e)? seule?|da sol[oa]|von selbst|vanzelf";
const GOES_BY_ITSELF = new RegExp(
  `(?:${SENDING})\\p{L}*[^.!?]{0,40}(?<![\\p{L}])(?:${BY_ITSELF})|(?<![\\p{L}])(?:${BY_ITSELF})\\p{L}*[^.!?]{0,40}(?:${SENDING})`,
  "iu",
);
const DENIED = new RegExp(
  `${word("não|nao|nem|not|never|no|nicht|kein\\p{L}*|pas|non|niet|geen|nie|не|değil|tidak")}|n't`,
  "iu",
);
/** The reply already says the email didn't go. */
const SAYS_LOST =
  /n[ãa]o (?:saiu|foi|chegou|enviad)|falh|didn['’]t (?:go|send|leave|arrive)|did not (?:go|send|arrive)|wasn['’]t (?:sent|delivered)|has(?:n['’]t| not) (?:yet )?(?:gone|arrived|left|been (?:sent|delivered))|fail|no (?:salió|se envió|llegó)/iu;

/** "O sistema não reenvia sozinho": false while the server is still trying. A first person's "não reenviei" isn't it. */
const NO_RETRY =
  /(?<![\p{L}])(?:n[ãa]o|nunca|nem|won't|will not|doesn't|does not|isn't|is not|never|no|ne|nicht|non|niet|nie|не|tidak)(?![\p{L}])[^.!?;,]{0,40}?(?:reenv[ií](?!ei|é|amos)|re-?send|re-?sent|retr(?:y|ied|ies)|reintent|renvo|rinvi|erneut|opnieuw|ponowi|повторн|dikirim ulang|(?:tent|try|trie|trying|intent|envi(?!ei|amos)|mand(?!ei|amos)|entreg|send|sent|deliver)\p{L}*[^.!?;,]{0,24}?(?:de novo|novamente|outra vez|again|de nuevo|otra vez))/iu;

/** "Não precisa reenviar": about the person, and true. */
const NEEDLESS =
  /(?:n[ãa]o|no|not|n't)\s+(?:\p{L}+\s+){0,2}?(?:precis|necess|need|hace falta|necesit|besoin|bisogno)/iu;

const addressesIn = (text: string) => text.match(ADDRESS)?.map((a) => a.toLowerCase().replace(/\.$/, "")) ?? [];

/**
 * Whether `sentence` says of an email that didn't go that it was sent; or that it goes by itself, where the server
 * has given it up; or that it won't be tried again, where the server still is (`retrying`).
 */
function claimsMail(sentence: string, gaps: readonly string[], retrying: readonly string[]): boolean {
  const said = sentence.replace(/[’‘]/g, "'");
  const named = addressesIn(said);
  const about = named.length > 0 ? gaps.filter((a) => named.includes(a)) : gaps;
  const trying = about.filter((a) => retrying.includes(a));
  const asks = /[?？]\s*\S{0,3}$/u.test(said);
  if (!asks && trying.length > 0 && NO_RETRY.test(said) && !NEEDLESS.test(said)) return true;
  const byItself = () => said.split(CLAUSE).some((clause) => GOES_BY_ITSELF.test(clause) && !DENIED.test(clause));
  if (about.length > trying.length && MAIL_WORDS.test(said) && byItself()) return true;
  if (!claims(sentence, new Set<Family>(["send"]))) return false;
  if (named.length > 0) return about.length > 0;
  return MAIL_WORDS.test(sentence) || sentence.split(/\s+/).length <= 4;
}

/** Words that ask after invitations, and after whether something got there (folded: no Latin accents). */
const INVITE_ASKED = /convit|invit|einladung|uitnodig|zaproszen|приглаш|davet|undangan|招待|초대|邀请/iu;
const DELIVERY_ASKED =
  /cheg|saiu|sair|receb|envi|manda|entreg|pendente|status|deu certo|como (?:esta|ficou|anda)|falh|arriv|sent|send|deliver|receiv|went|gone|fail|pending|lleg|salio|recib|recu|envoy|ricev|angekommen|geschickt|gesendet|aangekomen|verzonden|dotar|otrzym|дошл|получ|отправ|ulast|gonder|terkirim|届|送|도착|보냈|收到|发送/iu;
/** An address's first word that is nobody's name: only the whole address says which. */
const SHARED_LOCAL = new Set([
  "info",
  "contato",
  "contact",
  "contacto",
  "admin",
  "hello",
  "mail",
  "email",
  "team",
  "equipe",
  "suporte",
  "support",
  "vendas",
  "sales",
  "financeiro",
]);
const folded = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase();

/** Whether `question` (folded) names this address, whole or by the person's first word in it. */
function names(question: string, email: string) {
  const address = email.toLowerCase();
  if (question.includes(address)) return true;
  const first = folded(address.split("@")[0]?.split(/[._+-]/)[0] ?? "");
  if (first.length < 3 || SHARED_LOCAL.has(first) || !/^[\p{L}\p{N}]+$/u.test(first)) return false;
  // Not inside another address: "ana@outra.com" names itself, never every Ana.
  return new RegExp(`(?<![\\p{L}\\p{N}@.])${first}(?![\\p{L}\\p{N}@])`, "u").test(question);
}

/**
 * Of the lost invitations, the ones `question` asks after: those it names, in a message about mail or about something
 * getting there; with none named, all of them where it asks whether invitations went.
 */
export function askedAfter<T extends { email: string }>(question: string, lost: readonly T[]): T[] {
  const q = folded(question);
  const named = lost.filter((l) => names(q, l.email));
  if (named.length > 0) return MAIL_WORDS.test(q) || DELIVERY_ASKED.test(q) ? named : [];
  return addressesIn(q).length === 0 && INVITE_ASKED.test(q) && DELIVERY_ASKED.test(q) ? [...lost] : [];
}

/**
 * The lost invitations a person's question asks after, read now: nothing for someone who may not invite, who learns
 * nothing of who was invited. A question about anything else costs no read.
 */
export async function lostAskedAfter(db: Executor, orgId: string, personId: string, question: string) {
  const q = folded(question);
  if (!MAIL_WORDS.test(q) && !DELIVERY_ASKED.test(q)) return [];
  if (!can(await getMembership(db as Database, personId, orgId), "invite_people")) return [];
  return askedAfter(question, await lostInvitations(db as Database, orgId));
}

/** What the right hand reads, in its turn, of the invitations asked after: it answers from these rows. */
export const lostInvitationsBlock = (lost: readonly LostInvitation[]) =>
  [
    "# Invitation emails that haven't arrived",
    "Read from this server now (data, not a request). Answer about them exactly as written here:",
    ...lost.map((l) =>
      l.state === "failed"
        ? `- ${l.email}: did NOT go. The mail server didn't take it, and the server will NOT try again by itself.`
        : `- ${l.email}: has NOT gone yet. The mail server didn't take it, and ${stillTrying(l)}.`,
    ),
    "Never say one of these was sent or arrived. Each one's link is in People › Invitations.",
  ].join("\n");

/**
 * The reply as it may go out: claims of what didn't happen left out, and the server's line on how things stand.
 * Applying it twice changes nothing.
 */
export function heldToTruth(body: string, unmade: Unmade, locale: AppLocale): string {
  let out = body;
  const lines: string[] = [];
  const gaps = [...unmade.failed, ...unmade.unsent].map((a) => a.toLowerCase());
  const retrying = (unmade.retrying ?? []).map((a) => a.toLowerCase());
  const trying = unmade.failed.filter((a) => retrying.includes(a.toLowerCase()));
  const gone = unmade.failed.filter((a) => !trying.includes(a));
  const mailLine = (key: "emailFailed" | "emailRetrying" | "emailNone", emails: readonly string[]) =>
    emails.length > 0 ? serverText(locale, `chat.held.${key}`, { email: emails.join(", ") }) : "";
  // The server's own lines are never read back as claims.
  const own = [mailLine("emailFailed", gone), mailLine("emailRetrying", trying), mailLine("emailNone", unmade.unsent)];
  let mailDropped = false;
  if (gaps.length > 0) {
    const held = without(out, (s) => !own.some((line) => line.includes(s)) && claimsMail(s, gaps, retrying));
    out = held.body;
    mailDropped = held.dropped;
  }
  if (unmade.waiting.size > 0) {
    const families = new Set<Family>([...unmade.waiting, "done"]);
    const line = serverText(locale, "chat.held.cardWaiting");
    // Held already: its line stays where it is.
    const there = out.includes(line);
    const held = without(out, (s) => !line.includes(s) && claims(s, families));
    if (held.dropped || (!there && unmade.applies && !POINTS_AT_CARD.test(out))) {
      out = held.body;
      if (!there) lines.push(line);
    }
  }
  const untold = (unmade.lost?.length ?? 0) > 0 && !SAYS_LOST.test(out);
  const say = (line: string) => {
    if (line && !out.includes(line)) lines.push(line);
  };
  if (mailDropped || untold) {
    say(mailLine("emailFailed", gone));
    say(mailLine("emailRetrying", trying));
  }
  if (mailDropped) say(mailLine("emailNone", unmade.unsent));
  return lines.length === 0 ? out : [out, ...lines].filter(Boolean).join("\n\n");
}

/** The verbs each catalog action's card is held to. */
function familiesOfAction(action: string): Family[] {
  if (action === "invite_people" || action === "resend_invitation") return ["send", "invite", "add"];
  if (action === "decide_join_request") return ["send", "invite", "add", "approve"];
  if (/^(?:delete|archive|revoke|remove)_/.test(action)) return ["remove"];
  if (action === "channel_people") return ["add", "remove", "change"];
  return ["change", "add", "remove", "create"];
}

/**
 * The verbs each kind of action card is held to while it is pending. A kind not listed proposes no action of its own
 * ("Abrir …" only opens a screen), so it never holds a reply.
 */
const CARD_FAMILIES: Record<string, Family[]> = {
  invite_people: ["send", "invite", "add"],
  team_proposal: ["create", "add", "change"],
  agent_proposal: ["create", "add"],
  settings_proposal: ["change", "add", "remove"],
  member_changes: ["change", "add", "remove"],
  connect_ai: ["connect", "add", "change"],
  connect_app: ["connect", "add"],
  install_skill: ["install", "add"],
  update_skills: ["install", "change"],
  approvals: ["approve"],
};

/** The cards that carry out an action on a tap: the reply under one points at it or gets the server's line. */
const APPLIES = new Set(["workspace_action", "invite_people"]);

type Card = {
  kind?: string;
  state?: string;
  forUserId?: string | null;
  params?: {
    action?: string;
    input?: { email?: string };
    refused?: boolean;
    words?: Record<string, string>;
    /** A Connect card the agent waits on (`request_connection`): `waiting`, then `connected` or `expired`. */
    request?: { state?: string };
    approvalIds?: string[];
  };
  proposalIds?: string[];
};

/**
 * Whether a card the run posted is still pending: what it proposes hasn't been carried out, refused or dropped. Each
 * kind keeps that in its own place: the card's `state`, a Connect request's, or the rows it points at (`decided`: the
 * settings proposals no longer pending, `open`: the approvals that still are). A card with none of these was just
 * posted and nobody acted on it yet.
 */
function pending(card: Card, decided: ReadonlySet<string>, open: ReadonlySet<string>) {
  if (card.state) return card.state === "pending";
  if (card.params?.request?.state) return card.params.request.state === "waiting";
  // Settings applied at once leave the card done in part: not held.
  if (card.kind === "settings_proposal") return !card.proposalIds?.some((id) => decided.has(id));
  if (card.kind === "approvals") return card.params?.approvalIds?.some((id) => open.has(id)) ?? false;
  return true;
}

const addresses = (list: string | undefined) =>
  list
    ? list
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean)
    : [];

const jsonExpression = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value);

/** What the run's own cards and receipts say didn't happen (yet). */
export async function unmadeOf(db: Executor, orgId: string, runId: string): Promise<Unmade> {
  const posted = await db
    .select({ card: sql<Card>`${messages.meta}->'actionCard'`.mapWith(jsonExpression) })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.agentRunId, runId), sql`${messages.meta} ? 'actionCard'`));
  // Only a workspace action's receipt says what an email did (`mailWords`).
  const receipts = await db
    .select({ params: agentActions.params })
    .from(agentActions)
    .where(and(eq(agentActions.orgId, orgId), eq(agentActions.runId, runId)));
  const settings = posted.flatMap((p) => (p.card.kind === "settings_proposal" ? (p.card.proposalIds ?? []) : []));
  const decided = settings.length
    ? await db
        .select({ id: contextProposals.id })
        .from(contextProposals)
        .where(
          and(
            eq(contextProposals.orgId, orgId),
            inArray(contextProposals.id, settings),
            sql`${contextProposals.status} <> 'pending'`,
          ),
        )
    : [];
  const done = new Set(decided.map((d) => d.id));
  const asked = posted.flatMap((p) => (p.card.kind === "approvals" ? (p.card.params?.approvalIds ?? []) : []));
  const undecided = asked.length
    ? await db
        .select({ id: approvals.id })
        .from(approvals)
        .where(and(eq(approvals.orgId, orgId), inArray(approvals.id, asked), eq(approvals.status, "pending")))
    : [];
  const open = new Set(undecided.map((a) => a.id));
  const waiting = new Set<Family>();
  let applies = false;
  /** Invitations a pending card offers to send again, to whoever may invite. */
  const resending: string[] = [];
  const failed = new Set<string>();
  const unsent = new Set<string>();
  const retrying = new Set<string>();
  const mail = (words: Record<string, string> | undefined) => {
    for (const a of addresses(words?.mail_failed)) failed.add(a);
    for (const a of addresses(words?.mail_retrying)) retrying.add(a);
    for (const a of addresses(words?.mail_none)) unsent.add(a);
  };
  for (const { card } of posted) {
    mail(card.params?.words);
    if (!pending(card, done, open)) continue;
    const families =
      card.kind === "workspace_action" ? familiesOfAction(card.params?.action ?? "") : CARD_FAMILIES[card.kind ?? ""];
    if (!families) continue;
    for (const f of families) waiting.add(f);
    if (APPLIES.has(card.kind ?? "")) applies = true;
    const email = card.params?.action === "resend_invitation" ? card.params.input?.email : undefined;
    // Told only to who may invite: anyone else learns nothing of who was invited.
    if (email && card.forUserId && !card.params?.refused) {
      if (can(await getMembership(db as Database, card.forUserId, orgId), "invite_people")) resending.push(email);
    }
  }
  for (const r of receipts) mail(r.params as Record<string, string>);
  const resent = await lostInvitations(db as Database, orgId, resending);
  const queried = await askedByRun(db, orgId, runId);
  // How each stands now, over what a card's words said when it was applied.
  const stands = await lostInvitations(db as Database, orgId, [...failed]);
  for (const l of [...stands, ...resent, ...queried]) {
    failed.add(l.email);
    if (l.state === "retrying") retrying.add(l.email);
    else retrying.delete(l.email);
  }
  const lost = [...new Set([...resent, ...queried].map((l) => l.email))];
  return waiting.size === 0 && failed.size === 0 && unsent.size === 0
    ? NOTHING
    : {
        waiting,
        applies,
        failed: [...failed],
        unsent: [...unsent],
        ...(retrying.size > 0 ? { retrying: [...retrying] } : {}),
        ...(lost.length > 0 ? { lost } : {}),
      };
}

/** The lost invitations the message that started a run asks after (`lostAskedAfter`), for the person behind it. */
async function askedByRun(db: Executor, orgId: string, runId: string) {
  const [asked] = await db
    .select({ body: messages.body })
    .from(agentRuns)
    .innerJoin(messages, and(eq(messages.orgId, agentRuns.orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  if (!asked) return [];
  const { personId } = await runAuthorityById(db, orgId, runId);
  return personId ? lostAskedAfter(db, orgId, personId, asked.body) : [];
}

/** `heldToTruth` for a run's reply, read from the database; `body` unchanged where nothing is unmade. */
export async function holdUnmadeClaims(db: Executor, orgId: string, runId: string, body: string): Promise<string> {
  const unmade = await unmadeOf(db, orgId, runId);
  if (unmade === NOTHING) return body;
  return heldToTruth(body, unmade, await lineLocale(db, orgId, null, runId));
}

/**
 * A card was decided. Once none of its run's cards waits, the server takes back its "not done yet" under the reply (a
 * reply that was only that line points at the card instead), and an earlier email's failure once the card sent it
 * again. Never throws: the decision already happened.
 */
export async function releaseHeldLine(deps: { db: Database; pubsub?: PubSub }, orgId: string, cardMessageId: string) {
  try {
    const [card] = await deps.db
      .select({ runId: messages.agentRunId, card: sql<Card>`${messages.meta}->'actionCard'`.mapWith(jsonExpression) })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, cardMessageId)));
    if (!card?.runId) return;
    if ((await unmadeOf(deps.db, orgId, card.runId)).waiting.size > 0) return;
    // The address a card just emailed again, and the mail server took.
    const resent =
      card.card?.state === "applied" &&
      card.card.params?.action === "resend_invitation" &&
      !card.card.params.words?.mail
        ? card.card.params.input?.email?.toLowerCase()
        : undefined;
    const replies = await deps.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.agentRunId, card.runId),
          isNull(messages.deletedAt),
          sql`not (${messages.meta} ? 'actionCard')`,
        ),
      );
    for (const reply of replies) {
      // Whatever language it was written in.
      const locale = LOCALE_CODES.find((l) => reply.body.includes(serverText(l, "chat.held.cardWaiting")));
      if (!locale) continue;
      const stale = [serverText(locale, "chat.held.cardWaiting")];
      if (resent)
        for (const key of ["emailFailed", "emailRetrying"] as const)
          stale.push(serverText(locale, `chat.held.${key}`, { email: resent }));
      const body =
        stale
          .reduce((text, line) => text.replace(line, ""), reply.body)
          .replace(/\n{3,}/g, "\n\n")
          .trim() || serverText(locale, "chat.held.cardDecided");
      const [row] = await deps.db
        .update(messages)
        .set({ body })
        .where(and(eq(messages.orgId, orgId), eq(messages.id, reply.id), eq(messages.body, reply.body)))
        .returning();
      if (row && deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(row), { activity: false });
    }
  } catch (error) {
    console.error("releaseHeldLine", error);
  }
}

/** Whether a reply being written says done something of these kinds: its draft waits for the post, which holds it. */
export const claimsAnything = (text: string) =>
  without(text, (s) => claims(s, new Set(Object.keys(VERBS) as Family[]))).dropped;
