import { useRoster } from "@talos/client";
import { Button, Dialog, DialogFooter } from "@talos/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LEAVE_CHANNEL_EVENT, type Leaving, useLeave } from "./leave-channel";
import { useOrg } from "./org-context";

export type { LeavingChannel } from "./leave-channel";

/** The question before leaving a private channel, once for the whole app; the last person out archives it. */
export function LeaveChannelDialog({ initialChannel = null }: { initialChannel?: Leaving | null } = {}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [channel, setChannel] = useState<Leaving | null>(initialChannel);
  const { run, pending } = useLeave();
  const roster = useRoster(org.id, channel?.id ?? "", channel !== null);
  // The channel asked about stays drawn while the dialog closes.
  const last = useRef<Leaving | null>(channel);
  if (channel) last.current = channel;
  useEffect(() => {
    const onAsk = (e: Event) => setChannel((e as CustomEvent<Leaving>).detail);
    window.addEventListener(LEAVE_CHANNEL_EVENT, onAsk);
    return () => window.removeEventListener(LEAVE_CHANNEL_EVENT, onAsk);
  }, []);
  const alone = (roster.data ?? []).filter((m) => m.type !== "agent").length === 1;
  const shown = last.current;
  return (
    <Dialog
      open={channel !== null}
      onOpenChange={(o) => !o && !pending && setChannel(null)}
      title={t("channel.leaveTitle", { channel: shown?.name ?? "" })}
      description={t(alone ? "channel.leaveLast" : "channel.leavePrivate")}
      closeLabel={t("common.close")}
      width={440}
    >
      <DialogFooter>
        <Button variant="ghost" onClick={() => setChannel(null)} disabled={pending}>
          {t("common.cancel")}
        </Button>
        <Button
          variant="danger"
          loading={pending}
          disabled={roster.isLoading}
          onClick={() => shown && run(shown, () => setChannel(null))}
        >
          {t(alone ? "channel.leaveLastConfirm" : "channel.leaveConfirm")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
