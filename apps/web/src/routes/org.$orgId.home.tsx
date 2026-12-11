import { labShape } from "@talos/client/boot";
import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { Main } from "@/components/Main";
import { useOrg } from "@/components/org-context";

const LazyHomePage = lazy(() => import("@/pages/HomePage").then((m) => ({ default: m.HomePage })));
const LazyLabHome = lazy(() => import("@/pages/LabHome").then((m) => ({ default: m.LabHome })));

/** A widget of My Home opened in its side panel, from a notification or a link (ADR 0135). */
function widgetSearch(search: Record<string, unknown>): { widget?: string } {
  const v = search.widget;
  return typeof v === "string" && v ? { widget: v } : {};
}

/** Home: what waits on me, what my agents are doing, my widgets (ADR 0108, ADR 0135). `?widget=<id>` opens one. */
export const Route = createFileRoute("/org/$orgId/home")({
  validateSearch: widgetSearch,
  component: function Home() {
    // The lab's "Esperando por você" (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26); Modo Dev keeps Início.
    const { org } = useOrg();
    const Page = labShape(org) ? LazyLabHome : LazyHomePage;
    return (
      <Main>
        <Suspense fallback={null}>
          <Page />
        </Suspense>
      </Main>
    );
  },
});
