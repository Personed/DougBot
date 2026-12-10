/** What became of invitation emails, as the app's invitation routes answer it (packages/engine email/delivery.ts). */
import {
  type EmailDelivery,
  emailDeliveries,
  invitationDeliveries,
  type QueuedEmail,
  settledEmailDeliveries,
  settledInvitationDeliveries,
} from "@dougbot/engine/email/delivery";
import { z } from "@hono/zod-openapi";
import type { AppDeps } from "./context";

export const InvitationEmail = z.enum(["sending", "sent", "retrying", "failed"]).openapi("InvitationEmailState", {
  description:
    "What became of the invitation's last email: `sending` (no answer yet), `sent` (the mail server took it), " +
    "`retrying` (an attempt failed, another comes) or `failed` (it won't go: the link has to be handed over). " +
    "Absent on a server that sends no email, or with no email queued.",
});

type Sent = { id: string; expiresAt: Date };

/** Each invitation's delivery now; nothing where no email goes out. */
export async function emailStates(deps: AppDeps, orgId: string, invitations: readonly Sent[]) {
  if (deps.adapters.email.delivers !== true) return new Map<string, EmailDelivery>();
  return invitationDeliveries(deps.db, orgId, invitations);
}

/**
 * After queueing: wakes the workers and waits for each email's first answer, so the screen never says one was sent that
 * the mail server refused. Without workers in this process there is nothing to wait for.
 */
export async function emailStatesAfterSending(deps: AppDeps, orgId: string, sent: readonly Sent[]) {
  deps.wakeWorkers?.();
  if (deps.adapters.email.delivers !== true) return new Map<string, EmailDelivery>();
  const read = deps.wakeWorkers ? settledInvitationDeliveries : invitationDeliveries;
  return read(deps.db, orgId, sent);
}

/**
 * What became of the email an approval queued, waited for as above: nothing when the mail server took it (or, with no
 * workers here, hasn't been asked yet), else its `delivery`.
 */
export async function approvalEmailGap(deps: AppDeps, orgId: string, queued: QueuedEmail) {
  deps.wakeWorkers?.();
  const read = deps.wakeWorkers ? settledEmailDeliveries : emailDeliveries;
  const delivery = (await read(deps.db, orgId, [queued.key])).get(queued.key);
  return delivery === "sent" || (delivery === "sending" && !deps.wakeWorkers) ? undefined : delivery;
}
