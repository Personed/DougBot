import { seesDetails } from "@talos/client/lib/audience";
import { isRightHand } from "@talos/client/lib/right-hand";
import { Button, Card } from "@talos/ui";
import { useState } from "react";
import { AgentMarketplaceOrigin } from "@/components/marketplace/OriginBanner";
import { PublishMarketplaceDialog } from "@/components/marketplace/PublishMarketplaceDialog";
import { useCopyShareLink } from "@/components/marketplace/ShareLink";
import { useMarketplaceWords } from "@/components/marketplace/words";
import { useOrg } from "@/components/org-context";
import { CardHead, useAgentEdit } from "./context";

/**
 * Configurações → "Template do Marketplace" (docs/adr/doug-0114-marketplace-bots-skills.md): shows provenance & 3-way
 * sync controls for Marketplace-installed bots and lets anyone who can open the bot's settings publish it.
 */
export function MarketplaceCard() {
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const w = useMarketplaceWords();
  const [open, setOpen] = useState(false);
  const share = useCopyShareLink();

  const canPublish = !isRightHand(agent) && !agent.houseInstructions;
  const origin = agent.marketplace ?? null;

  if (!seesDetails(agent) || org.hiddenTools?.includes("marketplace") || (!origin && !canPublish)) {
    return null;
  }

  return (
    <Card as="section" className="agp-card" aria-labelledby="agp-marketplace">
      <CardHead id="agp-marketplace" icon="store" title={w.publishing.cardTitle} subtitle={w.publishing.cardText} />
      {origin && (
        <AgentMarketplaceOrigin
          agentId={agent.id}
          agentName={agent.name}
          origin={origin}
          canEdit={Boolean(agent.canEdit)}
        />
      )}
      {canPublish && (
        <div className="ac-acts">
          <Button size="sm" icon="sparkle" onClick={() => setOpen(true)}>
            {w.publishing.fromBotButton}
          </Button>
          <Button size="sm" icon="link" loading={share.pending} onClick={() => share.copy({ agentId: agent.id })}>
            {w.share.copy}
          </Button>
        </div>
      )}
      {open && (
        <PublishMarketplaceDialog initialKind="bot" initialAgent={agent} locked onClose={() => setOpen(false)} />
      )}
    </Card>
  );
}
