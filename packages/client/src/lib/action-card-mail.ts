import type { WorkspaceActionCard } from "../api/types";

/** The addresses of one of the server's words ("a@example.com, b@example.com"). */
export const listed = (word: string | undefined) => (word ? word.split(", ").filter(Boolean) : []);

/** Whom an applied card's emails were for: an invitation sent, sent again, or a request let in. */
export const mailedBy = (card: WorkspaceActionCard): string[] => {
  if (card.state !== "applied") return [];
  const { action, words } = card.params;
  if (action === "invite_people") return listed(words.invited);
  if (action === "resend_invitation" || (action === "decide_join_request" && words.variant === "approve"))
    return listed(words.email);
  return [];
};

/** Whether a card sent email at all: whoever may invite then reads how its invitations stand. */
export const cardSendsMail = (card: WorkspaceActionCard) => mailedBy(card).length > 0;
