import type { MarketplaceOperationView } from "@talos/client";
import { Button, Card, Chip } from "@talos/ui";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Tags } from "./parts";
import { categoryName, useMarketplaceWords } from "./words";

/** The members' faces, for the card and the dialog. */
export const operationFaces = (op: MarketplaceOperationView) =>
  op.members.map((m) => ({ name: m.title, handle: m.key, role: m.role, appearance: m.appearance ?? undefined }));

/**
 * An operation on the Marketplace (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-07): a whole team for
 * one project, its faces in a row, and "Instalar", which asks the project's name first.
 */
export function OperationCard({
  operation,
  canInstall,
  onInstall,
}: {
  operation: MarketplaceOperationView;
  canInstall: boolean;
  onInstall: () => void;
}) {
  const w = useMarketplaceWords();
  const routines = operation.members.reduce((n, m) => n + m.routines.length, 0);
  return (
    <Card as="article" className="mp-card mp-op" aria-label={operation.name}>
      <div className="mp-card__head ac-actline">
        <b className="mp-card__name">{operation.name}</b>
        <span className="mp-chips">
          <Chip>{categoryName(w, operation.category)}</Chip>
          <Chip>{w.visibility.curated}</Chip>
        </span>
      </div>
      <ul className="mp-op__faces" aria-label={w.operation.who}>
        {operationFaces(operation).map((face) => (
          <li key={face.handle}>
            <AgentAvatar agent={face} size="sm" name={face.name} />
          </li>
        ))}
      </ul>
      <p className="mp-card__about">{operation.summary}</p>
      <p className="mp-card__meta">
        {[w.operation.team(operation.members.length), w.operation.routines(routines)].join(" · ")}
      </p>
      <Tags tags={operation.tags} />
      <div className="mp-card__acts ac-acts">
        <Button variant="primary" size="sm" aria-label={w.operation.installNamed(operation.name)} onClick={onInstall}>
          {canInstall ? w.operation.install : w.details}
        </Button>
      </div>
    </Card>
  );
}
