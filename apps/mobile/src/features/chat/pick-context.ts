import type { Message } from "@talos/client";
import { createContext } from "react";

/**
 * The conversation's open offer (`openPickOf`): which message it is, and what its two buttons do. "Usar" answers it
 * with the pick ("Pode usar a 1ª."), "Mudar algo" puts it in the field as the message being answered.
 */
export interface PickOffer {
  messageId: string | null;
  use: (message: Message, n: number) => void;
  change: (message: Message) => void;
}

export const PickContext = createContext<PickOffer | null>(null);
