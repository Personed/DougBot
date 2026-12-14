import type { PublicMarketplaceCard } from "@talos/client";
import { useMe, usePublicMarketplace } from "@talos/client";
import { AGENT_GRADIENTS, Icon } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { categoryName, useMarketplaceWords } from "./words";
import "@/pages/public-marketplace.css";

/** The cover's two colours: the bot's own (a named colour or its "#rrggbb"), the house green for a skill. */
export function coverOf(item: { bot: { appearance?: unknown } | null }): CSSProperties {
  const color = (item.bot?.appearance as { color?: unknown } | null | undefined)?.color;
  const pair =
    typeof color === "string" && color in AGENT_GRADIENTS
      ? AGENT_GRADIENTS[color as keyof typeof AGENT_GRADIENTS]
      : typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
        ? [color, color]
        : null;
  return pair ? ({ "--share-a": pair[0], "--share-b": pair[1] } as CSSProperties) : {};
}

/**
 * One item of the public Marketplace (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10): a glass
 * card under a band in the bot's own colour, the whole card one link to the item's page.
 */
export function PublicCard({ item }: { item: PublicMarketplaceCard }) {
  const w = useMarketplaceWords();
  const e = w.explore;
  const meta = [
    item.authorName ? w.share.by(item.authorName) : null,
    item.installCount > 0 ? w.share.uses(item.installCount) : null,
  ].filter((m): m is string => Boolean(m));
  return (
    <Link
      to="/marketplace/$itemId"
      params={{ itemId: item.id }}
      className="pm-card cl-glass"
      style={coverOf(item)}
      aria-label={item.name}
    >
      <span className="pm-card__band" aria-hidden="true" />
      <span className="pm-card__face">
        {item.bot ? (
          <AgentAvatar
            agent={{
              name: item.name,
              handle: item.bot.handle,
              role: item.bot.role,
              appearance: item.bot.appearance ?? undefined,
            }}
            name={item.name}
            size="lg"
          />
        ) : (
          <span className="pm-card__tile">
            <Icon name="bulb" size={20} />
          </span>
        )}
      </span>
      <span className="pm-card__kind">
        {item.kind === "bot" ? e.kindBot : e.kindSkill}
        {item.category ? ` · ${categoryName(w, item.category)}` : ""}
      </span>
      <span className="pm-card__name">{item.name}</span>
      <span className="pm-card__about">{item.summary || item.bot?.role}</span>
      {meta.length > 0 && <span className="pm-card__meta">{meta.join(" · ")}</span>}
    </Link>
  );
}

/** How many cards "Mais no Marketplace" shows under a link's item. */
const MORE_COUNT = 3;

/**
 * "Mais no Marketplace" under a shared link's card, for someone signed in: a few items of the same kind and the way to
 * the rest, so a link opened from a chat leads to the whole catalog.
 */
export function MoreInMarketplace({ kind, except }: { kind: "bot" | "skill"; except?: string }) {
  const e = useMarketplaceWords().explore;
  const { i18n } = useTranslation();
  // The grid is for people signed in (addendum 2026-12-11): someone else sees no strip.
  const me = useMe();
  const catalog = usePublicMarketplace(i18n.language, Boolean(me.data));
  const items = (catalog.data?.items ?? []).filter((i) => i.kind === kind && i.id !== except).slice(0, MORE_COUNT);
  if (!me.data || items.length === 0) return null;
  return (
    <section className="pm-more" aria-labelledby="pm-more-title">
      <div className="pm-more__head">
        <h2 id="pm-more-title" className="pm-more__title">
          {e.more}
        </h2>
        <Link to="/marketplace" className="pm-more__all ac-link">
          {e.seeAll}
        </Link>
      </div>
      <ul className="pm-grid">
        {items.map((item) => (
          <li key={item.id}>
            <PublicCard item={item} />
          </li>
        ))}
      </ul>
    </section>
  );
}
