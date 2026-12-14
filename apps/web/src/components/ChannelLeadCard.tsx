import { type OrgChannelLeadMode, useChannelLeadMode, useSetChannelLeadMode } from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { Card, CardHeader, Field, Select, SettingNote } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

const MODES: readonly OrgChannelLeadMode[] = ["off", "explicit", "doug_default"];

const MODE_LABEL = {
  off: "channelLead.modeOff",
  explicit: "channelLead.modeExplicit",
  doug_default: "channelLead.modeDougDefault",
} as const satisfies Record<OrgChannelLeadMode, string>;

/**
 * Configurações › Geral: workspace channel lead rollout mode (docs/adr/doug-0097-channel-lead-and-context.md).
 * Defaults to `off` everywhere so existing workspaces stay unchanged until enabled.
 */
export function ChannelLeadCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const allowed = can(org, "configure") || can(org, "manage_channels");
  const view = useChannelLeadMode(org.id, allowed).data;
  const set = useSetChannelLeadMode(org.id);
  const toast = useToast();
  if (!view) return null;
  const title = t("channelLead.title");
  return (
    <Card aria-labelledby="sec-channel-lead">
      <CardHeader
        id="sec-channel-lead"
        icon="agent"
        title={title}
        hint={{ name: t("common.about", { label: title }), text: t("channelLead.help") }}
      />
      <Field label={t("channelLead.modeLabel")} id="set-channel-lead-mode">
        <Select<OrgChannelLeadMode>
          id="set-channel-lead-mode"
          value={view.mode}
          disabled={!view.canEdit || set.isPending}
          onValueChange={(mode) => set.mutate(mode, { onError: () => toast.show(t("channelLead.failed"), "error") })}
          options={MODES.map((m) => ({ value: m, label: t(MODE_LABEL[m]) }))}
        />
      </Field>
      {!view.canEdit && (
        <SettingNote icon="lock" quiet>
          {t("channelLead.adminsOnly")}
        </SettingNote>
      )}
    </Card>
  );
}
