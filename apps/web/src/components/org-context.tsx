import type { Me, OrgSummary } from "@talos/client";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { DirectoryProvider } from "@/hooks/useDirectory";

interface OrgContextValue {
  org: OrgSummary;
  me: Me;
}

const OrgContext = createContext<OrgContextValue | null>(null);

/**
 * The workspace on screen and the person, with its directory (`useDirectory`): one store per workspace that every
 * name and face under it reads, instead of each one building its own.
 */
export function OrgProvider({ org, me, children }: OrgContextValue & { children: ReactNode }) {
  // Stable across the layout's re-renders (every navigation): every row and avatar reads it.
  const value = useMemo(() => ({ org, me }), [org, me]);
  return (
    <OrgContext.Provider value={value}>
      <DirectoryProvider>{children}</DirectoryProvider>
    </OrgContext.Provider>
  );
}

/** The current organization and the signed-in person, inside `/org/$orgId/*`. */
export function useOrg(): OrgContextValue {
  const value = useContext(OrgContext);
  if (!value) throw new Error("useOrg must be used inside an organization route");
  return value;
}

/** The same, or null outside a workspace's context (the onboarding's first steps). */
export const useOrgIfAny = () => useContext(OrgContext);
