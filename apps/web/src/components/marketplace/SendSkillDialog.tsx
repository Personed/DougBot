import type { MarketplaceEditableAgent, MarketplacePermissions, MarketplaceSkillView } from "@talos/client";
import { useImportMarketplaceSkill, useSkills } from "@talos/client";
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  matchesWords,
  SearchField,
  Switch,
} from "@talos/ui";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { categoryName, useMarketplaceError, useMarketplaceWords } from "./words";

/**
 * Which bots receive a skill (docs/adr/doug-0114-marketplace-bots-skills.md): the ones the person may edit. A bot that
 * already has it stays checked and out of the count. With none picked, the skill only goes to the library.
 */
export function SendSkillDialog({
  skill,
  agents,
  permissions,
  onClose,
}: {
  skill: MarketplaceSkillView;
  agents: MarketplaceEditableAgent[];
  permissions: MarketplacePermissions;
  onClose: () => void;
}) {
  const { i18n } = useTranslation();
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const say = useMarketplaceError();
  const toast = useToast();
  const send = useImportMarketplaceSkill(org.id);
  const library = useSkills(org.id);
  const id = useId();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // Sent only once the person touches it: an untouched switch must not undo what the library already says.
  const [touched, setTouched] = useState<boolean | null>(null);
  const isDefault = library.data?.find((s) => s.id === skill.installedSkillId)?.defaultForNewAgents ?? false;
  const byDefault = touched ?? isDefault;
  const admin = permissions.canInstallTeamSkills;
  const has = (agent: MarketplaceEditableAgent) =>
    agent.enabledSkillSlugs.includes(skill.slug) || skill.assignedAgentIds.includes(agent.id);
  const shown = query.trim() ? agents.filter((a) => matchesWords(`${a.name} @${a.handle} ${a.role}`, query)) : agents;
  const free = shown.filter((a) => !has(a));
  const allPicked = free.length > 0 && free.every((a) => picked.has(a.id));
  const toggle = (agentId: string, on: boolean) =>
    setPicked((now) => {
      const next = new Set(now);
      if (on) next.add(agentId);
      else next.delete(agentId);
      return next;
    });
  // In the list's order, whatever order they were picked in.
  const agentIds = agents.filter((a) => picked.has(a.id)).map((a) => a.id);
  const changesDefault = admin && touched !== null && touched !== isDefault;
  const nothingToDo = skill.installed && agentIds.length === 0 && !changesDefault;
  const close = () => {
    if (!send.isPending) onClose();
  };
  const submit = () =>
    send.mutate(
      {
        itemId: skill.id,
        input: {
          agentIds,
          ...(admin && touched !== null ? { defaultForNewAgents: touched } : {}),
          locale: i18n.language,
        },
      },
      {
        onSuccess: () => {
          toast.show(
            agentIds.length > 0
              ? w.send.sent(skill.name, agentIds.length)
              : skill.installed
                ? w.send.saved(skill.name)
                : w.send.stored(skill.name),
          );
          onClose();
        },
      },
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={w.send.title(skill.name)}
      description={skill.summary || skill.description}
      closeLabel={w.close}
      unsaved={picked.size > 0}
    >
      <DialogBody className="mp-send">
        <span className="mp-chips">
          <Chip>{categoryName(w, skill.category)}</Chip>
        </span>
        {agents.length === 0 ? (
          <p className="mp-card__meta">{w.send.noAgents}</p>
        ) : (
          <>
            <SearchField
              size="sm"
              aria-label={w.send.search}
              placeholder={w.send.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onClear={() => setQuery("")}
              clearLabel={w.clearSearch}
            />
            <div className="ac-actline mp-send__bar">
              <span className="mp-card__meta" role="status">
                {w.send.selected(agentIds.length)}
              </span>
              <span className="ac-acts">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={free.length === 0 || allPicked}
                  onClick={() => setPicked((now) => new Set([...now, ...free.map((a) => a.id)]))}
                >
                  {query.trim() ? w.send.selectFound : w.send.selectAll}
                </Button>
                <Button size="sm" variant="ghost" disabled={picked.size === 0} onClick={() => setPicked(new Set())}>
                  {w.send.clear}
                </Button>
              </span>
            </div>
            {shown.length === 0 && <p className="mp-card__meta">{w.send.none}</p>}
            {shown.length > 0 && (
              <ul className="mp-agents" aria-label={w.send.list}>
                {shown.map((agent) => {
                  const already = has(agent);
                  const box = `${id}-${agent.id}`;
                  return (
                    <li key={agent.id}>
                      <label className="mp-agent" htmlFor={box} data-on={picked.has(agent.id) || undefined}>
                        <Checkbox
                          id={box}
                          aria-label={agent.name}
                          checked={already || picked.has(agent.id)}
                          disabled={already}
                          onCheckedChange={(on) => toggle(agent.id, on)}
                        />
                        <span className="mp-agent__words ac-iconline">
                          <AgentAvatar agentId={agent.id} agent={agent} size="sm" name={agent.name} />
                          <b className="mp-card__name">{agent.name}</b>{" "}
                          <span className="mp-card__meta">
                            @{agent.handle}
                            {agent.role && ` · ${agent.role}`}
                          </span>
                        </span>
                        {already && (
                          <Chip icon="check" tone="done">
                            {w.send.has}
                          </Chip>
                        )}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
        {admin ? (
          <div className="ac-actrow">
            <label className="ac-actrow__text" htmlFor={`${id}-default`}>
              {w.send.defaultNew}
            </label>
            <Switch id={`${id}-default`} checked={byDefault} onCheckedChange={setTouched} />
          </div>
        ) : (
          <Alert tone="neutral" icon="info">
            {w.send.personalNote}
          </Alert>
        )}
        {send.isError && <Alert>{say(send.error)}</Alert>}
      </DialogBody>
      <DialogFooter bar>
        <Button disabled={send.isPending} onClick={close}>
          {w.cancel}
        </Button>
        <Button variant="primary" loading={send.isPending} disabled={nothingToDo} onClick={submit}>
          {agentIds.length > 0 ? w.send.toBots(agentIds.length) : skill.installed ? w.send.save : w.send.toLibrary}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
