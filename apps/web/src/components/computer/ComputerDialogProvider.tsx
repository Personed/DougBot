import type { Agent } from "@talos/client";
import { useAllAgents } from "@talos/client/core-queries";
import { type Seat, screenId } from "@talos/client/lib/seat";
import { SeatContext } from "@talos/client/lib/seat-context";
import { lazy, type ReactNode, Suspense, useCallback, useMemo, useState } from "react";
import { useOrg } from "../org-context";
import { type OpenComputer, OpenComputerContext, OpenedComputerContext } from "./open";

const LazyComputerDialog = lazy(() => import("./ComputerDialogModal").then((m) => ({ default: m.ComputerDialog })));

export function ComputerDialog(props: { agent: Agent; open: boolean; onClose: () => void }) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <LazyComputerDialog {...props} />
    </Suspense>
  );
}

/**
 * One computer dialog for the workspace: its agent page's entry, the DM's button, a computer's page and the
 * chat's cards open an agent's computer here, in place.
 */
export function ComputerDialogProvider({ children }: { children: ReactNode }) {
  const { org } = useOrg();
  const [opened, setOpened] = useState<{ agentId: string; seat?: Seat } | null>(null);
  const allAgents = useAllAgents(org.id, Boolean(opened));
  const agent = opened ? allAgents.data?.find((a) => a.id === opened.agentId) : undefined;
  const open = useCallback<OpenComputer>((agentId, seat) => setOpened({ agentId, ...(seat ? { seat } : {}) }), []);
  const close = useCallback(() => setOpened(null), []);
  const seatOf = useMemo(
    () => (opened?.seat ? { agentId: opened.agentId, seat: opened.seat } : undefined),
    [opened?.agentId, opened?.seat],
  );
  return (
    <OpenComputerContext.Provider value={open}>
      <OpenedComputerContext.Provider value={agent ? agent.id : null}>{children}</OpenedComputerContext.Provider>
      {agent && (
        // The right hand's shared place is another screen than the viewer's own: everything the dialog reads and does
        // goes to the one it was opened for.
        <SeatContext.Provider value={seatOf}>
          <ComputerDialog key={screenId(agent.id, opened?.seat)} agent={agent} open onClose={close} />
        </SeatContext.Provider>
      )}
    </OpenComputerContext.Provider>
  );
}
