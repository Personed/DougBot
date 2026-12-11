import {
  type MarketplaceOriginView,
  useSetMarketplaceAgentAutoUpdate,
  useSetMarketplaceSkillAutoUpdate,
  useSyncMarketplaceAgent,
  useSyncMarketplaceSkill,
} from "@talos/client";
import { Alert, Button, Chip, type ChipTone, Switch } from "@talos/ui";
import { useId } from "react";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "@/pages/marketplace.css";
import { formatMarketplaceParts, type MarketplaceWords, useMarketplaceError, useMarketplaceWords } from "./words";

const STATUS_TONE: Record<MarketplaceOriginView["status"], ChipTone> = {
  up_to_date: "done",
  update_available: "waiting",
  source_removed: "neutral",
};

const STATUS_ICON: Record<MarketplaceOriginView["status"], "check" | "refresh" | "info"> = {
  up_to_date: "check",
  update_available: "refresh",
  source_removed: "info",
};

function statusLabel(w: MarketplaceWords, origin: MarketplaceOriginView): string {
  if (origin.status === "update_available" && origin.latestVersion) {
    return w.origin.latestVersion(origin.latestVersion);
  }
  return w.origin.status[origin.status];
}

/**
 * Compact badge indicating an agent or skill originated in the Marketplace and whether an update is waiting.
 */
export function MarketplaceOriginChip({ origin }: { origin: MarketplaceOriginView }) {
  return (
    <Chip icon={STATUS_ICON[origin.status]} tone={STATUS_TONE[origin.status]}>
      {origin.status === "update_available" && origin.latestVersion
        ? `${origin.sourceName} · v${origin.installedVersion} → v${origin.latestVersion}`
        : `${origin.sourceName} · v${origin.installedVersion}`}
    </Chip>
  );
}

function MarketplaceOriginPanel({
  origin,
  canEdit,
  syncing,
  updatingAuto,
  onSync,
  onToggleAutoUpdate,
}: {
  origin: MarketplaceOriginView;
  canEdit: boolean;
  syncing: boolean;
  updatingAuto: boolean;
  onSync: () => void;
  onToggleAutoUpdate: (checked: boolean) => void;
}) {
  const w = useMarketplaceWords();
  const id = useId();
  const customized = origin.customizedParts.length > 0 ? formatMarketplaceParts(w, origin.customizedParts) : "";
  const pending = origin.pendingUpdateParts.length > 0 ? formatMarketplaceParts(w, origin.pendingUpdateParts) : "";
  const conflicts = origin.conflictingParts.length > 0 ? formatMarketplaceParts(w, origin.conflictingParts) : "";
  const disabledSkills =
    origin.lastSync?.preservedDisabledSkills && origin.lastSync.preservedDisabledSkills.length > 0
      ? origin.lastSync.preservedDisabledSkills.join(", ")
      : "";

  return (
    <section className="mp-origin" aria-label={w.origin.sectionTitle}>
      <div className="mp-origin__head">
        <div className="mp-origin__title">
          <b>{w.origin.fromLine(origin.sourceName, origin.installedVersion)}</b>
          {origin.authorName && <span className="mp-card__meta">{w.origin.author(origin.authorName)}</span>}
        </div>
        <span className="mp-chips">
          <Chip icon={STATUS_ICON[origin.status]} tone={STATUS_TONE[origin.status]}>
            {statusLabel(w, origin)}
          </Chip>
          <Chip>{w.visibility[origin.visibility]}</Chip>
        </span>
      </div>

      {origin.status === "source_removed" && (
        <Alert tone="neutral" icon="info">
          {w.origin.sourceRemovedNote}
        </Alert>
      )}

      {(customized || pending || conflicts || disabledSkills) && (
        <ul className="mp-origin__facts">
          {pending && <li>{w.origin.pendingLine(pending)}</li>}
          {conflicts && <li>{w.origin.conflictLine(conflicts)}</li>}
          {customized && <li>{w.origin.customizedLine(customized)}</li>}
          {disabledSkills && <li>{w.origin.disabledSkillsLine(disabledSkills)}</li>}
        </ul>
      )}

      {canEdit && origin.status !== "source_removed" && (
        <div className="mp-origin__actions">
          <label htmlFor={`${id}-auto`} className="mp-origin__switch" title={w.origin.autoUpdateHint}>
            <Switch
              id={`${id}-auto`}
              checked={origin.autoUpdate}
              disabled={updatingAuto || syncing}
              onCheckedChange={onToggleAutoUpdate}
            />
            <span>{w.origin.autoUpdate}</span>
          </label>
          {origin.status === "update_available" && origin.latestVersion && (
            <Button size="sm" variant="primary" icon="refresh" loading={syncing} onClick={onSync}>
              {w.origin.syncSafe(origin.latestVersion)}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/** Provenance, auto-update toggle, and safe 3-way sync control for a Marketplace-installed agent. */
export function AgentMarketplaceOrigin({
  agentId,
  agentName,
  origin,
  canEdit,
}: {
  agentId: string;
  agentName: string;
  origin: MarketplaceOriginView;
  canEdit: boolean;
}) {
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const sync = useSyncMarketplaceAgent(org.id);
  const autoUpdate = useSetMarketplaceAgentAutoUpdate(org.id);

  return (
    <MarketplaceOriginPanel
      origin={origin}
      canEdit={canEdit}
      syncing={sync.isPending}
      updatingAuto={autoUpdate.isPending}
      onSync={() =>
        sync.mutate(agentId, {
          onSuccess: (res) => {
            const changed = res.updatedParts.length > 0 || res.addedSkills.length > 0;
            toast.show(
              changed ? w.origin.syncSuccess(agentName, res.toVersion) : w.origin.syncNothing(agentName, res.toVersion),
            );
          },
          onError: (err) => toast.show(say(err), "error"),
        })
      }
      onToggleAutoUpdate={(checked) =>
        autoUpdate.mutate({ agentId, autoUpdate: checked }, { onError: (err) => toast.show(say(err), "error") })
      }
    />
  );
}

/** Provenance, auto-update toggle, and safe 3-way sync control for a Marketplace-installed skill. */
export function SkillMarketplaceOrigin({
  skillId,
  skillName,
  origin,
  canEdit,
}: {
  skillId: string;
  skillName: string;
  origin: MarketplaceOriginView;
  canEdit: boolean;
}) {
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const sync = useSyncMarketplaceSkill(org.id);
  const autoUpdate = useSetMarketplaceSkillAutoUpdate(org.id);

  return (
    <MarketplaceOriginPanel
      origin={origin}
      canEdit={canEdit}
      syncing={sync.isPending}
      updatingAuto={autoUpdate.isPending}
      onSync={() =>
        sync.mutate(skillId, {
          onSuccess: (res) => {
            toast.show(
              res.updatedParts.length > 0
                ? w.origin.syncSuccess(skillName, res.toVersion)
                : w.origin.syncNothing(skillName, res.toVersion),
            );
          },
          onError: (err) => toast.show(say(err), "error"),
        })
      }
      onToggleAutoUpdate={(checked) =>
        autoUpdate.mutate({ skillId, autoUpdate: checked }, { onError: (err) => toast.show(say(err), "error") })
      }
    />
  );
}
