import { useStoryboardPreview } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { generativeWords } from "@talos/i18n";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, Text } from "@/ui";
import { router } from "@/ui/navigation";

export function StoryboardExports({
  orgId,
  id,
  version,
  part,
  disabled,
}: {
  orgId: string;
  id: string;
  version: number;
  part: string;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation();
  const words = generativeWords(i18n.language);
  const render = useStoryboardPreview(orgId, id);
  const error = render.error ? errorText(t, render.error, i18n.language) : null;
  const fileId = render.data?.id;
  return (
    <View>
      <View style={styles.actions}>
        {(["mp4", "gif"] as const).map((format) => (
          <Button
            key={format}
            variant="ghost"
            size="sm"
            disabled={disabled || render.isPending}
            loading={render.isPending && render.variables?.format === format}
            label={`${words.preview} ${format.toUpperCase()}`}
            onPress={() => render.mutate({ version, part, format, locale: i18n.language })}
          />
        ))}
        {fileId && (
          <Button
            variant="ghost"
            size="sm"
            label={words.openPreview}
            onPress={() => router.push({ pathname: "/file/[id]", params: { id: fileId } })}
          />
        )}
      </View>
      {error && (
        <Text variant="footnote" tone="muted" accessibilityLiveRegion="polite">
          {error}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 } });
