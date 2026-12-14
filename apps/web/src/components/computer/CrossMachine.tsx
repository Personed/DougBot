import type { AccountMachine, MachineLink } from "@talos/client";
import { useAccountMachines, useLinkMachine, useMachineLinks } from "@talos/client";
import { agentComputer, type ChannelComputer, spansComputers } from "@talos/client/lib/channel-machines";
import { errorText } from "@talos/client/lib/errors";
import { computerKind } from "@talos/client/lib/machines";
import { Button, ComputerPortrait, GroupHeading, List } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { useChannelMachineMembers, useChannelMachines } from "./agent-machine";
import "./cross-machine.css";

/**
 * Agents on several computers of one account (docs/adr/doug-0160-cross-machine-agent-channels.md §3): the
 * conversation's computers in its header, the computer beside each agent in its members, and a person's own computers
 * from their other workspaces brought in from Settings › Devices.
 */

/** "PC · online": one quiet label per computer, shown only when the conversation's agents span two or more. */
export function ChannelComputers({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const computers = useChannelMachines(org.id, channelId);
  if (!spansComputers(computers)) return null;
  return (
    <ul className="channel-computers" aria-label={t("crossMachine.channelLabel")}>
      {computers.map((c) => (
        <ComputerChip key={c.id} computer={c} />
      ))}
    </ul>
  );
}

function ComputerChip({ computer: c }: { computer: ChannelComputer }) {
  const { t } = useTranslation();
  const state = t(c.online ? "crossMachine.online" : "crossMachine.offline");
  return (
    <li className="ac-tag channel-computers__chip" data-online={c.online || undefined}>
      <span className="channel-computers__dot" aria-hidden="true" />
      <span className="channel-computers__name">{c.name}</span>
      <span className="channel-computers__state">· {state}</span>
    </li>
  );
}

/** The computer beside an agent of the conversation, when its agents span several. */
export function AgentComputerBadge({ channelId, agentId }: { channelId: string; agentId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const members = useChannelMachineMembers(org.id, channelId);
  const computer = agentComputer(members, agentId);
  if (!computer) return null;
  return (
    <span
      className="agent-computer-badge"
      data-online={computer.online || undefined}
      title={t("crossMachine.worksOn", { name: computer.name })}
    >
      {computer.name}
    </span>
  );
}

/**
 * Settings › Devices: the person's own computers in their other workspaces, each brought here or taken out in one
 * press. Hidden when they have none.
 */
export function AccountComputersCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const mine = useAccountMachines(org.id);
  const links = useMachineLinks(org.id);
  const others = (mine.data ?? []).filter((m) => m.state !== "native");
  // Someone else's computer brought here: shown, taken out only by them or an administrator.
  const theirs = (links.data ?? []).filter((l) => !others.some((m) => m.id === l.machineId));
  if (others.length === 0 && theirs.length === 0) return null;
  return (
    <section className="account-computers" aria-labelledby="account-computers-title">
      <GroupHeading level={3} id="account-computers-title" title={t("crossMachine.linksTitle")} />
      <p className="account-computers__hint">{t("crossMachine.linksHint")}</p>
      <List className="dv-list" role="list" aria-labelledby="account-computers-title">
        {others.map((m) => (
          <AccountComputerRow key={m.id} machine={m} />
        ))}
        {theirs.map((l) => (
          <LinkedComputerRow key={l.id} link={l} />
        ))}
      </List>
    </section>
  );
}

function AccountComputerRow({ machine: m }: { machine: AccountMachine }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const change = useLinkMachine(org.id);
  const linked = m.state === "linked";
  return (
    // biome-ignore lint/a11y/useSemanticElements: a grid row of the kit's list (a div), named for screen readers
    <div className="ac-list__row dv-row dv-row--ask" role="listitem">
      <span className="dv-pic">
        <ComputerPortrait kind={computerKind(m.os)} state={m.online ? "online" : "offline"} />
      </span>
      <span className="dv-row__main">
        <b className="dv-row__name ac-captop">{m.name}</b>
        <span className="dv-row__kind">
          {t("crossMachine.linksFrom", { workspace: m.orgName })} ·{" "}
          {t(m.online ? "crossMachine.online" : "crossMachine.offline")}
        </span>
      </span>
      <span className="dv-row__acts ac-acts">
        <Button
          size="sm"
          variant={linked ? undefined : "primary"}
          loading={change.isPending}
          disabled={change.isPending}
          onClick={() =>
            change.mutate(
              { machineId: m.id, link: !linked },
              { onError: (err) => toast.show(errorText(t, err) || t("crossMachine.linksFailed"), "error") },
            )
          }
        >
          {t(linked ? "crossMachine.linksRemove" : "crossMachine.linksBring")}
        </Button>
      </span>
    </div>
  );
}

function LinkedComputerRow({ link: l }: { link: MachineLink }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const change = useLinkMachine(org.id);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a grid row of the kit's list (a div), named for screen readers
    <div className="ac-list__row dv-row dv-row--ask" role="listitem">
      <span className="dv-pic">
        <ComputerPortrait kind={computerKind(l.os)} state={l.online ? "online" : "offline"} />
      </span>
      <span className="dv-row__main">
        <b className="dv-row__name ac-captop">{l.name}</b>
        <span className="dv-row__kind">
          {t("crossMachine.linksFrom", { workspace: l.sourceOrgName })} ·{" "}
          {t(l.online ? "crossMachine.online" : "crossMachine.offline")}
        </span>
      </span>
      <span className="dv-row__acts ac-acts">
        {l.canRemove && (
          <Button
            size="sm"
            loading={change.isPending}
            disabled={change.isPending}
            onClick={() =>
              change.mutate(
                { machineId: l.machineId, link: false },
                { onError: (err) => toast.show(errorText(t, err) || t("crossMachine.linksFailed"), "error") },
              )
            }
          >
            {t("crossMachine.linksRemove")}
          </Button>
        )}
      </span>
    </div>
  );
}
