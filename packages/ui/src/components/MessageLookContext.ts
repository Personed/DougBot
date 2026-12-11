import { createContext } from "react";

/**
 * How the rows under it are drawn. Every row reads it, so a view sets it once: `comfortable` keeps my rows on the right
 * in a gray bubble, `left` draws them as anyone's, `bubbles` puts everyone's words in a bubble, `compact` is one line a
 * row. No provider: `comfortable`.
 */
export interface MessageLook {
  style: "comfortable" | "left" | "bubbles" | "compact";
  /** My bubbles in `bubbles`: a tint of `mine`, or `mine` itself. */
  tone: "light" | "strong";
  /** The color of my bubbles in `bubbles`. */
  mine: string;
  /**
   * False where the name says nothing (a DM's two speakers): `bubbles` leaves it to screen readers. A row with no bubble
   * (a card alone) keeps it, ahead of its time, as anywhere else: a time alone beside a face reads as a broken line.
   */
  names: boolean;
  /** False where the sides say who spoke (a DM with mine on the right): the other side's rows show no face. */
  faces?: boolean;
}

export const MessageLookContext = createContext<MessageLook | null>(null);
