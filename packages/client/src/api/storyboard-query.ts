import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ApiClient } from "./client";
import { useApi } from "./context";
import { keys } from "./keys";

export type StoryboardPreviewInput = Parameters<ApiClient["artifacts"]["storyboardPreview"]>[2];

export function useStoryboardPreview(orgId: string, id: string) {
  const api = useApi();
  const query = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: StoryboardPreviewInput) => api.artifacts.storyboardPreview(orgId, id, input),
    onSuccess: () => {
      void query.invalidateQueries({ queryKey: keys.artifacts(orgId) });
    },
  });
}
