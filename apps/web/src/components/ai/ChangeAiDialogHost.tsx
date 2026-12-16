import type { Agent } from "@talos/client";
import { lazy, Suspense } from "react";

const LazyChangeAiDialog = lazy(() => import("./ChangeAiDialog").then((m) => ({ default: m.ChangeAiDialog })));

/** The AI-change dialog only after someone asks for it: its accounts and provider forms never load with a conversation. */
export function ChangeAiDialogHost({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  return (
    <Suspense fallback={null}>
      <LazyChangeAiDialog agent={agent} onClose={onClose} />
    </Suspense>
  );
}
