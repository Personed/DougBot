import { bareJid } from "@talos/adapters";
import { and, eq, schema, sql } from "@talos/db";
import { appLocale } from "@talos/i18n/locale";
import { parseBlockSpec } from "@talos/ui/blocks/spec";
import { type ArtifactDeps, createConversationArtifact } from "../artifacts";
import { openPersonAgentDm } from "../dms";
import { ConflictError, NotFoundError } from "../errors";
import { publishMessageCreated } from "../events";
import { insertMessage, messageView } from "../messages";
import { listMembers } from "../organizations";
import { enqueue } from "../outbox";
import { rightHandId } from "../right-hand";
import type { WhatsAppAccountRow, WhatsAppDeps } from "./accounts";
import { setWhatsAppContact } from "./contacts";
import { confirmWhatsAppLink } from "./link-me";

/**
 * "Is this WhatsApp yours?" (docs/adr/doug-0043-doug-on-whatsapp.md, addendum 2026-12-08). The first time a contact
 * nobody marked writes to a number one to one, and the name its WhatsApp shows is one of the number's people
 * (`memberNamedLike`), the Doug asks that person in their conversation with it in the app, with Sim and Não. Sim marks
 * the contact as them (`answerWhoThisIs`), as "Quem é este contato" does when they choose themselves: WhatsApp proved
 * the phone, the app proves the person. Asked once per conversation, whatever the answer; nothing is said on WhatsApp
 * until they say yes.
 */
export const WHATSAPP_ASK_MEMBER_JOB = "whatsapp.ask_member";
/** After a yes, the WhatsApp side is told (it needs the gateway, which the button's request has not). */
export const WHATSAPP_LINK_CONFIRM_JOB = "whatsapp.link_confirm";
/** The buttons' kinds (`block_actions.kind`): one choice, `runBlockAct`. */
export const WHATSAPP_IS_ME = "whatsapp_is_me";
export const WHATSAPP_NOT_ME = "whatsapp_not_me";

const words = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * The one person whose name the contact's WhatsApp name is: the whole name the same, else the same first name when
 * only one of them has it. Null for no one or for more than one.
 */
export function memberNamedLike(people: { userId: string; name: string }[], said: string): string | null {
  const heard = words(said);
  const first = heard[0];
  if (!first || first.length < 3) return null;
  const whole = people.filter((p) => words(p.name).join(" ") === heard.join(" "));
  if (whole.length === 1) return whole[0]?.userId ?? null;
  if (whole.length > 1) return null;
  const firsts = people.filter((p) => words(p.name)[0] === first);
  return firsts.length === 1 ? (firsts[0]?.userId ?? null) : null;
}

/** Queued by `handleWhatsAppEvent` for a fresh one-to-one message from a contact nobody marked; once per conversation. */
export async function queueWhoThisIs(db: WhatsAppDeps["db"], account: WhatsAppAccountRow, chatId: string) {
  const [chat] = await db
    .select({ member: schema.whatsappChats.memberUserId, client: schema.whatsappChats.portalClient })
    .from(schema.whatsappChats)
    .where(eq(schema.whatsappChats.id, chatId));
  if (!chat || chat.member || chat.client) return;
  await enqueue(db, {
    orgId: account.orgId,
    kind: WHATSAPP_ASK_MEMBER_JOB,
    payload: { chatId },
    dedupeKey: `${WHATSAPP_ASK_MEMBER_JOB}:${chatId}`,
    maxAttempts: 3,
  });
}

const ASK = {
  "pt-BR": (first: string, who: string, label: string) =>
    `${first}, o WhatsApp ${who} acabou de escrever no número ${label}. É seu? Se for, eu anoto: o que você escrever de lá vale como você.`,
  en: (first: string, who: string, label: string) =>
    `${first}, the WhatsApp ${who} just wrote to the number ${label}. Is it yours? If so I'll note it: what you write from there counts as you.`,
};
const BUTTONS = {
  "pt-BR": { yes: "Sim, é meu", no: "Não", saidYes: "Anotado: esse WhatsApp é seu.", saidNo: "Combinado, não é você." },
  en: { yes: "Yes, it's mine", no: "No", saidYes: "Noted: that WhatsApp is yours.", saidNo: "Okay, it isn't you." },
};
const TITLE = { "pt-BR": "É você?", en: "Is this you?" };

