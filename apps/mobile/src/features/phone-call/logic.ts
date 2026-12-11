import { ApiError, type PhoneCall, type PhoneCallRequest } from "@talos/client";

/**
 * The pure side of asking Doug for a phone call (docs/adr/doug-0035-phone-calls.md; the routes are the web's,
 * `POST …/phone-calls`, `GET …/phone-calls/ready`, `/account/phone`, called through `@talos/client`'s shared hooks):
 * the form's request, the number rule, the server's refusals in lay words and the words Doug gets from a server
 * that has no call route yet.
 */

/** A finished call: nothing more will change. */
export const callOver = (s: PhoneCall["status"]) => s === "ended" || s === "failed";

/** A number as the phone line takes it: digits with the country code, "+" first ("+55 11 99999-8888" → "+5511999998888"). */
export function phoneNumberOf(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, "");
  const plus = digits.startsWith("+");
  const only = digits.replace(/\+/g, "");
  if (only.length < 8 || only.length > 15) return null;
  return plus ? `+${only}` : only.length >= 12 ? `+${only}` : null;
}

/** What the sheet's form holds. */
export interface CallForm {
  mode: "me" | "someone";
  /** "Me ligue": the person's own number as typed (kept on their account once sent). */
  mine: string;
  number: string;
  name: string;
  about: string;
  /** The conversation it was asked from: the call's card goes there. */
  channelId?: string | null;
}

/**
 * The form as the server's request (`POST …/phone-calls`): `me` sends the person's number only when one is typed (the
 * server keeps it, and calls the kept one with none), `other` the number, an optional name and what it is for. A
 * problem with the form is a word key, said before anything is sent.
 */
export function callRequestOf(
  form: CallForm,
): { request: PhoneCallRequest } | { problem: "badNumber" | "needPurpose" } {
  const about = form.about.trim() || null;
  const channelId = form.channelId ?? null;
  if (form.mode === "me") {
    const typed = form.mine.trim();
    const to = typed ? phoneNumberOf(typed) : null;
    if (typed && !to) return { problem: "badNumber" };
    return { request: { target: "me", to, about, channelId } };
  }
  const to = phoneNumberOf(form.number);
  if (!to) return { problem: "badNumber" };
  if (!about) return { problem: "needPurpose" };
  return { request: { target: "other", to, name: form.name.trim() || null, about, channelId } };
}

/** The server's refusal of a call, as the sheet says it (a word key under `mobile.vidro.phone`). */
export function callProblemOf(error: unknown): string {
  const code = error instanceof ApiError ? error.code : "";
  switch (code) {
    case "phone.number_needed":
      return "numberNeeded";
    case "phone.number_invalid":
      return "badNumber";
    case "phone.not_allowed":
      return "notAllowed";
    case "phone.no_line":
      return "noLine";
    case "phone.engine":
    case "phone.no_wallet":
    case "phone.no_credits":
      return "noCredits";
    case "phone.takeover_unsupported":
      return "takeoverUnsupported";
    case "phone.call_ended":
      return "callEnded";
    case "rate_limited":
      return "tooMany";
    default:
      return "failed";
  }
}

/**
 * A server with no call route (an older one, or one with no phone feature): 404 or 405 on the call's own routes. Then
 * the same request goes to Doug as a message, and he places the call with his own `phone_call` tool after the
 * person's approval.
 */
export const callRouteMissing = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 405);

/** The words Doug gets when the route isn't there: the same request, as a person would write it. */
export function askAsMessage(request: PhoneCallRequest, myNumber: string | null, lang: "pt" | "en"): string {
  const number = request.to ?? myNumber ?? "";
  const named = request.name ? `${request.name} (${number})` : number;
  const who =
    request.target === "me"
      ? lang === "pt"
        ? `Me liga no ${number}`
        : `Call me at ${number}`
      : lang === "pt"
        ? `Liga para ${named}`
        : `Call ${named}`;
  const about = request.about?.trim();
  return about ? `${who}. ${lang === "pt" ? "Sobre" : "About"}: ${about}` : who;
}
