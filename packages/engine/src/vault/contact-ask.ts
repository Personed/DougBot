/**
 * A question for contact details the Vault may already hold (ADR 0144 §12): `ask_user` and `browser_ask_person` hold
 * it once in a run, with a hint to look, when the agent may see the Vault, the run has a contact it may use and
 * nothing looked yet. It never refuses twice, never holds a choice, a sign-in or a code, and any failure lets the
 * question through.
 */
import { and, eq, or, schema, sql } from "@talos/db";
import { addRunStep } from "../runs";
import { VAULT_LIST_TOOL } from "../tools/scopes";
import type { ToolContext } from "../tools/types";
import { runHasVaultContact } from "./agents";
import { maySeeVault } from "./contact-fill";
import type { VaultDeps } from "./service";

const { agentRunSteps, vaultItems, vaultUses } = schema;

/**
 * What the run reads in place of its question, once. The tool's name is written out rather than read from
 * `tools/scopes.ts`: this module sits inside that one's import cycle, and a constant read at load came out
 * uninitialized. `vault-contact-fill.test.ts` holds the two names equal.
 */
export const VAULT_CONTACT_HINT = `Not asked yet: the Vault has contact details shared with you for this request, and you haven't looked in it. Call vault_list (kind: "contact"), fill in every field it already holds (a \`fill_contact\` step with the contact's id in browser_do or person_browser_do, or \`fill\`), and ask only for what is missing. If you need something the Vault doesn't hold, ask again: it goes through.`;

/** The text without accents or case, with "e-mail" as one word. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\be[\s-]mail/g, "email")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** A sign-in, a code, a key, a card or a step on the person's own device: not a question for contact details. */
const OTHER_STEP =
  /\b(codigo|code|senha|password|passcode|pin|otp|2fa|mfa|sms|two factor|two step|dois fatores|duas etapas|verification|verificacao|authentication|autenticacao|authenticator|autenticador|captcha|qr|passkey|usuario|username|user name|acesso|login|log in|sign in|signin|entrar|logar|token|cartao|card|cvv|enviamos|enviad[oa]s?|recebeu|received|sent (to )?(you|your)|\d (digits?|digitos?)|(on|from) your (phone|mobile)|no (seu )?celular)\b/;
const PLACE_CODE = /\b(zip code|postal code|post code|codigo postal|country code)\b/g;
/** Words that ask the person to say or type something. */
const ASKS =
  /\b(qual|quais|informe|informa|informar|preciso|precisamos|me (passa|passe|diga|diz|informa|informe|manda|mande|envia|envie|confirma|confirme)|(pode|poderia|consegue) (me )?(passar|informar|dizer|mandar|enviar|confirmar|preencher|digitar)|digite|preencha|preencher|insira|coloque|escreva|what s|whats|what is|what are|which|i need|we need|need your|may i have|(could|can|would) you (please )?(give|share|send|tell|provide|confirm|type|fill|enter|write)|please (give|share|send|tell|provide|confirm|type|fill|enter|write)|send me|give me|tell me|provide|fill (in|out)|enter|type)\b/;
/** Details nothing else is called by. */
const DETAILS =
  /\b(cpf|cnpj|cep|zip code|zipcode|postal code|post code|postcode|codigo postal|tax id|vat (number|id)|full name|nome completo|sobrenome|last name|surname|razao social|phone number|email address|numero (de|do) (telefone|celular|whatsapp)|telefone de contato|email de contato|contact (email|phone|details|info|information)|dados de contato|dados pessoais|dados cadastrais|dados (de|para) (o )?(cadastro|faturamento|entrega|cobranca)|(personal|billing|shipping) (details|information|info)|(home|shipping|billing|mailing|delivery|street) address|endereco (completo|comercial|residencial|de entrega|de cobranca|para entrega)|company name|nome da empresa|your details|seus dados)\b/;
/** Someone's own: "your address", "o seu telefone". */
const THEIRS =
  /\b(seu|sua|seus|suas|teu|tua|your) (\w+ )?(nome|email|telefone|celular|whatsapp|endereco|name|phone|mobile|address)\b/;
/** "Qual é o endereço?", "What's the phone?". */
const WHICH_IS =
  /\b(qual|quais|what s|whats|what is) (e )?(o |a |the )?(endereco|telefone|celular|email|address|phone)\b(?! (do |da |of |for )?(arquivo|file|template|modelo|assunto|subject|campanha|campaign|servidor|server))/;

/** Whether a question or an instruction asks the person for contact details a form would need. */
export function asksForContactDetails(text: string): boolean {
  const said = plain(text);
  if (!said || OTHER_STEP.test(said.replace(PLACE_CODE, " "))) return false;
  const asks = ASKS.test(said);
  const words = said.split(" ").length;
  if (asks && (THEIRS.test(said) || WHICH_IS.test(said))) return true;
  // "Seu telefone?", "Your address?": someone's own detail, and nothing else.
  if (words <= 3 && THEIRS.test(said)) return true;
  if (!DETAILS.test(said)) return false;
  // "CNPJ?", "Qual CEP?": a few words that name a detail ask for it.
  return asks || words <= 5;
}

/**
 * The hint to answer a question for contact details with, or null to ask it: the Vault is looked at first, once.
 * Held at most once in a run, and never after the run looked in the Vault or used one of its contacts.
 */
export async function holdForVaultContact(
  vault: VaultDeps | undefined,
  ctx: ToolContext,
  tool: string,
  text: string,
): Promise<string | null> {
  if (!vault || !ctx.runId || !asksForContactDetails(text)) return null;
  try {
    const [looked] = await ctx.db
      .select({ id: agentRunSteps.id })
      .from(agentRunSteps)
      .where(
        and(
          eq(agentRunSteps.orgId, ctx.orgId),
          eq(agentRunSteps.runId, ctx.runId),
          or(
            and(eq(agentRunSteps.kind, "tool_call"), sql`${agentRunSteps.data}->>'name' = ${VAULT_LIST_TOOL}`),
            and(eq(agentRunSteps.kind, "context"), sql`${agentRunSteps.data}->>'vaultContactHint' is not null`),
          ),
        ),
      )
      .limit(1);
    if (looked) return null;
    const [used] = await ctx.db
      .select({ id: vaultUses.id })
      .from(vaultUses)
      .innerJoin(vaultItems, eq(vaultItems.id, vaultUses.itemId))
      .where(and(eq(vaultUses.orgId, ctx.orgId), eq(vaultUses.runId, ctx.runId), eq(vaultItems.kind, "contact")))
      .limit(1);
    if (used) return null;
    if (!(await maySeeVault(ctx))) return null;
    if (!(await runHasVaultContact(vault, { orgId: ctx.orgId, agentId: ctx.agentId, runId: ctx.runId }))) return null;
    await addRunStep(ctx.db, { id: ctx.runId, orgId: ctx.orgId }, "context", { vaultContactHint: tool });
    return VAULT_CONTACT_HINT;
  } catch {
    return null;
  }
}
