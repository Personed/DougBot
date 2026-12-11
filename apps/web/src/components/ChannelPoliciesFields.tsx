import type { Channel, ChannelBrowserMode, ChannelInput, ChannelLeadMode } from "@talos/client";
import { Field, InfoHint, Select, Switch } from "@talos/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

export interface ChannelPolicyAgent {
  id: string;
  name: string;
  handle: string;
}

const LEAD_MODES: readonly ChannelLeadMode[] = ["inherit", "agent", "none"];
const LEAD_LABEL = {
  inherit: "channelLead.channelLeadInherit",
  agent: "channelLead.channelLeadAgent",
  none: "channelLead.channelLeadNone",
} as const satisfies Record<ChannelLeadMode, string>;

const BROWSER_MODES: readonly ChannelBrowserMode[] = ["members", "agent", "none"];
const BROWSER_LABEL = {
  members: "channelLead.browserMembers",
  agent: "channelLead.browserAgent",
  none: "channelLead.browserNone",
} as const satisfies Record<ChannelBrowserMode, string>;

/**
 * Per-channel lead, isolated memory, and fail-closed browser controls inside the channel settings dialog
 * (docs/adr/doug-0097-channel-lead-and-context.md).
 */
export function ChannelPoliciesFields({
  channel,
  memberAgents,
  leadAgents,
  disabled,
  onSave,
}: {
  channel: Channel;
  /** Active agents that are members of this channel (eligible for browser rule and channel lead). */
  memberAgents: readonly ChannelPolicyAgent[];
  /** Active agents eligible as explicit channel lead (channel members plus the workspace right hand). */
  leadAgents: readonly ChannelPolicyAgent[];
  disabled?: boolean;
  onSave: (patch: ChannelInput) => void;
}) {
  const { t } = useTranslation();
  const [leadMode, setLeadMode] = useState<ChannelLeadMode>(channel.leadMode ?? "inherit");
  const [leadAgentId, setLeadAgentId] = useState<string>(channel.leadAgentId ?? "");
  const [browserMode, setBrowserMode] = useState<ChannelBrowserMode>(channel.browserMode ?? "members");
  const [browserAgentId, setBrowserAgentId] = useState<string>(channel.browserAgentId ?? "");

  useEffect(() => {
    setLeadMode(channel.leadMode ?? "inherit");
    setLeadAgentId(channel.leadAgentId ?? "");
    setBrowserMode(channel.browserMode ?? "members");
    setBrowserAgentId(channel.browserAgentId ?? "");
  }, [channel.leadMode, channel.leadAgentId, channel.browserMode, channel.browserAgentId]);

  const handleLeadMode = (next: ChannelLeadMode) => {
    setLeadMode(next);
    if (next !== "agent") {
      setLeadAgentId("");
      onSave({ leadMode: next, leadAgentId: null });
      return;
    }
    const candidate =
      leadAgentId && leadAgents.some((a) => a.id === leadAgentId) ? leadAgentId : (leadAgents[0]?.id ?? "");
    setLeadAgentId(candidate);
    if (candidate) onSave({ leadMode: "agent", leadAgentId: candidate });
  };

  const handleLeadAgent = (id: string) => {
    setLeadAgentId(id);
    if (id) onSave({ leadMode: "agent", leadAgentId: id });
  };

  const handleBrowserMode = (next: ChannelBrowserMode) => {
    setBrowserMode(next);
    if (next !== "agent") {
      setBrowserAgentId("");
      onSave({ browserMode: next, browserAgentId: null });
      return;
    }
    const candidate =
      browserAgentId && memberAgents.some((a) => a.id === browserAgentId)
        ? browserAgentId
        : (memberAgents[0]?.id ?? "");
    setBrowserAgentId(candidate);
    if (candidate) onSave({ browserMode: "agent", browserAgentId: candidate });
  };

  const handleBrowserAgent = (id: string) => {
    setBrowserAgentId(id);
    if (id) onSave({ browserMode: "agent", browserAgentId: id });
  };

  const leadOptions = leadAgents.map((a) => ({ value: a.id, label: `${a.name} (@${a.handle})` }));
  const browserOptions = memberAgents.map((a) => ({ value: a.id, label: `${a.name} (@${a.handle})` }));

  return (
    <>
      <Field
        label={t("channelLead.channelLeadLabel")}
        id="channel-edit-lead-mode"
        hint={{
          name: t("common.about", { label: t("channelLead.channelLeadLabel") }),
          text: t("channelLead.channelLeadHelp"),
        }}
      >
        <Select<ChannelLeadMode>
          id="channel-edit-lead-mode"
          value={leadMode}
          disabled={disabled}
          onValueChange={handleLeadMode}
          options={LEAD_MODES.map((m) => ({ value: m, label: t(LEAD_LABEL[m]) }))}
        />
      </Field>
      {leadMode === "agent" && leadOptions.length > 0 && (
        <Field label={t("channelLead.chooseAgent")} id="channel-edit-lead-agent">
          <Select<string>
            id="channel-edit-lead-agent"
            value={leadAgentId}
            disabled={disabled}
            onValueChange={handleLeadAgent}
            options={leadOptions}
          />
        </Field>
      )}
      <div className="settings-rows">
        <div className="settings-row ac-actrow">
          <div className="settings-row__text ac-actrow__text">
            <span className="ac-hintline">
              <label className="settings-row__label" htmlFor="channel-edit-isolated">
                {t("channelLead.isolatedLabel")}
              </label>
              <InfoHint name={t("common.about", { label: t("channelLead.isolatedLabel") })}>
                {t("channelLead.isolatedHelp")}
              </InfoHint>
            </span>
          </div>
          <div className="settings-row__control">
            <Switch
              id="channel-edit-isolated"
              checked={Boolean(channel.isolated)}
              disabled={disabled}
              onCheckedChange={(isolated) => onSave({ isolated })}
            />
          </div>
        </div>
      </div>
      <Field
        label={t("channelLead.browserLabel")}
        id="channel-edit-browser-mode"
        hint={{
          name: t("common.about", { label: t("channelLead.browserLabel") }),
          text: t("channelLead.browserHelp"),
        }}
      >
        <Select<ChannelBrowserMode>
          id="channel-edit-browser-mode"
          value={browserMode}
          disabled={disabled}
          onValueChange={handleBrowserMode}
          options={BROWSER_MODES.map((m) => ({ value: m, label: t(BROWSER_LABEL[m]) }))}
        />
      </Field>
      {browserMode === "agent" && browserOptions.length > 0 && (
        <Field label={t("channelLead.chooseAgent")} id="channel-edit-browser-agent">
          <Select<string>
            id="channel-edit-browser-agent"
            value={browserAgentId}
            disabled={disabled}
            onValueChange={handleBrowserAgent}
            options={browserOptions}
          />
        </Field>
      )}
    </>
  );
}
