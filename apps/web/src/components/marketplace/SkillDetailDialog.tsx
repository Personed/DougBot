import type { MarketplaceSkillView } from "@talos/client";
import { usePublishMarketplaceVersion, useSyncMarketplaceSkill } from "@talos/client";
import { Button, ChipButton, Dialog, DialogBody, DialogFooter } from "@talos/ui";
import { useOrg } from "@/components/org-context";
import { Markdown } from "@/lib/markdown";
import { useToast } from "@/lib/toast";
import { DeleteListingButton, Facts, FeedSend } from "./parts";
import { ShareLinkActions } from "./ShareLink";
import { useMarketplaceError, useMarketplaceWords } from "./words";

/** A skill's whole text and the bots that bring it, its bots to pick one click away. */
export function SkillDetailDialog({
  skill,
  canSendToFeed = false,
  onClose,
  onSend,
  onBot,
}: {
  skill: MarketplaceSkillView;
  /** This server reads the shared feed, so this workspace's own listing can go to every server (doug-0151). */
  canSendToFeed?: boolean;
  onClose: () => void;
  onSend: () => void;
  /** One of the bots that bring it, to see its own details. */
  onBot: (id: string) => void;
}) {
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const syncSkill = useSyncMarketplaceSkill(org.id);
  const publishVersion = usePublishMarketplaceVersion(org.id);
  const busy = syncSkill.isPending || publishVersion.isPending;

  const syncInstalled = () => {
    if (!skill.installedSkillId) return;
    syncSkill.mutate(skill.installedSkillId, {
      onSuccess: (res) => {
        toast.show(
          res.updatedParts.length > 0
            ? w.origin.syncSuccess(skill.name, res.toVersion)
            : w.origin.syncNothing(skill.name, res.toVersion),
        );
        onClose();
      },
      onError: (err) => toast.show(say(err), "error"),
    });
  };

  const publishNext = () => {
    if (skill.source !== "listing") return;
    publishVersion.mutate(
      { listingId: skill.id.replace(/^listing-/, ""), input: {} },
      {
        onSuccess: (listing) => {
          toast.show(w.origin.publishedVersion(listing.name, listing.version));
          onClose();
        },
        onError: (err) => toast.show(say(err), "error"),
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={skill.name}
      subtitle={skill.slug}
      closeLabel={w.close}
      width={680}
    >
      <DialogBody className="mp-detail">
        <Facts item={skill} />
        {canSendToFeed && skill.canDelete && skill.source === "listing" && <FeedSend item={skill} />}
        {skill.canDelete && skill.source === "listing" && (
          <ShareLinkActions listingId={skill.id.replace(/^listing-/, "")} shareId={skill.shareId ?? null} />
        )}
        {skill.usedByBots.length > 0 && (
          <span className="mp-chips">
            <span className="mp-card__meta">{w.includedIn}</span>
            {skill.usedByBots.map((bot) => (
              <ChipButton key={bot.id} onClick={() => onBot(bot.id)}>
                {bot.name}
              </ChipButton>
            ))}
          </span>
        )}
        <div className="mp-know">
          <Markdown source={skill.body} />
        </div>
      </DialogBody>
      <DialogFooter bar note={skill.canDelete ? <DeleteListingButton item={skill} onDeleted={onClose} /> : undefined}>
        <Button disabled={busy} onClick={onClose}>
          {w.close}
        </Button>
        {skill.canPublishVersion && skill.source === "listing" && (
          <Button icon="upload" loading={publishVersion.isPending} disabled={busy} onClick={publishNext}>
            {w.origin.publishVersion}
          </Button>
        )}
        {skill.installed && skill.installedSkillId && skill.updateAvailable && (
          <Button icon="refresh" loading={syncSkill.isPending} disabled={busy} onClick={syncInstalled}>
            {w.origin.syncSafe(skill.version)}
          </Button>
        )}
        <Button variant="primary" disabled={busy} onClick={onSend}>
          {w.pickBots}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
