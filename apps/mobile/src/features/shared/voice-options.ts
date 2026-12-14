import type { LiveVoiceEngine } from "@talos/client";
import {
  GEMINI_VOICE_CATALOG,
  HOUSE_VOICE_CATALOG,
  LIVE_VOICE_CATALOG,
  liveVoiceLabel,
} from "@talos/client/lib/live-voices";
import type { TFunction } from "i18next";
import type { PickOption } from "./PickerSheet";

/**
 * An engine's voices for the picker (ADR doug-0006, docs/adr/doug-0036-house-voice.md,
 * docs/adr/doug-0157-gemini-live-voice.md): each engine has its own. GPT-Live's in the app's language first.
 */
export function voiceOptions(t: TFunction, engine: LiveVoiceEngine, language: string): PickOption[] {
  if (engine === "house")
    return HOUSE_VOICE_CATALOG.map((v) => ({
      key: v.id,
      label: v.label,
      sub: t(`liveVoice.voices.${v.presentation}`),
    }));
  if (engine === "gemini")
    return GEMINI_VOICE_CATALOG.map((v) => ({
      key: v.id,
      label: v.label,
      sub: `${t(`liveVoice.voices.trait.${v.trait}`)} · ${t(`liveVoice.voices.${v.presentation}`)}`,
    }));
  const lang = language.slice(0, 2);
  return [...LIVE_VOICE_CATALOG]
    .sort((a, b) => Number(b.lang === lang) - Number(a.lang === lang))
    .map((v) => ({
      key: v.id,
      label: liveVoiceLabel(v.id),
      sub: [t(`liveVoice.voices.${v.presentation}`), v.accent ? t(`liveVoice.voices.accent.${v.accent}`) : null]
        .filter(Boolean)
        .join(" · "),
    }));
}
