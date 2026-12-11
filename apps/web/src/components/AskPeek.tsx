import { Button } from "@talos/ui";
import { type MouseEvent, useEffect, useRef } from "react";

/** What a press in the copy can stand for in the card: its buttons, links and the rows that open something. */
const PRESSABLE = "button, a[href], [role='button'], summary";
/** What the copy can't type into: a field there is the card's, reached in the conversation. */
const FIELDS = "input, textarea, select, [contenteditable='true']";

/**
 * The card as the peek draws it: the same parts and classes, so it looks as it does in the conversation, without what
 * would make it a second card (its ids, its registration, an animation that ran, a drawing a copy can't carry).
 */
export function copyOfCard(card: HTMLElement): HTMLElement {
  const copy = card.cloneNode(true) as HTMLElement;
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    el.removeAttribute("id");
    el.removeAttribute("for");
    el.removeAttribute("aria-describedby");
    el.removeAttribute("aria-labelledby");
    el.removeAttribute("data-ask-id");
    el.removeAttribute("data-ask-mine");
    el.removeAttribute("autofocus");
    el.classList.remove("rq--flash");
    if (el.matches(PRESSABLE) || el.matches(FIELDS)) el.setAttribute("tabindex", "-1");
  }
  for (const el of copy.querySelectorAll(".rq__peek, canvas, video")) el.remove();
  return copy;
}

/** The one in the card a press in the copy stands for: the same place among the card's pressable parts. */
export function twinIn(card: HTMLElement, copy: HTMLElement, pressed: Element): HTMLElement | null {
  const place = [...copy.querySelectorAll(PRESSABLE)].indexOf(pressed);
  if (place < 0) return null;
  return card.querySelectorAll<HTMLElement>(PRESSABLE)[place] ?? null;
}

/**
 * Over the dock, while the pointer rests on the request: its card whole, kept current as the card changes, and answered
 * from here. A press in the copy presses the card's own button (the dock's rule: the card's rules hold, nothing answers
 * twice). A field can't be typed in a copy: a press on one goes to the card in the conversation (`onField`). Drawn
 * short (`.ask-peek` in ask-dock.css), with the dock's × at its corner.
 */
export function AskPeek({
  card,
  onField,
  onClose,
  closeLabel,
}: {
  card: HTMLElement;
  onField: () => void;
  /** Its ×: the dock's own, closing the request without doing it (the agent goes on without the person). */
  onClose: () => void;
  closeLabel: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = box.current;
    if (!host) return;
    const draw = () => {
      const top = host.scrollTop;
      host.replaceChildren(copyOfCard(card));
      host.scrollTop = top;
    };
    draw();
    const watch = new MutationObserver(draw);
    watch.observe(card, { childList: true, subtree: true, attributes: true, characterData: true });
    return () => watch.disconnect();
  }, [card]);
  const press = (e: MouseEvent<HTMLDivElement>) => {
    const host = box.current;
    const target = e.target as Element;
    const copy = host?.firstElementChild as HTMLElement | null;
    if (!host?.contains(target)) return;
    if (!copy) return;
    if (target.closest(FIELDS)) {
      e.preventDefault();
      onField();
      return;
    }
    const pressed = target.closest(PRESSABLE);
    if (!pressed || !copy.contains(pressed)) return;
    e.preventDefault();
    const twin = twinIn(card, copy, pressed);
    if (!twin) return;
    if ((twin as HTMLButtonElement).disabled) return;
    const fields = card.querySelectorAll(FIELDS).length;
    twin.click();
    // A press that opens a field (a refusal's why, a written answer) is finished in the card, once React drew it.
    requestAnimationFrame(() => {
      if (card.querySelectorAll(FIELDS).length > fields) onField();
    });
  };
  return (
    // A pointer's shortcut to the card: the keyboard answers through the dock's numbered options.
    <div className="ask-peek ac-glass">
      <div ref={box} className="ask-peek__card" aria-hidden="true" onClick={press} />
      <Button
        variant="ghost"
        size="sm"
        icon="close"
        iconOnly
        tabIndex={-1}
        className="ask-peek__close"
        aria-label={closeLabel}
        title={closeLabel}
        onClick={onClose}
      />
    </div>
  );
}
