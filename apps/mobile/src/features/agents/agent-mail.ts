import type { AgentInbox, AgentInboxFolder } from "@talos/client";

/*
 * The rules of an agent's own mailbox on the phone (docs/adr/doug-0134-agent-mailbox.md), the web's `AgentInbox.tsx`
 * said as plain functions: who sees it, the address's two parts, its folders and what a refusal means.
 */

/** The mailbox's folders, in the order the server keeps them (`…/mailbox/messages?folder=`). */
export const MAIL_FOLDERS: readonly AgentInboxFolder[] = ["inbox", "sent", "drafts", "archive", "trash"];

/** Shown only to who manages the agent, and only on a server with agent mailboxes (`AGENT_MAIL_DOMAIN`). */
export function mailShown(inbox: Pick<AgentInbox, "available"> | null | undefined, manages: boolean): boolean {
  return manages && Boolean(inbox?.available);
}

/**
 * What follows the agent's part of a new address: the workspace's part, fixed, then the domain (`rosa.acme@…`,
 * doug-0134 addendum 2026-12-06), or the domain alone where the server names no workspace part.
 */
export function addressTail(workspace: string | null | undefined, domain: string | null | undefined): string {
  return workspace ? `.${workspace}@${domain ?? ""}` : `@${domain ?? ""}`;
}

/** The agent's part of the server's suggestion, or nothing when the suggestion doesn't end as this workspace's. */
export function suggestedLocal(suggested: string | null | undefined, tail: string): string {
  return suggested?.endsWith(tail) ? suggested.slice(0, -tail.length) : "";
}

/** What may be typed for the agent's part: no spaces, dots or @ (the dot and the @ are the tail's). */
export const cleanLocal = (text: string) => text.replace(/[\s.@]+/g, "");

/** Which words say why an address wasn't made, by the server's code. */
export function createRefusal(code: string | undefined): "taken" | "invalid" | "createFailed" {
  if (code === "agent_mail.address_taken") return "taken";
  if (code === "agent_mail.invalid_address" || code === "invalid_request") return "invalid";
  return "createFailed";
}

/** A sender or recipient as one line: "Ana <ana@acme.com>", or the address alone. */
export const personLine = (a: { name?: string; address: string }) => (a.name ? `${a.name} <${a.address}>` : a.address);
