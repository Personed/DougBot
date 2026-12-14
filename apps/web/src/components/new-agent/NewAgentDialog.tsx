import { can } from "@talos/client/lib/permissions";
import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useOrg } from "@/components/org-context";
import { NEW_AGENT_EVENT } from "@/components/shell-events";
import { type Flight, type NewAgentRequest, takeResume } from "./new-agent-resume";

/** "Trazer agentes de outro app", loaded when it opens: every app's reader stays out of the app's first load. */
const ImportAgentsDialog = lazy(() => import("./ImportAgentsDialog").then((m) => ({ default: m.ImportAgentsDialog })));
const LazyNewAgentDialog = lazy(() => import("./NewAgentDialogModal").then((m) => ({ default: m.NewAgentDialog })));
const LazyAgentFlight = lazy(() => import("./NewAgentDialogModal").then((m) => ({ default: m.AgentFlight })));

export type { NewAgentRequest };
export { NEW_AGENT_EVENT };

/** Where the list and the card don't fit side by side, the dialog takes two steps (ADR 0164, narrow screens). */
export const NEW_AGENT_STEPS_QUERY = "(max-width: 959px)";

const NewAgentContext = createContext<{ open: (request?: NewAgentRequest) => void } | null>(null);

/** Opens the new agent's dialog. Null outside the workspace shell (an isolated page in a test). */
export const useNewAgent = () => useContext(NewAgentContext);

/** The dialog for the whole workspace (the sidebar, the pages and the menus open it), and the new agent's flight. */
export function NewAgentProvider({ children }: { children: ReactNode }) {
  const { org } = useOrg();
  const navigate = useNavigate();
  const [request, setRequest] = useState<(NewAgentRequest & { n: number }) | null>(null);
  const [flight, setFlight] = useState<Flight | null>(null);
  const open = useCallback(
    (next?: NewAgentRequest) => {
      // Who may not create agents gets the page's own words about it.
      if (!can(org, "create_agents")) {
        void navigate({ to: "/org/$orgId/agents/new", params: { orgId: org.id } });
        return;
      }
      setRequest((current) => ({ ...(next ?? {}), n: (current?.n ?? 0) + 1 }));
    },
    [org, navigate],
  );
  const value = useMemo(() => ({ open }), [open]);
  useEffect(() => {
    const onAsk = (e: Event) => open((e as CustomEvent<NewAgentRequest | null>).detail ?? undefined);
    window.addEventListener(NEW_AGENT_EVENT, onAsk);
    return () => window.removeEventListener(NEW_AGENT_EVENT, onAsk);
  }, [open]);
  // Back from connecting one of the card's apps on the provider's page: the card as it was.
  useEffect(() => {
    const back = takeResume(org.id);
    if (back) setRequest({ ...back, n: 1 });
  }, [org.id]);
  return (
    <NewAgentContext.Provider value={value}>
      {children}
      {request && (
        <Suspense fallback={null}>
          <LazyNewAgentDialog
            key={request.n}
            request={request}
            ImportAgentsDialog={ImportAgentsDialog}
            onClose={() => setRequest(null)}
            onCreated={(f) => {
              setRequest(null);
              if (f) setFlight(f);
            }}
          />
        </Suspense>
      )}
      {flight && (
        <Suspense fallback={null}>
          <LazyAgentFlight flight={flight} onDone={() => setFlight(null)} />
        </Suspense>
      )}
    </NewAgentContext.Provider>
  );
}
