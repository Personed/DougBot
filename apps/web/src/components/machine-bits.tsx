import type { MachineOs } from "@talos/client";
import { useMachines } from "@talos/client";
import { computerKind } from "@talos/client/lib/machines";
import { Chip, ComputerIcon, Icon } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { CommandBlock } from "@/components/command-block";
import { useOrg } from "@/components/org-context";

export { CommandBlock };

/*
 * A connected computer's small pieces, shown in conversations, missions, routines and settings: apart from the
 * computers' own screens (Machines.tsx), which load with their pages, not with the app.
 */

const OSES: MachineOs[] = ["linux", "darwin", "windows", "other"];
export const osOf = (os: string): MachineOs => (OSES.includes(os as MachineOs) ? (os as MachineOs) : "other");

/** A connected computer's line icon by its id (its kind from the computers list); the generic one until known. */
export function MachineIcon({ machineId, size = 14 }: { machineId: string | null | undefined; size?: 14 | 16 }) {
  const { org } = useOrg();
  const machines = useMachines(org.id, Boolean(machineId));
  const m = machineId ? machines.data?.find((x) => x.id === machineId) : undefined;
  return m ? <ComputerIcon kind={computerKind(m.os)} size={size} /> : <Icon name="computer" size={size} />;
}

/** Online / Offline, with an icon (never a colored dot). */
export function MachineChip({ online }: { online: boolean }) {
  const { t } = useTranslation();
  return (
    <Chip icon={online ? "check" : "dash"} className="machine-chip">
      {online ? t("machines.online") : t("machines.offline")}
    </Chip>
  );
}

/** "Prefiro no Terminal": under a one-click button, the same switch as a command, folded until asked for. */
export function TerminalFallback({ command }: { command: string | null }) {
  const { t } = useTranslation();
  if (!command) return null;
  return (
    <details className="cflow__more">
      <summary>{t("machines.access.preferTerminal")}</summary>
      <div className="cflow__key">
        <CommandBlock command={command} />
      </div>
    </details>
  );
}
