import { useSyncExternalStore } from "react";

function readDocumentFundo(): "claro" | "escuro" {
  if (typeof document === "undefined") return "escuro";
  return document.documentElement.getAttribute("data-theme") === "light" ? "claro" : "escuro";
}
const fundoListeners = new Set<() => void>();
let fundoObserver: MutationObserver | null = null;
function subscribeFundo(listener: () => void): () => void {
  fundoListeners.add(listener);
  if (!fundoObserver && typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
    fundoObserver = new MutationObserver(() => {
      for (const fn of fundoListeners) fn();
    });
    fundoObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }
  return () => {
    fundoListeners.delete(listener);
    if (fundoListeners.size === 0 && fundoObserver) {
      fundoObserver.disconnect();
      fundoObserver = null;
    }
  };
}
/** The ground the page stands on, for what is drawn for one or the other; it follows the theme. */
export function useDocumentFundo(): "claro" | "escuro" {
  return useSyncExternalStore(subscribeFundo, readDocumentFundo, () => "escuro");
}
