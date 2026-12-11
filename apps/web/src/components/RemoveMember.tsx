import type { Person } from "@talos/client";
import { createContext, lazy, type ReactNode, Suspense, useContext, useEffect, useMemo, useState } from "react";

const LazyRemoveMemberDialog = lazy(() =>
  import("./RemoveMemberDialog").then((m) => ({ default: m.RemoveMemberDialog })),
);

type Removing = Pick<Person, "userId" | "name">;
const RemoveContext = createContext<((person: Removing) => void) | null>(null);

/** Opens "Remover do workspace" (or "Sair") for a person; null outside the workspace shell. */
export const useRemoveMemberDialog = () => useContext(RemoveContext);

export function RemoveMemberDialog(props: { person: Removing | null; onClose: () => void }) {
  if (!props.person) return null;
  return (
    <Suspense fallback={null}>
      <LazyRemoveMemberDialog {...props} />
    </Suspense>
  );
}

/** One removal dialog for the workspace: Members, a person's card and their right click open it. */
export function RemoveMemberProvider({ children }: { children: ReactNode }) {
  const [person, setPerson] = useState<Removing | null>(null);
  const [everOpened, setEverOpened] = useState(false);
  useEffect(() => {
    if (person !== null) setEverOpened(true);
  }, [person]);
  const open = useMemo(() => (p: Removing) => setPerson({ userId: p.userId, name: p.name }), []);
  return (
    <RemoveContext.Provider value={open}>
      {children}
      {(everOpened || person !== null) && (
        <Suspense fallback={null}>
          <LazyRemoveMemberDialog person={person} onClose={() => setPerson(null)} />
        </Suspense>
      )}
    </RemoveContext.Provider>
  );
}
