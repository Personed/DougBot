import { useChannels, useDms, useSetStart } from "@talos/client";
import { Select } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "../org-context";

/**
 * "Ao abrir o app" (ADR 0108): what opens when the app starts here, for this person. It moved from Início to Ajustes ›
 * Sua conta with the redesign (docs/adr/doug-0055-redesign-vidro.md), each person's own choice beside their other
 * ones; the choice and where it is kept are the same.
 */
export function StartChoice() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const channels = useChannels(org.id);
  const dms = useDms(org.id);
  const set = useSetStart(org.id);
  const dmIds = new Set((dms.data ?? []).map((d) => d.channelId));
  const options = [
    { value: "home", label: t("home.start.home") },
    { value: "last", label: t("home.start.last") },
    ...(channels.data ?? [])
      .filter((c) => c.isMember && !dmIds.has(c.id))
      .map((c) => ({ value: `c:${c.id}`, label: `#${c.name}`, group: t("home.start.channels") })),
  ];
  const start = org.start;
  const chosen = start?.page === "channel" ? `c:${start.channelId}` : (start?.page ?? "home");
  // A channel I'm no longer in opens Início: the choice says so.
  const value = options.some((o) => o.value === chosen) ? chosen : "home";
  return (
    <Select
      size="sm"
      align="end"
      aria-label={t("home.start.label")}
      value={value}
      options={options}
      onValueChange={(v) =>
        set.mutate(
          v.startsWith("c:")
            ? { page: "channel", channelId: v.slice(2) }
            : { page: v === "last" ? "last" : "home", channelId: null },
        )
      }
    />
  );
}
