import type { MarketplaceBotView } from "@talos/client";
import { Button, Card, Chip } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { faceOf, SourceChip, Tags } from "./parts";
import { categoryName, useMarketplaceWords } from "./words";

/** A bot on the Marketplace: who it is, what it does and brings, and "Importar bot" in one click. */
export function BotCard({
  bot,
  canImport,
  importing,
  busy,
  onImport,
  onDetails,
}: {
  bot: MarketplaceBotView;
  canImport: boolean;
  importing: boolean;
  /** Some bot is being imported: one at a time, so a second click never makes a second bot. */
  busy: boolean;
  onImport: () => void;
  onDetails: () => void;
}) {
  const { org } = useOrg();
  const w = useMarketplaceWords();
  return (
    <Card as="article" className="mp-card" aria-label={bot.name}>
      <div className="mp-card__head ac-actline">
        <span className="mp-card__who ac-iconline">
          <AgentAvatar agent={faceOf(bot)} size="sm" name={bot.name} />
          <span className="mp-card__names">
            <b className="mp-card__name">{bot.name}</b> <span className="mp-card__meta">@{bot.handle}</span>
          </span>
        </span>
        <span className="mp-chips">
          <Chip>{categoryName(w, bot.category)}</Chip>
          <SourceChip item={bot} />
          {(bot.source === "listing" || bot.version > 1) && <Chip>{w.origin.versionChip(bot.version)}</Chip>}
          {bot.installed && (
            <Chip icon="check" tone="done">
              {w.imported}
            </Chip>
          )}
          {bot.updateAvailable && (
            <Chip icon="refresh" tone="waiting">
              {w.origin.updateBadge}
            </Chip>
          )}
        </span>
      </div>
      {bot.role && <p className="mp-card__role">{bot.role}</p>}
      <p className="mp-card__about">{bot.summary || bot.description}</p>
      <p className="mp-card__meta">
        {[
          w.count.skills(bot.skills.length),
          w.count.knowledge(bot.knowledge.length),
          w.count.uses(bot.installCount),
          ...(bot.authorName ? [w.by(bot.authorName)] : []),
        ].join(" · ")}
      </p>
      <Tags tags={bot.tags} />
      <div className="mp-card__acts ac-acts">
        {bot.installed && bot.installedAgentId ? (
          <Button asChild variant="primary" size="sm">
            <Link
              to="/org/$orgId/dm/agent/$agentId"
              params={{ orgId: org.id, agentId: bot.installedAgentId }}
              aria-label={w.openBotNamed(bot.name)}
            >
              {w.openBot}
            </Link>
          </Button>
        ) : (
          canImport && (
            <Button
              variant="primary"
              size="sm"
              loading={importing}
              disabled={busy}
              aria-label={w.importNamed(bot.name)}
              onClick={onImport}
            >
              {w.importBot}
            </Button>
          )
        )}
        <Button size="sm" aria-label={w.detailsNamed(bot.name)} onClick={onDetails}>
          {w.details}
        </Button>
      </div>
    </Card>
  );
}
