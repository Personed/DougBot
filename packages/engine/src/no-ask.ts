import { and, type Executor, eq, schema } from "@talos/db";

/**
 * Two asks that are never put to a person (`ask_user`, `ask_choices`), decided in code before any card: the person who
 * started the run said not to ask ("não me pergunte nada", "decide you", "don't ask me"), and a card that asks nothing
 * real (a placeholder such as "teste" with options "a" and "b", which a model posted to try the tool in production on
 * 2026-11-30). Either way the agent decides within its permissions and says what it chose.
 */

const NO_ASK =
  /\b(n[ãa]o me pergunte|sem me perguntar|n[ãa]o pergunte nada|n[ãa]o precisa perguntar|decida (?:voc[êe]|sozinho|e justifique)|don'?t ask me|do not ask me|without asking me|no me preguntes|sin preguntarme)\b/i;

/** The person's own words that started the run tell it not to ask. */
export async function toldNotToAsk(db: Executor, orgId: string, triggerMessageId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(triggerMessageId)) return false;
  const [trigger] = await db
    .select({ body: schema.messages.body, authorType: schema.messages.authorType })
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, orgId), eq(schema.messages.id, triggerMessageId)));
  return trigger?.authorType === "person" && NO_ASK.test(trigger.body);
}

/** A question with no real content: a few letters, a "test", or options that are bare letters or digits. */
export function asksNothingReal(question: string, options: readonly string[] = []): boolean {
  const q = question.trim().toLowerCase();
  const placeholder =
    /^(teste?\s*\d*|test\s*\d*|ping|x+|a|b|\.+|\?+)$/.test(q) || q.replace(/[^\p{L}\p{N}]/gu, "").length < 4;
  const bareOptions = options.length > 0 && options.every((o) => /^\s*[\p{L}\p{N}]{1,2}\s*$/u.test(o));
  return placeholder || (bareOptions && q.length < 20);
}

export const TOLD_NOT_TO_ASK =
  "Not asked: the person told you not to ask anything. Decide within your permissions, say in your reply what you chose and why, and go on with the work.";
export const ASKS_NOTHING_REAL =
  "Not asked: this card asks nothing real (a placeholder or bare letters). Don't try tools on the person: decide and go on.";
