import { type ApiClient, ApiProvider as SharedApiProvider } from "@talos/client/boot";
import type { ReactNode } from "react";

export { useApi } from "@talos/client/boot";

const triggerAgentReaction = (messageId: string, kind: "up" | "down") => {
  void import("@talos/ui/agent/live").then((m) => m.playAgentReaction(messageId, kind));
};

/** The shared provider with the web's effects (an agent's face on 👍/👎). */
export function ApiProvider({ client, children }: { client: ApiClient; children: ReactNode }) {
  return (
    <SharedApiProvider client={client} onAgentReaction={triggerAgentReaction}>
      {children}
    </SharedApiProvider>
  );
}
