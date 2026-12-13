import { Button } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { type NewAgentRequest, useNewAgent } from "./NewAgentDialog";

/** Opens the new agent's dialog; outside the shell (a test's page), the full form. */
function useOpenNewAgent() {
  const { org } = useOrg();
  const navigate = useNavigate();
  const dialog = useNewAgent();
  return (request?: NewAgentRequest) =>
    dialog ? dialog.open(request) : void navigate({ to: "/org/$orgId/agents/new", params: { orgId: org.id } });
}

/** "Criar agente" on a page (Equipe, the agents' access): the new agent's dialog (ADR 0164). */
export function CreateAgentButton({ primary = true }: { primary?: boolean } = {}) {
  const { t } = useTranslation();
  const open = useOpenNewAgent();
  return (
    <Button variant={primary ? "primary" : "default"} icon="plus" onClick={() => open()}>
      {t("shell.createAgent")}
    </Button>
  );
}

/** "Criar agente" as a link beside a heading (Membros). */
export function CreateAgentLink() {
  const { t } = useTranslation();
  const open = useOpenNewAgent();
  return (
    <button type="button" className="ac-link" onClick={() => open()}>
      {t("shell.createAgent")}
    </button>
  );
}
