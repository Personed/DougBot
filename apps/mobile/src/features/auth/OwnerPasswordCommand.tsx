import { useAuthConfig } from "@talos/client";
import { APP_SERVICE_NAMES, passwordLinkCommands } from "@talos/client/lib/text";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { copyText, MONO } from "@/features/shared/parts";
import { haptics, Text } from "@/ui";
import { Quiet } from "./AuthFlow";

/**
 * On a server that sends no email (ADR 0158), the one way in for its owner, who has no owner above them to ask: a
 * new-password link made on the server itself (the web's twin).
 */
export function OwnerPasswordCommand({ email }: { email: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<string | null>(null);
  const commands = passwordLinkCommands(email, useAuthConfig().data?.composeService);
  const [current, old] = APP_SERVICE_NAMES;
  return (
    <>
      <Text variant="small" tone="muted" style={{ textAlign: "center" }}>
        {t("auth.forgotHere.server")}
      </Text>
      {commands.map((command) => (
        <View key={command} style={{ alignItems: "center" }}>
          <Text variant="footnote" selectable style={{ fontFamily: MONO, textAlign: "center" }}>
            {command}
          </Text>
          <Quiet
            label={t(copied === command ? "common.copied" : "common.copy")}
            onPress={() =>
              void copyText(command).then((ok) => {
                if (!ok) return;
                haptics.success();
                setCopied(command);
              })
            }
          />
        </View>
      ))}
      {commands.length > 1 ? (
        <Text variant="footnote" tone="muted" style={{ textAlign: "center" }}>
          {t("auth.forgotHere.which", { current, old })}
        </Text>
      ) : null}
      <Text variant="footnote" tone="muted" style={{ textAlign: "center" }}>
        {t("auth.forgotHere.sudo")}
      </Text>
    </>
  );
}
