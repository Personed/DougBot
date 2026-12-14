import type { WhatsAppOverview } from "../whatsapp/types";

/*
 * Whether WhatsApp is in sight, one rule for every place that shows it (docs/adr/doug-0001-whatsapp-numbers.md): the
 * web's rail of pages, the full sidebar's places (Modo Dev), Ferramentas and the phone app. An admin taking it out of
 * the workspace (`hiddenTools`) is checked beside it, by each screen's own list of hidden tools.
 */

type Overview = Pick<WhatsAppOverview, "on" | "manage" | "accounts" | "qr"> | null | undefined;

/** WhatsApp is on (any current server) and the person has a number, or may connect the first one. */
export function whatsappShown(overview: Overview): boolean {
  return Boolean(overview?.on) && Boolean(overview?.manage || (overview?.accounts.length ?? 0) > 0);
}

/**
 * Whether a number may be connected by QR code: the server has the gateway. An older server that doesn't say had it
 * whenever WhatsApp was on.
 */
export function whatsappQr(overview: Overview): boolean {
  return Boolean(overview?.on) && overview?.qr !== false;
}

/** What waits in WhatsApp for the person: unread messages and conversations handed to a person, on every number. */
export function whatsappWaiting(overview: Overview): number {
  if (!whatsappShown(overview)) return 0;
  return (overview?.accounts ?? []).reduce((n, a) => n + (a.unreadCount ?? 0) + (a.needsPersonCount ?? 0), 0);
}
