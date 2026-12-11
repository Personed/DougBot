import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import type { LocalApp, SaveLocalAppInput, UpdateLocalAppInput } from "./types";

/**
 * React Query hooks for installable Mini-Apps (docs/adr/doug-0133-mini-apps.md).
 */
export const localAppKeys = {
  all: (orgId: string) => ["org", orgId, "local-apps"] as const,
  list: (orgId: string) => ["org", orgId, "local-apps", "list"] as const,
  one: (orgId: string, appId: string) => ["org", orgId, "local-apps", "one", appId] as const,
  doc: (orgId: string, appId: string, rev?: number) =>
    ["org", orgId, "local-apps", "doc", appId, rev ?? "active"] as const,
};

export function applyLocalAppsEvent(qc: QueryClient, orgId: string, event: { type: string }) {
  if (event.type !== "local_apps.changed") return false;
  void qc.invalidateQueries({ queryKey: localAppKeys.all(orgId) });
  return true;
}

export function useLocalApps(orgId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: localAppKeys.list(orgId),
    queryFn: async () => (await api.localApps.list(orgId)).apps,
    enabled: Boolean(orgId) && enabled,
    staleTime: 15_000,
  });
}

export function useLocalApp(orgId: string, appId: string | null | undefined, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: localAppKeys.one(orgId, appId ?? ""),
    queryFn: async () => (await api.localApps.get(orgId, appId ?? "")).app,
    enabled: Boolean(orgId) && Boolean(appId) && enabled,
    staleTime: 15_000,
  });
}

export function useLocalAppDocument(orgId: string, appId: string | null | undefined, rev?: number, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: localAppKeys.doc(orgId, appId ?? "", rev),
    queryFn: async () => (await api.localApps.document(orgId, appId ?? "", rev)).document,
    enabled: Boolean(orgId) && Boolean(appId) && enabled,
    staleTime: 15_000,
  });
}

export function useSaveLocalApp(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveLocalAppInput) => api.localApps.save(orgId, input),
    onSuccess: ({ app }) => {
      qc.setQueryData(localAppKeys.one(orgId, app.id), app);
      qc.setQueryData<LocalApp[]>(localAppKeys.list(orgId), (old) => {
        if (!old) return [app];
        const filtered = old.filter((item) => item.id !== app.id);
        return [app, ...filtered];
      });
      void qc.invalidateQueries({ queryKey: localAppKeys.list(orgId) });
    },
  });
}

export function useUpdateLocalApp(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ appId, input }: { appId: string; input: UpdateLocalAppInput }) =>
      api.localApps.update(orgId, appId, input),
    onSuccess: ({ app }) => {
      qc.setQueryData(localAppKeys.one(orgId, app.id), app);
      qc.setQueryData<LocalApp[]>(localAppKeys.list(orgId), (old) =>
        old ? old.map((item) => (item.id === app.id ? app : item)) : old,
      );
      void qc.invalidateQueries({ queryKey: ["org", orgId, "local-apps", "doc", app.id] });
    },
  });
}

export function useRemoveLocalApp(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (appId: string) => api.localApps.remove(orgId, appId),
    onSuccess: (_res, appId) => {
      qc.removeQueries({ queryKey: localAppKeys.one(orgId, appId) });
      qc.removeQueries({ queryKey: ["org", orgId, "local-apps", "doc", appId] });
      qc.setQueryData<LocalApp[]>(localAppKeys.list(orgId), (old) =>
        old ? old.filter((item) => item.id !== appId) : old,
      );
      void qc.invalidateQueries({ queryKey: localAppKeys.list(orgId) });
    },
  });
}

export function useRestoreStarterLocalApp(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (appId: string) => api.localApps.restoreStarter(orgId, appId),
    onSuccess: ({ app }) => {
      qc.setQueryData(localAppKeys.one(orgId, app.id), app);
      void qc.invalidateQueries({ queryKey: localAppKeys.list(orgId) });
    },
  });
}
