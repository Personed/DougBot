import { useShareMarketplace, useUnshareMarketplace } from "@talos/client";
import { Button } from "@talos/ui";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { useMarketplaceError, useMarketplaceWords } from "./words";

/** What a link is made for: a bot, a skill, or a listing already in the Marketplace. */
export type ShareTarget = { agentId: string } | { skillId: string } | { listingId: string };

/**
 * "Copiar link" (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10): the server makes the link (a bot
 * or a skill published inside the workspace first, when it wasn't), then it goes to the clipboard. A browser that
 * refuses the clipboard after the wait still gets the address, in the toast.
 */
export function useCopyShareLink() {
  const { org } = useOrg();
  const w = useMarketplaceWords().share;
  const say = useMarketplaceError();
  const toast = useToast();
  const share = useShareMarketplace(org.id);
  const copy = (target: ShareTarget) =>
    share.mutate(target, {
      onSuccess: async ({ url }) => {
        try {
          await navigator.clipboard.writeText(url);
          toast.show(w.copied);
        } catch {
          toast.show(url);
        }
      },
      onError: (e) => toast.show(say(e), "error"),
    });
  return { copy, pending: share.isPending };
}

/** A listing's link in its detail: copy it, or end it once it exists. */
export function ShareLinkActions({ listingId, shareId }: { listingId: string; shareId: string | null }) {
  const { org } = useOrg();
  const w = useMarketplaceWords().share;
  const say = useMarketplaceError();
  const toast = useToast();
  const { copy, pending } = useCopyShareLink();
  const stop = useUnshareMarketplace(org.id);
  return (
    <div className="ac-actline">
      {shareId && <span className="mp-card__meta">{w.shared}</span>}
      <span className="ac-acts">
        <Button size="sm" icon="link" loading={pending} onClick={() => copy({ listingId })}>
          {w.copy}
        </Button>
        {shareId && (
          <Button
            size="sm"
            variant="link"
            loading={stop.isPending}
            onClick={() =>
              stop.mutate(listingId, {
                onSuccess: () => toast.show(w.stopped),
                onError: (e) => toast.show(say(e), "error"),
              })
            }
          >
            {w.stop}
          </Button>
        )}
      </span>
    </div>
  );
}
