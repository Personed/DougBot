import { type WhatsAppMessage, whatsappFileUrl } from "@talos/client";
import { memo, type ReactNode, useCallback } from "react";
import { useOrgId } from "../shared/hooks";
import { VoicePlayer } from "../voice/VoicePlayer";
import { ownFile } from "./logic";
import { useWhatsAppWords } from "./words";

/**
 * A WhatsApp voice message, on the app's one voice note (`VoicePlayer`, the same as the app's own conversations): the
 * round glass play button, WhatsApp's own loudness as rounded bars filling lime as it plays, the dot where it is (tap
 * or drag the wave to go there), its length under it beside the time and ticks, and the sender's photo, which gives way
 * to the speed while it plays. It loads as an M4A: WhatsApp's are Ogg Opus, which an iPhone's player can't open (the
 * server makes the copy once and serves it in pieces; docs/adr/doug-0034-whatsapp-files.md, addendum 2026-11-21).
 */
export const VoiceNote = memo(function VoiceNote({
  message: m,
  accountId,
  face,
  stamp,
  who,
}: {
  message: WhatsAppMessage;
  accountId: string;
  face: ReactNode;
  stamp: ReactNode;
  /** Who sent it: the lock screen's title while it plays. */
  who?: string;
}) {
  const w = useWhatsAppWords();
  const orgId = useOrgId();
  const load = useCallback(
    async () => ownFile((base) => whatsappFileUrl(orgId, accountId, m.id, base, { as: "m4a" })),
    [orgId, accountId, m.id],
  );
  return (
    <VoicePlayer
      id={m.id}
      durationMs={(m.media?.seconds ?? 0) * 1000}
      levels={m.wave}
      mine={m.fromMe}
      load={load}
      stamp={stamp}
      aside={face}
      title={who ? `${w.kind.audio} · ${who}` : w.kind.audio}
    />
  );
});