/** The job: whom to ask, and the question with its buttons in that person's conversation with the Doug. */
export async function askWhoThisIs(
  deps: Pick<WhatsAppDeps, "db" | "pubsub"> & { artifacts?: ArtifactDeps },
  payload: Record<string, unknown>,
): Promise<{ asked: string | null }> {
  const { db } = deps;
  const none = { asked: null };
  if (!deps.artifacts) return none;
  const [chat] = await db
    .select()
    .from(schema.whatsappChats)
    .where(eq(schema.whatsappChats.id, String(payload.chatId)));
  if (!chat || chat.group || chat.memberUserId || chat.portalClient || !chat.name.trim()) return none;
  const [account] = await db
    .select()
    .from(schema.whatsappAccounts)
    .where(eq(schema.whatsappAccounts.id, chat.accountId));
  if (!account) return none;
  const [already] = await db
    .select({ id: schema.blockActions.id })
    .from(schema.blockActions)
    .where(
      and(
        eq(schema.blockActions.orgId, chat.orgId),
        eq(schema.blockActions.kind, WHATSAPP_IS_ME),
        sql`${schema.blockActions.payload} ->> 'chatId' = ${chat.id}`,
      ),
    )
    .limit(1);
  if (already) return none;
  const people = (await listMembers(db, chat.orgId)).filter((m) => account.people.includes(m.userId));
  const userId = memberNamedLike(people, chat.name);
  if (!userId) return none;
  // Someone with a WhatsApp of theirs on this number already: a namesake, most likely.
  const [theirs] = await db
    .select({ id: schema.whatsappChats.id })
    .from(schema.whatsappChats)
    .where(and(eq(schema.whatsappChats.accountId, account.id), eq(schema.whatsappChats.memberUserId, userId)))
    .limit(1);
  if (theirs) return none;
  const agentId = (await rightHandId(db, chat.orgId)) ?? account.agentId;
  if (!agentId) return none;

  const [user] = await db
    .select({ name: schema.users.name, locale: schema.users.locale })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  const lang = user?.locale && appLocale([user.locale]) !== "pt-BR" ? "en" : "pt-BR";
  const jid = bareJid(chat.jid);
  const phone = jid.endsWith("@s.whatsapp.net") ? `+${jid.split("@")[0]}` : "";
  const who = `"${chat.name.trim().slice(0, 60)}"${phone ? ` (${phone})` : ""}`;
  const b = BUTTONS[lang];

  const dm = await openPersonAgentDm(db, chat.orgId, userId, agentId);
  const where = { channelId: dm.id, threadId: null };
  const a = await createConversationArtifact(deps.artifacts, { type: "agent", agentId, ...where }, chat.orgId, {
    title: TITLE[lang],
    content: {
      kind: "block",
      spec: parseBlockSpec({
        parts: [
          {
            type: "actions",
            align: "start",
            when: "!_acted.yes && !_acted.no",
            buttons: [
              { label: b.yes, act: "yes", primary: true },
              { label: b.no, act: "no" },
            ],
          },
          { type: "note", when: "_acted.yes", text: b.saidYes },
          { type: "note", when: "_acted.no", text: b.saidNo },
        ],
      }),
    },
  });
  const acted = { accountId: account.id, chatId: chat.id };
  await db.insert(schema.blockActions).values([
    { orgId: chat.orgId, artifactId: a.id, act: "yes", kind: WHATSAPP_IS_ME, payload: acted, forUserId: userId },
    { orgId: chat.orgId, artifactId: a.id, act: "no", kind: WHATSAPP_NOT_ME, payload: acted, forUserId: userId },
  ]);
  const message = await db.transaction(async (tx) => {
    const m = await insertMessage(tx, {
      orgId: chat.orgId,
      ...where,
      author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
      body: ASK[lang](user?.name.split(" ")[0] || "", who, account.label),
      meta: { artifacts: [{ id: a.id, version: a.version, title: a.title }] },
    });
    await enqueue(tx, {
      orgId: chat.orgId,
      kind: "notifications.message",
      payload: { messageId: m.id },
      dedupeKey: `notifications.message:${m.id}`,
      maxAttempts: 4,
    });
    return m;
  });
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(message));
  return { asked: userId };
}

/**
 * Sim, pressed by the person asked (`runBlockAct` holds who may press it): the contact becomes them, unless someone
 * marked it as another person meanwhile. The WhatsApp side is told by a job.
 */
export async function answerWhoThisIs(
  deps: Pick<WhatsAppDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  payload: Record<string, unknown>,
) {
  const accountId = String(payload.accountId ?? "");
  const chatId = String(payload.chatId ?? "");
  const [chat] = await deps.db
    .select({ member: schema.whatsappChats.memberUserId })
    .from(schema.whatsappChats)
    .where(and(eq(schema.whatsappChats.id, chatId), eq(schema.whatsappChats.accountId, accountId)));
  if (!chat) throw new NotFoundError("Conversation not found");
  if (chat.member && chat.member !== userId) {
    throw new ConflictError("Someone already marked that contact as another person", "whatsapp.contact_taken");
  }
  await setWhatsAppContact(
    { db: deps.db, pubsub: deps.pubsub, gateway: null, keyWrappers: [], hookBase: "" },
    userId,
    orgId,
    accountId,
    chatId,
    { member: userId },
  );
  await enqueue(deps.db, {
    orgId,
    kind: WHATSAPP_LINK_CONFIRM_JOB,
    payload: { chatId, userId },
    dedupeKey: `${WHATSAPP_LINK_CONFIRM_JOB}:${chatId}:${userId}`,
    maxAttempts: 3,
  });
}

/** The job after a yes: "Pronto, …" on WhatsApp, while the contact is still theirs. */
export async function confirmWhoThisIs(
  deps: Pick<WhatsAppDeps, "db" | "pubsub" | "gateway" | "keyWrappers"> & Partial<Pick<WhatsAppDeps, "metaGateway">>,
  payload: Record<string, unknown>,
) {
  const [chat] = await deps.db
    .select()
    .from(schema.whatsappChats)
    .where(eq(schema.whatsappChats.id, String(payload.chatId)));
  const userId = chat?.memberUserId;
  if (!chat || !userId || userId !== payload.userId) return;
  const [account] = await deps.db
    .select()
    .from(schema.whatsappAccounts)
    .where(eq(schema.whatsappAccounts.id, chat.accountId));
  if (!account) return;
  await confirmWhatsAppLink(deps, account, chat, userId);
}
