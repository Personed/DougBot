import { can } from "@talos/client/lib/permissions";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useOrg } from "@/components/org-context";

const LazyInviteDialog = lazy(() => import("./InviteDialogModal").then((m) => ({ default: m.InviteDialog })));
const LazyInviteModeQuestion = lazy(() =>
  import("@/components/WorkspaceModeDialog").then((m) => ({ default: m.InviteModeQuestion })),
);

/**
 * One screen invites (ADR 0090 §5 as revised by ADR 0184), from Members, Convites, the workspace menu, ⌘K, a channel's
 * "Adicionar pessoa ou agente", a cargo's "Convidar com este cargo" and the right hand's card: E-mail or Link on top,
 * then Para (e-mail only), Cargo, Canais and Agentes, each a field with its label and ⓘ on top. A link carries the same
 * choices, plus how long it works and how many people it takes; it still only asks to join.
 */

/**
 * What the dialog opens with: addresses already in it, a channel already chosen (inviting from a channel), a cargo
 * with its channels and agents (a cargo's "Convidar com este cargo", or "Convidar mais pessoas" after a send).
 */
export interface InviteRequest {
  emails?: string[];
  channelId?: string;
  roleIds?: string[];
  channelIds?: string[];
  agentIds?: string[];
  /** The lists are the whole choice (the last send's): a cargo's own channel or agent left out stays out. */
  exact?: boolean;
}

const InviteContext = createContext<{
  open: (request?: InviteRequest) => void;
  /**
   * Before something that invites without the dialog (Members' "Copy invitation link"): in a personal workspace, the
   * question of who is invited first (ADR 0159 §4); in a team's, `then` at once.
   */
  ask: (then: () => void) => void;
} | null>(null);

/** Null outside the workspace shell (a page rendered alone): nothing there opens the dialog. */
export const useInviteDialog = () => useContext(InviteContext);

/**
 * The workspace's invite dialog, for whoever may invite. Each opening starts over (`n`); it stays mounted while it
 * closes, so the focus goes back to what opened it. In a personal workspace each invitation first asks who it is for
 * (`InviteModeQuestion`): family keeps the workspace personal, work switches it to a team's first.
 */
export function InviteDialogProvider({ children }: { children: ReactNode }) {
  const { org } = useOrg();
  const [request, setRequest] = useState<(InviteRequest & { n: number }) | null>(null);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [everAsked, setEverAsked] = useState(false);
  useEffect(() => {
    if (asking) setEverAsked(true);
  }, [asking]);
  // What inviting was about to do, while the question waits for its answer.
  const after = useRef<(() => void) | null>(null);
  const personal = isPersonal(org);
  const show = useCallback((next: InviteRequest = {}) => {
    setRequest((current) => ({ ...next, n: (current?.n ?? 0) + 1 }));
    setOpen(true);
  }, []);
  const ask = useCallback(
    (then: () => void) => {
      if (!personal) {
        then();
        return;
      }
      after.current = then;
      setAsking(true);
    },
    [personal],
  );
  const value = useMemo(() => ({ open: (next?: InviteRequest) => ask(() => show(next)), ask }), [ask, show]);
  const answered = (go: boolean) => {
    const then = after.current;
    after.current = null;
    setAsking(false);
    if (go) then?.();
  };
  const invites = can(org, "invite_people");
  return (
    <InviteContext.Provider value={value}>
      {children}
      {request && invites && (
        <Suspense fallback={null}>
          <LazyInviteDialog key={request.n} request={request} open={open} onClose={() => setOpen(false)} />
        </Suspense>
      )}
      {invites && (everAsked || asking) && (
        <Suspense fallback={null}>
          <LazyInviteModeQuestion open={asking} onClose={() => answered(false)} onGo={() => answered(true)} />
        </Suspense>
      )}
    </InviteContext.Provider>
  );
}
