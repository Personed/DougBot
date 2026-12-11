import type { MarketplaceBotView, MarketplaceSkillView } from "@talos/client";
import { useDeleteMarketplaceListing, useSendMarketplaceToFeed } from "@talos/client";
import { Button, Chip, Dialog, DialogFooter } from "@talos/ui";
import { useState } from "react";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { categoryName, useMarketplaceError, useMarketplaceWords } from "./words";

/** A bot's face with none of the workspace's agents behind it: drawn from what the listing says. */
export const faceOf = (bot: MarketplaceBotView) => ({
  name: bot.name,
  handle: bot.handle,
  role: bot.role,
  appearance: bot.appearance ?? undefined,
});

/** "Workspace" or "Comunidade", on what someone published, here or on every server through the feed (doug-0151). */
export function SourceChip({ item }: { item: MarketplaceBotView | MarketplaceSkillView }) {
  const w = useMarketplaceWords();
  if (item.source === "feed") return <Chip>{w.feed.chip}</Chip>;
  return item.source === "listing" ? <Chip>{w.visibility[item.visibility]}</Chip> : null;
}

/**
 * A listing of this workspace on its way to every TALOS server (docs/adr/doug-0151-marketplace-feed.md): where its
 * review stands and the button that sends it, or its newer version.
 */
export function FeedSend({ item }: { item: MarketplaceBotView | MarketplaceSkillView }) {
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const send = useSendMarketplaceToFeed(org.id);
  const feed = item.feed ?? null;
  const newer = feed !== null && feed.version < item.version;
  const state = feed && !newer ? feed.state : null;
  const status =
    state === "pending"
      ? w.feed.pending
      : state === "approved"
        ? w.feed.approved
        : state === "rejected"
          ? w.feed.rejected(feed?.note ?? null)
          : newer
            ? w.feed.newer(item.version)
            : w.feed.offer;
  const canSend = state === null || state === "rejected" || state === "superseded";
  return (
    <div className="mp-feed ac-actline">
      <span className="mp-card__meta">{status}</span>
      {canSend && (
        <span className="ac-acts">
          <Button
            size="sm"
            icon="upload"
            loading={send.isPending}
            onClick={() =>
              send.mutate(item.id.replace(/^listing-/, ""), {
                onSuccess: (sent) =>
                  toast.show(sent.state === "approved" ? w.feed.live(item.name) : w.feed.sent(item.name)),
                onError: (e) => toast.show(say(e), "error"),
              })
            }
          >
            {newer ? w.feed.sendVersion : w.feed.send}
          </Button>
        </span>
      )}
    </div>
  );
}

/** An item's tags, the same chips on its card and in its details. */
export function Tags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="mp-chips">
      {tags.map((tag) => (
        <Chip key={tag} className="mp-tag">
          {tag}
        </Chip>
      ))}
    </span>
  );
}

/** Under the details' title: whose it is, where it came from, its category and its tags, then what it is for. */
export function Facts({ item }: { item: MarketplaceBotView | MarketplaceSkillView }) {
  const w = useMarketplaceWords();
  const about = item.description || item.summary;
  return (
    <div className="mp-facts">
      {"role" in item && item.role && <p className="mp-card__role">{item.role}</p>}
      {about && <p className="mp-facts__about">{about}</p>}
      <span className="mp-chips">
        <Chip>{categoryName(w, item.category)}</Chip>
        <Chip>{w.visibility[item.visibility]}</Chip>
        <Chip>{w.origin.versionChip(item.version)}</Chip>
        {item.tags.map((tag) => (
          <Chip key={tag} className="mp-tag">
            {tag}
          </Chip>
        ))}
      </span>
      {item.authorName && <p className="mp-card__meta">{w.by(item.authorName)}</p>}
    </div>
  );
}

/** "Excluir publicação", asked first: the Marketplace loses it, what was imported stays. */
export function DeleteListingButton({
  item,
  onDeleted,
}: {
  item: MarketplaceBotView | MarketplaceSkillView;
  onDeleted: () => void;
}) {
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const remove = useDeleteMarketplaceListing(org.id);
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="ghost" icon="trash" onClick={() => setAsking(true)}>
        {w.remove.action}
      </Button>
      <Dialog
        open={asking}
        onOpenChange={(open) => !open && !remove.isPending && setAsking(false)}
        title={w.remove.title}
        description={w.remove.text(item.name)}
        closeLabel={w.close}
        width={440}
      >
        <DialogFooter>
          <Button disabled={remove.isPending} onClick={() => setAsking(false)}>
            {w.cancel}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              // The catalog names a listing `listing-<uuid>`, its address the uuid alone (doug-0114).
              remove.mutate(item.id.replace(/^listing-/, ""), {
                onSuccess: () => {
                  toast.show(w.remove.done(item.name));
                  onDeleted();
                },
                onError: (e) => {
                  toast.show(say(e), "error");
                  setAsking(false);
                },
              })
            }
          >
            {w.remove.confirm}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
