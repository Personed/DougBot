import { createFileRoute, notFound } from "@tanstack/react-router";
import { showsCompanyRequests } from "@/app/guards";
import { CompaniesPage } from "@/pages/CompaniesPage";

/**
 * The landing with its waiting list (one email field, with the bot check). `?lista=<token>` is the link the list's
 * confirmation email opens; `?confirm=<token>` and `?delete=<token>` are the links of the company requests the page
 * took before, which still confirm and erase them.
 * TALOS's own servers serve neither the route nor the page: there it is not found (ADR doug-0033).
 */
export const Route = createFileRoute("/empresas")({
  loader: async ({ context }) => {
    if (!(await showsCompanyRequests(context))) throw notFound();
    return null;
  },
  validateSearch: (search: Record<string, unknown>): { confirm?: string; lista?: string; delete?: string } => ({
    ...(typeof search.confirm === "string" ? { confirm: search.confirm } : {}),
    ...(typeof search.lista === "string" ? { lista: search.lista } : {}),
    ...(typeof search.delete === "string" ? { delete: search.delete } : {}),
  }),
  component: CompaniesPage,
});
