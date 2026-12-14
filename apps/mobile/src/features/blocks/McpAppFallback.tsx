import type { McpAppInfo } from "@talos/ui/mcp-apps";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Button, Text } from "@/ui";
import { tapHaptic } from "../shared/parts";

/** Lines of a result a message shows before "Show more". */
const LINES = 6;
/** What the phone draws of a result: the whole answer stays on the server. */
const CHARS = 4000;

/**
 * A connected app's view on the phone (docs/adr/doug-0133-mcp-apps-inline-cards.md): the phone doesn't run its page,
 * so it shows the call's answer as text and says where the view opens.
 */
export function McpAppFallback({ app, screen = false }: { app: McpAppInfo; screen?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(screen);
  const { content, structuredContent } = app.result;
  // An answer with neither (a view that only draws) shows no braces, only where it opens.
  const said = content.map((c) => c.text).join("\n") || (structuredContent ? JSON.stringify(structuredContent) : "");
  const text = said.length > CHARS ? `${said.slice(0, CHARS)}…` : said;
  const long = text.length > 280 || text.split("\n").length > LINES;
  return (
    <View style={styles.body}>
      {text ? (
        <Text variant="footnote" tone="muted" numberOfLines={open ? undefined : LINES} selectable>
          {text}
        </Text>
      ) : null}
      {long && !open ? (
        <View style={styles.more}>
          <Button
            variant="ghost"
            size="sm"
            icon="down"
            label={t("channel.long.more")}
            onPress={() => {
              tapHaptic();
              setOpen(true);
            }}
          />
        </View>
      ) : null}
      <Text variant="footnote" tone="faint">
        {t("blocks.app.onPhone")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 8, paddingHorizontal: 14, paddingTop: 8, paddingBottom: 14 },
  more: { alignItems: "center" },
});
