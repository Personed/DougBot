import type { MarketplaceOperationView } from "@talos/client";
import { useCatalog, useInstallMarketplaceOperation } from "@talos/client";
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  FoldRow,
  GroupHeading,
  Input,
  List,
} from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ConnectorIcon } from "@/components/connector-icon";
import { useOrg } from "@/components/org-context";
import { proposedRoutineWhen } from "@/lib/recurrence";
import { useToast } from "@/lib/toast";
import { operationFaces } from "./OperationCard";
import { useMarketplaceError, useMarketplaceWords } from "./words";

/** The handle the first member would get, as the server makes it (`projectSlug` in the engine). */
function handleExample(project: string, key: string) {
  const plain = project
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let slug = plain;
  if (plain.length > 19) {
    const cut = plain.slice(0, 19);
    const atWord = cut.lastIndexOf("-");
    slug = (atWord >= 4 ? cut.slice(0, atWord) : cut).replace(/-+$/, "");
  }
  return `${slug || "proj"}-${key}`;
}

/**
 * Installing an operation (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-07): who comes and what
 * each does on its own, the project's name, and whether the routines start now.
 */
export function OperationDialog({
  operation,
  canInstall,
  onClose,
}: {
  operation: MarketplaceOperationView;
  canInstall: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const navigate = useNavigate();
  const install = useInstallMarketplaceOperation(org.id);
  const catalog = useCatalog();
  // Only what this server knows, by name and logo: an id never reaches a person.
  const apps = operation.connectors.flatMap((cid) => catalog.data?.connectors.find((c) => c.id === cid) ?? []);
  const id = useId();
  const [project, setProject] = useState("");
  const [startNow, setStartNow] = useState(false);
  const faces = operationFaces(operation);
  const lead = operation.members.find((m) => m.lead) ?? operation.members[0];
  const close = () => {
    if (!install.isPending) onClose();
  };
  const submit = () => {
    const name = project.trim();
    if (!name) return;
    install.mutate(
      { itemId: operation.id, input: { project: name, startNow, locale: i18n.language } },
      {
        onSuccess: (res) => {
          const leadAgent = res.agents.find((a) => a.lead) ?? res.agents[0];
          toast.show(
            w.operation.installed(res.project, res.agents.length),
            "success",
            leadAgent
              ? {
                  label: w.operation.openLead,
                  run: () =>
                    void navigate({
                      to: "/org/$orgId/dm/agent/$agentId",
                      params: { orgId: org.id, agentId: leadAgent.id },
                    }),
                }
              : undefined,
            res.pausedRoutines > 0 ? w.operation.pausedSome(res.pausedRoutines) : undefined,
          );
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={w.operation.title(operation.name)}
      subtitle={operation.summary}
      closeLabel={w.close}
      width={680}
      unsaved={Boolean(project.trim())}
    >
      <DialogBody className="mp-detail">
        <p className="mp-card__about">{operation.description}</p>
        <section aria-labelledby={`${id}-who`}>
          <GroupHeading id={`${id}-who`} title={w.operation.who} level={3} count={operation.members.length} />
          <List aria-label={w.operation.who}>
            {operation.members.map((m, i) => (
              <FoldRow
                key={m.key}
                face={<AgentAvatar agent={faces[i] ?? { name: m.title }} size="sm" name={m.title} />}
                title={
                  <span className="mp-op__member">
                    <b>{m.title}</b>
                    {m.lead && <Chip tone="done">{w.operation.lead}</Chip>}
                  </span>
                }
              >
                <p className="mp-card__about">{m.summary}</p>
                {m.skills.length > 0 && (
                  <p className="mp-card__meta">
                    {w.bot.skills}: {m.skills.map((s) => s.name).join(", ")}
                  </p>
                )}
                {m.routines.map((r) => (
                  <p key={r.name} className="mp-card__meta">
                    {r.name} · {/* Installed routines run in the installer's zone, so the hour stands alone. */}
                    {proposedRoutineWhen(
                      t,
                      i18n.language,
                      { rule: r.rule, cron: r.cron, schedule: r.cron },
                      undefined,
                      false,
                    )}
                  </p>
                ))}
              </FoldRow>
            ))}
          </List>
          {lead && <p className="mp-card__meta">{w.operation.reportsTo}</p>}
        </section>
        {apps.length > 0 && (
          <section aria-labelledby={`${id}-apps`}>
            <GroupHeading id={`${id}-apps`} title={w.operation.connectors} level={3} />
            <ul className="mp-op__apps">
              {apps.map((app) => (
                <li key={app.id} className="ac-iconline">
                  <ConnectorIcon def={app} label={app.label} />
                  <span>{app.label}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {canInstall ? (
          <div className="mp-custom">
            <Field label={w.operation.project} example={w.operation.projectExample}>
              <Input
                value={project}
                maxLength={40}
                autoFocus
                onChange={(e) => setProject(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submit();
                }}
              />
            </Field>
            {project.trim() && lead && (
              <p className="mp-card__meta">
                {w.operation.handles} <span className="mp-op__handle">@{handleExample(project, lead.key)}</span>.
              </p>
            )}
            <span className="mp-check">
              <Checkbox id={`${id}-start`} checked={startNow} onCheckedChange={setStartNow} />
              <label htmlFor={`${id}-start`}>{w.operation.startNow}</label>
            </span>
            {!startNow && <p className="mp-card__meta">{w.operation.startLater}</p>}
          </div>
        ) : (
          <Alert tone="neutral" icon="info">
            {w.operation.noInstall}
          </Alert>
        )}
        {install.isError && <Alert>{say(install.error)}</Alert>}
      </DialogBody>
      <DialogFooter bar>
        <Button disabled={install.isPending} onClick={close}>
          {w.cancel}
        </Button>
        {canInstall && (
          <Button
            variant="primary"
            loading={install.isPending}
            disabled={!project.trim() || install.isPending}
            onClick={submit}
          >
            {w.operation.install}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
