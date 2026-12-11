import { composes, typingInField } from "@talos/ui/boot";

/**
 * What a person types while arriving in a new workspace, before the message box can take it: under the "workspace
 * ready" curtain, or into the beta notice (ADR 0160, addendum 2026-12-03). Nothing typed is dropped: it goes into the
 * conversation's box, or waits here until that box is on screen.
 */
let held = "";
let box: ((chars: string) => void) | null = null;
let wrote = false;

/** A key that writes a character, never a shortcut or a step of an input method. */
export const writes = (e: KeyboardEvent) =>
  e.key.length === 1 && !e.metaKey && (!e.ctrlKey || e.getModifierState("AltGraph")) && !composes(e);

/** A new arrival starts: nothing held, nothing written yet. */
export function resetArrivalTyping() {
  held = "";
  wrote = false;
}

/** The person wrote something since this arrival started. */
export const wroteOnArrival = () => wrote;

/** `chars` typed outside any box: into the conversation's, now or when it shows. */
export function typeAhead(chars: string) {
  wrote = true;
  if (box) box(chars);
  else held += chars;
}

/** The conversation's box on screen takes what is held and what comes. `into("")` only asks it to take the focus. */
export function takeTypeAhead(into: (chars: string) => void) {
  box = into;
  if (held) {
    const chars = held;
    held = "";
    into(chars);
  }
  return () => {
    if (box === into) box = null;
  };
}

/** The cursor back in the conversation's box (the beta notice closed). */
export const focusArrivalBox = () => box?.("");

/** Listens while the curtain covers the page: keys typed in no field are kept for the box. Returns its removal. */
export function keepTypingUnderCurtain() {
  const onKey = (e: KeyboardEvent) => {
    if (!writes(e)) return;
    if (typingInField(e.target)) {
      wrote = true;
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    typeAhead(e.key);
  };
  window.addEventListener("keydown", onKey, true);
  return () => window.removeEventListener("keydown", onKey, true);
}
