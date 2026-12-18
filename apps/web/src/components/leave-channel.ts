import { type Channel, keys, useApi, useLeaveChannel } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import { useOrg } from "./org-context";

type Leaving = Pick<Channel, "id" | "name" | "visibility">;

export const LEAVE_CHANNEL_EVENT = "agentes:channel-leave";

/** Out of the channel, and off its page when it was open. */
export function useLeave() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const navigate = useNavigate();
  const router = useRouter();
  const leave = useLeaveChannel(org.id);
  const run = (channel: Leaving, then?: () => void, undo?: { label: string; run: () => void }) =>
    leave.mutate(channel.id, {
      onSuccess: () => {
        then?.();
        if (router.state.location.pathname.includes(`/c/${channel.id}`))
          void navigate({ to: "/org/$orgId", params: { orgId: org.id } });
        toast.show(t("channel.left", { channel: channel.name }), "info", undo);
      },
      onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
    });
  return { run, pending: leave.isPending };
}

/**
 * "Sair do canal": a public channel goes at once, with Desfazer in its toast, since anyone can join it again. A
 * private one asks first (`LeaveChannelDialog`): only someone in it can bring the person back.
 */
export function useLeaveChannelWithUndo() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const { run, pending } = useLeave();
  const ask = (channel: Leaving, onDone?: () => void) => {
    if (channel.visibility === "private") {
      onDone?.();
      window.dispatchEvent(new CustomEvent<Leaving>(LEAVE_CHANNEL_EVENT, { detail: channel }));
      return;
    }
    run(channel, onDone, {
      label: t("channelCategories.undo"),
      run: () =>
        void api.chat
          .join(org.id, channel.id)
          .then(async () => {
            await qc.invalidateQueries({ queryKey: keys.channels(org.id) });
            await navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: channel.id } });
          })
          .catch((e: unknown) => toast.show(errorText(t, e, i18n.language), "error")),
    });
  };
  return { run: ask, pending };
}

export type LeavingChannel = Leaving;
export type { Leaving };
