import { randomInt, randomUUID } from "node:crypto";
import { bareJid } from "@talos/adapters";
import { and, type Database, eq, gt, like, schema } from "@talos/db";
import { appLocale } from "@talos/i18n/locale";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { NotFoundError } from "../errors";
import { getMembership } from "../organizations";
import {
  accountToken,
  gatewayOrNull,
  inSendTurn,
  publishWhatsAppChanged,
  type WhatsAppAccountRow,
  type WhatsAppDeps,
} from "./accounts";
import { forgetCustomerHandoff } from "./contacts";
import { storeWhatsAppMessage } from "./inbound";
import { accountAllowedOrgIds, setSharedMemberOrg } from "./shared";

/**
 * A person says which WhatsApp is theirs from the phone itself (docs/adr/doug-0043-doug-on-whatsapp.md, addendum
 * 2026-12-08): signed in, they get a one-use code (`makeWhatsAppLinkCode`, the agents' `whatsapp_link_me`); sent from
 * their WhatsApp to any of the workspace's numbers, it links that one-to-one conversation to them
 * (`claimWhatsAppLinkCode`). Both ends are proven, the account by its session and the phone by sending, so it needs
 * nobody else: the same as the person choosing themselves in "Quem é este contato".
 */

/** How long a code holds. */
export const WHATSAPP_LINK_CODE_MINUTES = 15;
/** Letters and digits nobody misreads on a phone (no 0/O, 1/I/L). */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;
/** A code as typed or pasted: `DOUG-` and its six characters, anywhere in the message, any case. */
const CODE_IN_TEXT = new RegExp(`\\bDOUG-([${ALPHABET}]{${CODE_LENGTH}})\\b`, "i");

/** What the claim reads and answers with; without a gateway or keys it links and stays silent. */
type LinkDeps = Pick<WhatsAppDeps, "db" | "pubsub"> &
  Partial<Pick<WhatsAppDeps, "gateway" | "metaGateway" | "keyWrappers">>;

const keyOf = (orgId: string, code: string) => `whatsapp-link:${orgId}:${code.toUpperCase()}`;

/** A new code for this member of this workspace; their earlier ones stop working. */
export async function makeWhatsAppLinkCode(db: Database, orgId: string, userId: string, now = Date.now()) {
  if (!(await getMembership(db, userId, orgId))) throw new NotFoundError("Not a member of this workspace");
  const code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  const expiresAt = new Date(now + WHATSAPP_LINK_CODE_MINUTES * 60_000);
  await db.transaction(async (tx) => {
    await tx
      .delete(schema.verifications)
      .where(
        and(like(schema.verifications.identifier, `whatsapp-link:${orgId}:%`), eq(schema.verifications.value, userId)),
      );
    await tx
      .insert(schema.verifications)
      .values({ id: randomUUID(), identifier: keyOf(orgId, code), value: userId, expiresAt });
  });
  return { code: `DOUG-${code}`, expiresAt };
}

const DONE = {
  en: (name: string, orgName?: string) =>
    orgName
      ? `Done, ${name}: this WhatsApp is now yours in workspace *${orgName}*. Send */ws* anytime to switch workspaces.`
      : `Done, ${name}: this WhatsApp is now yours in the workspace. What you write here counts as you.`,
  "pt-BR": (name: string, orgName?: string) =>
    orgName
      ? `Pronto, ${name}: este WhatsApp agora é seu no workspace *${orgName}*. Envie */ws* quando quiser trocar de workspace.`
      : `Pronto, ${name}: este WhatsApp agora é seu no workspace. O que você escrever aqui vale como você.`,
};

/**
 * A message that carries a live code links its one-to-one conversation to the code's person and answers it; a
 * group, a used or expired code, or a person no longer a member links nothing and the message goes on as any other.
 * On a shared number (docs/adr/doug-0172-shared-doug-whatsapp.md), codes from any workspace sharing the number work
 * and set that workspace as active for the person. Answers whether it was linked (then nobody else answers it).
 */
