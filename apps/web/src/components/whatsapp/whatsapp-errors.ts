import { ApiError } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { useTranslation } from "react-i18next";
import { useExtraWords } from "./extra-words";
import { useWords } from "./words";

/*
 * Apart from the dialogs that use it, so that none of them has to import another for it: the number's settings open
 * the automatic replies, and both say what failed.
 */

/** What to say of a failed call: our own words when the gateway is what refused, the app's for anything else. */
export function useWhatsAppError() {
  const { t } = useTranslation();
  const w = useWords();
  const { errors } = useExtraWords();
  const ours: Record<string, string> = {
    "whatsapp.unavailable": w.errors.unavailable,
    "whatsapp.new_chats_limit": w.errors.newChatsLimit,
    "whatsapp.no_doug": w.errors.noDoug,
    "whatsapp.no_pix": errors.no_pix,
    "whatsapp.unheard": errors.unheard,
    "whatsapp.recording_long": errors.recording_long,
    "whatsapp.no_agent": errors.no_agent,
    "whatsapp.ai_busy": errors.ai_busy,
    "whatsapp.ai_failed": errors.ai_failed,
    "whatsapp.voice_off": errors.voice_off,
    "whatsapp.voice_unavailable": errors.voice_unavailable,
    "whatsapp.shortcut_taken": errors.shortcut_taken,
    "whatsapp.meta_unsupported": errors.meta_unsupported,
    "whatsapp.suggestion_stale": errors.suggestion_stale,
  };
  return (error: unknown) =>
    (error instanceof ApiError && error.code ? ours[error.code] : undefined) ?? errorText(t, error);
}
