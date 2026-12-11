import { keys, useApi } from "@talos/client";
import { useQuery } from "@tanstack/react-query";

/**
 * Whether this person may record now, known before the tap so it never waits on the network (ADR 0100). One query
 * for the conversation's microphone and the press of a button outside the app
 * (docs/adr/doug-0155-iphone-action-button-dictation.md): the press reads it first, and the conversation it opens
 * finds it known. `pending`: not answered yet; `allowed`: null when the server didn't say.
 */
export function useVoiceAllowed(
  orgId: string,
  enabled: boolean,
): { allowed: boolean | null; pending: boolean; refetch: () => void } {
  const api = useApi();
  const query = useQuery({
    queryKey: [...keys.org(orgId), "voice", "allowed"],
    enabled: enabled && Boolean(orgId),
    staleTime: 60_000,
    queryFn: async () => (await api.voice.allowed(orgId)).allowed,
  });
  return {
    allowed: query.data ?? null,
    pending: enabled && query.isPending && !query.isError,
    refetch: () => void query.refetch(),
  };
}
