import type { Message } from "@talos/client";
import { voiceAudioGone, voiceAudioUrl, voiceExpired, voiceOf } from "@talos/client/lib/voice";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet } from "react-native";
import { appHeaders, authedFetch, lastCookie } from "@/lib/auth";
import { serverUrl } from "@/lib/server";
import { Text } from "@/ui";
import { useOrgId } from "../shared/hooks";
import { spokenWords } from "./logic";
import { VoicePlayer } from "./VoicePlayer";

/** Past this many characters the first line is cut, so "Ver tudo" is offered without measuring the text. */
const ONE_LINE = 40;
/** The list recycles rows: what a message had open, and which recordings the server no longer keeps, live outside. */
const opened = new Set<string>();
const expired = new Set<string>();

/**
 * A voice message in the app's conversations (ADR 0100), on the one voice note of the app (`VoicePlayer`): mine on my
 * bubble's glass, anyone else's on the neutral glass, with one line of its words under the wave that a tap opens. A
 * recording the server no longer keeps stays as a dimmed wave with its words.
 */
export const VoiceMessage = memo(function VoiceMessage({
  message,
  mine = false,
}: {
  message: Message;
  mine?: boolean;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const voice = voiceOf(message.meta);
  const clipId = voice?.clipId ?? "";
  const [gone, setGone] = useState(() => expired.has(clipId) || Boolean(voice && voiceExpired(voice)));
  const [open, setOpen] = useState(() => opened.has(message.id));
  // A recycled row takes on another message.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the row shows another recording
  useEffect(() => {
    setGone(expired.has(clipId) || Boolean(voice && voiceExpired(voice)));
    setOpen(opened.has(message.id));
  }, [clipId, message.id]);

  // A player says nothing of why a file failed: the server is asked first.
  const load = useCallback(async () => {
    const url = voiceAudioUrl(orgId, clipId, serverUrl());
    if (await voiceAudioGone(url, authedFetch as typeof fetch)) return "gone" as const;
    return { uri: url, headers: appHeaders(lastCookie()) };
  }, [orgId, clipId]);
  const lose = useCallback(() => {
    expired.add(clipId);
    setGone(true);
  }, [clipId]);

  const words = useMemo(() => spokenWords(message), [message]);
  if (!voice) return null;
  const more = words && !open && (words.length > ONE_LINE || words.includes("\n"));
  const flip = () => {
    if (open) opened.delete(message.id);
    else opened.add(message.id);
    setOpen(!open);
  };
  return (
    <VoicePlayer
      id={clipId}
      durationMs={voice.durationMs}
      levels={voice.peaks}
      mine={mine}
      framed
      load={load}
      onGone={lose}
      disabled={Boolean(message.local)}
      gone={gone}
      goneText={t("voice.expired")}
      below={
        words ? (
          <Pressable
            onPress={flip}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={open ? t("voice.hideText") : t("voice.showText")}
            hitSlop={8}
            style={styles.words}
          >
            <Text variant="small" tone="muted" numberOfLines={open ? undefined : 1} selectable={open}>
              {words}
            </Text>
            {more ? (
              <Text variant="footnote" tone="faint" numberOfLines={1}>
                {t("mobile.voice.seeAll")}
              </Text>
            ) : null}
          </Pressable>
        ) : null
      }
    />
  );
});

const styles = StyleSheet.create({
  words: { paddingBottom: 2, gap: 2 },
});