export async function claimWhatsAppLinkCode(
  deps: LinkDeps,
  account: WhatsAppAccountRow,
  chatId: string,
  text: string,
  now = Date.now(),
): Promise<boolean> {
  const found = CODE_IN_TEXT.exec(text);
  if (!found?.[1]) return false;
  const allowedOrgIds = await accountAllowedOrgIds(deps.db, account);
  let taken: { userId: string } | undefined;
  let targetOrgId = account.orgId;
  for (const candidateOrgId of allowedOrgIds) {
    const identifier = keyOf(candidateOrgId, found[1]);
    // One use: taken by the delete, so two messages with it link once.
    const [row] = await deps.db
      .delete(schema.verifications)
      .where(and(eq(schema.verifications.identifier, identifier), gt(schema.verifications.expiresAt, new Date(now))))
      .returning({ userId: schema.verifications.value });
    if (row) {
      taken = row;
      targetOrgId = candidateOrgId;
      break;
    }
  }
  if (!taken) return false;
  const [chat] = await deps.db.select().from(schema.whatsappChats).where(eq(schema.whatsappChats.id, chatId));
  if (!chat || chat.group || chat.accountId !== account.id) return false;
  if (!(await getMembership(deps.db, taken.userId, targetOrgId))) return false;
  await deps.db
    .update(schema.whatsappChats)
    .set({ memberUserId: taken.userId, portalClient: null })
    .where(eq(schema.whatsappChats.id, chat.id));
  await forgetCustomerHandoff(deps, account, { ...chat, memberUserId: taken.userId });
  let sharedOrgName: string | undefined;
  if (allowedOrgIds.length > 1) {
    await setSharedMemberOrg(deps.db, account.id, taken.userId, targetOrgId);
    const [org] = await deps.db
      .select({ name: schema.organizations.name })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, targetOrgId));
    sharedOrgName = org?.name;
  }
  await recordAudit(deps.db, {
    orgId: targetOrgId,
    ...actingFor(taken.userId),
    action: "whatsapp.contact_set",
    target: { type: "whatsapp_chat", id: chat.id },
    details: {
      accountId: account.id,
      from: { member: chat.memberUserId, client: chat.portalClient },
      to: { member: taken.userId, client: null },
      by: "code",
    },
  });
  await publishWhatsAppChanged(deps, account, { chatId: chat.id, also: [taken.userId] });
  await confirmWhatsAppLink(deps, account, chat, taken.userId, sharedOrgName).catch(() => {});
  return true;
}

/** The answer on WhatsApp, in the person's language: by a code here, or after the app's yes (`ask-member.ts`). */
export async function confirmWhatsAppLink(
  deps: LinkDeps,
  account: WhatsAppAccountRow,
  chat: typeof schema.whatsappChats.$inferSelect,
  userId: string,
  sharedOrgName?: string,
) {
  const gateway = gatewayOrNull(deps, account);
  if (!gateway || !deps.keyWrappers) return;
  const [user] = await deps.db
    .select({ name: schema.users.name, locale: schema.users.locale })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  // Portuguese unless their app speaks another language: English then.
  const locale = user?.locale ? appLocale([user.locale]) : "pt-BR";
  const text = (locale === "pt-BR" ? DONE["pt-BR"] : DONE.en)(user?.name.split(" ")[0] || "", sharedOrgName);
  const token = await accountToken({ keyWrappers: deps.keyWrappers }, account);
  const sent = await inSendTurn(account, chat.jid, () => gateway.sendText(token, { to: chat.jid, text }));
  const stored = await storeWhatsAppMessage(deps.db, account, {
    id: sent.id,
    chat: bareJid(chat.jid),
    sender: account.jid ?? "",
    senderName: account.pushName,
    fromMe: true,
    group: false,
    groupName: "",
    at: sent.at,
    kind: "text",
    text,
    replyTo: null,
    media: null,
    raw: { _linkCode: true },
  });
  // The gateway's own event for it may have come first and read as a person writing from the phone.
  if (!stored.fresh) {
    await deps.db
      .update(schema.whatsappChats)
      .set({ personAt: chat.personAt })
      .where(eq(schema.whatsappChats.id, chat.id));
  }
}
