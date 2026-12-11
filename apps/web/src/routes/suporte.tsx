import { createFileRoute } from "@tanstack/react-router";
import { SupportPage } from "@/pages/SupportPage";

/** `/suporte`: TALOS's public support page (store listings need one), the same page at both addresses. */
export const Route = createFileRoute("/suporte")({ component: SupportPage });
