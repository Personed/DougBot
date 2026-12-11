import { useAccountMachines, useLinkMachine } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { Button, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, useToast } from "@/ui";
import { Gap } from "../settings/parts";

/**
 * The person's own computers connected in their other workspaces, each brought here (or taken out) in one tap, as the
 * web's Settings › Devices (docs/adr/doug-0160-cross-machine-agent-channels.md §3). Nothing shows while there are
 * none: most people have one workspace.
 */
export function AccountComputers() {
  const { t } = useTranslation();
  const toast = useToast();
  const { orgId } = useOrg();
  const list = useAccountMachines(orgId).data ?? [];
  const link = useLinkMachine(orgId);
  const shown = list.filter((m) => m.state !== "native");
  if (shown.length === 0) return null;
  const change = (machineId: string, on: boolean) =>
    link.mutate({ machineId, link: on }, { onError: (err) => toast({ title: errorText(t, err), icon: "x" }) });
  return (
    <>
      <Gap />
      <GroupedHeader>{t("crossMachine.linksTitle")}</GroupedHeader>
      <GroupedList>
        {shown.map((m) => {
          const busy = link.isPending && link.variables?.machineId === m.id;
          const linked = m.state === "linked";
          return (
            <GroupedRow
              key={m.id}
              icon="laptop"
              label={m.name}
              labelLines={2}
              sub={`${t("crossMachine.linksFrom", { workspace: m.orgName })} · ${t(
                m.online ? "crossMachine.online" : "crossMachine.offline",
              )}`}
              trailing={
                <Button
                  size="sm"
                  variant={linked ? "secondary" : "primary"}
                  label={t(linked ? "crossMachine.linksRemove" : "crossMachine.linksBring")}
                  loading={busy}
                  disabled={link.isPending}
                  onPress={() => change(m.id, !linked)}
                />
              }
            />
          );
        })}
      </GroupedList>
      <GroupedFooter>{t("crossMachine.linksHint")}</GroupedFooter>
    </>
  );
}
