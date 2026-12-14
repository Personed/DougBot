import { instanceQuery, useApi } from "@talos/client";
import { LICENSE_URL } from "@talos/client/lib/about";
import { shownAddress } from "@talos/client/lib/sites";
import { useQuery } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { openLink } from "@/lib/open-link";
import { Assinatura, GroupedFooter, GroupedList, GroupedRow, Text } from "@/ui";
import { Page } from "./parts";

/**
 * TALOS's own source (AGPL-3.0 §13: whoever uses it over a network is offered the source); the server's
 * `sourceUrl` wins when it says one. Mirrors `PUBLIC_SOURCE_URL` in `@talos/client/lib/about`.
 */
export const TALOS_SOURCE_URL = "https://github.com/TALOSAPP/talos";

const link = (href: string) => (
  <Text variant="footnote" accessibilityRole="link" style={styles.link} onPress={() => openLink(href)} />
);

/**
 * Sobre o TALOS, pushed from Você: TALOS's signature, "Baseado no agentes.chat da Codari Global, LLC · AGPL-3.0" and
 * the link to the fork's source, then AGPL-3.0's Appropriate Legal Notices and the attribution the license's
 * section 7(b) term in NOTICE requires. Shown on every self-hosted server, with no setting that hides it (`showsAbout`).
 */
export function AboutPage() {
  const { t } = useTranslation();
  const instance = useQuery(instanceQuery(useApi()));
  // Before the server answers there is no address to open: the public repository's is by invitation.
  const source = instance.data ? (instance.data.sourceUrl ?? TALOS_SOURCE_URL) : null;
  return (
    <Page title={t("settings.section.about")}>
      <View style={styles.mark}>
        <Assinatura size={28} />
      </View>
      <GroupedList>
        {/* A deploy's version can be long (its `APP_VERSION`): under the label, whole. */}
        <GroupedRow label={t("settings.about.version")} sub={instance.data?.version ?? "…"} subLines={2} />
        {/* The address under its label: side by side both were cut with "…" (ui-polish 17). */}
        <GroupedRow
          label={t("mobile.brand.source")}
          sub={source ? shownAddress(source) : "…"}
          subLines={2}
          chevron
          onPress={() => source && openLink(source)}
        />
      </GroupedList>
      <GroupedFooter>
        {t("mobile.brand.basedOn")}
        {"\n\n"}
        <Trans i18nKey="settings.about.license" components={{ license: link(LICENSE_URL) }} />
        {"\n\n"}
        {t("settings.about.copyright")}
      </GroupedFooter>
    </Page>
  );
}

const styles = StyleSheet.create({
  mark: { alignItems: "center", paddingVertical: 24 },
  link: { textDecorationLine: "underline" },
});
