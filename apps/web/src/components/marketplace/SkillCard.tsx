import type { MarketplaceSkillView } from "@talos/client";
import { Button, Card, Chip, Icon } from "@talos/ui";
import { SourceChip, Tags } from "./parts";
import { categoryName, useMarketplaceWords } from "./words";

/** A skill on the Marketplace: what it teaches, who brings it, and the bots to send it to one click away. */
export function SkillCard({
  skill,
  onSend,
  onDetails,
}: {
  skill: MarketplaceSkillView;
  onSend: () => void;
  onDetails: () => void;
}) {
  const w = useMarketplaceWords();
  const send = skill.installed ? w.sendMore : w.sendSkill;
  const inBots = skill.assignedAgentIds.length;
  return (
    <Card as="article" className="mp-card" aria-label={skill.name}>
      <div className="mp-card__head ac-actline">
        <span className="mp-card__who ac-iconline">
          <span className="mp-tile" aria-hidden="true">
            <Icon name="bulb" size={16} />
          </span>
          <b className="mp-card__name">{skill.name || skill.slug}</b>
        </span>
        <span className="mp-chips">
          <Chip>{categoryName(w, skill.category)}</Chip>
          <SourceChip item={skill} />
          {(skill.source === "listing" || skill.version > 1) && <Chip>{w.origin.versionChip(skill.version)}</Chip>}
          {(skill.installed || inBots > 0) && (
            <Chip icon="check" tone="done">
              {inBots > 0 ? w.inBots(inBots) : w.inLibrary}
            </Chip>
          )}
          {skill.updateAvailable && (
            <Chip icon="refresh" tone="waiting">
              {w.origin.updateBadge}
            </Chip>
          )}
        </span>
      </div>
      <p className="mp-card__about">{skill.description || skill.summary}</p>
      {skill.authorName && <p className="mp-card__meta">{w.by(skill.authorName)}</p>}
      {skill.usedByBots.length > 0 && (
        <p className="mp-card__meta">
          {w.includedIn} {skill.usedByBots.map((b) => b.name).join(", ")}
        </p>
      )}
      <Tags tags={skill.tags} />
      <div className="mp-card__acts ac-acts">
        <Button variant="primary" size="sm" aria-label={w.sendNamed(send, skill.name)} onClick={onSend}>
          {send}
        </Button>
        <Button size="sm" aria-label={w.detailsNamed(skill.name)} onClick={onDetails}>
          {w.details}
        </Button>
      </div>
    </Card>
  );
}
