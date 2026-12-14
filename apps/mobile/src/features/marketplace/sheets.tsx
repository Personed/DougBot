import {
  type MarketplaceEditableAgent,
  type MarketplaceOperationView,
  type MarketplaceSkillView,
  useImportMarketplaceSkill,
  useInstallMarketplaceOperation,
} from "@talos/client";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { AgentAvatar, Button, GroupedList, GroupedRow, Text, useToast } from "@/ui";
import { fullLook } from "../agents/edit";
import { useOpenDm } from "../new/useOpenDm";
import { useOrgId } from "../shared/hooks";
import { PromptForm, SheetTitle } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";
import { hasSkill } from "./logic";
import { useMarketplaceSay, useMarketplaceWords } from "./words";

/**
 * Installing a team for one project (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-07): the project's
 * name and whether the routines start now. Done, the lead's conversation is one press away.
 */
export function InstallOperationSheet({ operation }: { operation: MarketplaceOperationView }) {
  const { i18n } = useTranslation();
  const w = useMarketplaceWords();
  const say = useMarketplaceSay();
  const toast = useToast();
  const sheet = useSheet();
  const openDm = useOpenDm();
  const install = useInstallMarketplaceOperation(useOrgId());
  const [startNow, setStartNow] = useState(false);
  return (
    <PromptForm
      title={w.operation.title(operation.name)}
      intro={operation.summary}
      placeholder={`${w.operation.project}. ${w.operation.projectExample}`}
      submitLabel={w.operation.install}
      onSubmit={(project) =>
        install
          .mutateAsync({ itemId: operation.id, input: { project, startNow, locale: i18n.language } })
          .then((res) => {
            const leadAgent = res.agents.find((a) => a.lead) ?? res.agents[0];
            sheet.close();
            toast({
              title: w.operation.installed(res.project, res.agents.length),
              ...(res.pausedRoutines > 0 ? { subtitle: w.operation.pausedSome(res.pausedRoutines) } : {}),
              ...(leadAgent
                ? { action: { label: w.operation.openLead, onPress: () => void openDm({ agentId: leadAgent.id }) } }
                : {}),
            });
          })
          .catch((e: unknown) => toast({ title: say(e), icon: "x" }))
      }
    >
      <GroupedList>
        <GroupedRow
          label={w.operation.startNow}
          sub={w.operation.startLater}
          subLines={0}
          toggle={startNow}
          onPress={() => setStartNow(!startNow)}
        />
      </GroupedList>
    </PromptForm>
  );
}

/**
 * Sending a skill to bots (docs/adr/doug-0114-marketplace-bots-skills.md): the bots that may still get it, picked,
 * then sent. With none picked it goes to the library (an admin's) or stays the person's own.
 */
export function SendSkillSheet({
  skill,
  agents,
  admin,
}: {
  skill: MarketplaceSkillView;
  agents: readonly MarketplaceEditableAgent[];
  admin: boolean;
}) {
  const { i18n } = useTranslation();
  const w = useMarketplaceWords();
  const say = useMarketplaceSay();
  const toast = useToast();
  const sheet = useSheet();
  const send = useImportMarketplaceSkill(useOrgId());
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const free = agents.filter((a) => !hasSkill(skill, a));
  const agentIds = agents.filter((a) => picked.has(a.id)).map((a) => a.id);
  const toggle = (id: string) =>
    setPicked((now) => {
      const next = new Set(now);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const label = agentIds.length > 0 ? w.send.toBots(agentIds.length) : skill.installed ? w.send.save : w.send.toLibrary;
  const submit = () =>
    send.mutate(
      { itemId: skill.id, input: { agentIds, locale: i18n.language } },
      {
        onSuccess: () => {
          sheet.close();
          toast({
            title:
              agentIds.length > 0
                ? w.send.sent(skill.name, agentIds.length)
                : skill.installed
                  ? w.send.saved(skill.name)
                  : w.send.stored(skill.name),
          });
        },
        onError: (e) => toast({ title: say(e), icon: "x" }),
      },
    );
  return (
    <View style={styles.sheet}>
      <SheetTitle title={w.send.title(skill.name)} subtitle={skill.summary || skill.description} />
      {agents.length === 0 ? (
        <Text variant="small" tone="muted">
          {w.send.noAgents}
        </Text>
      ) : (
        <>
          {agentIds.length > 0 ? (
            <Text variant="footnote" tone="muted">
              {w.send.selected(agentIds.length)}
            </Text>
          ) : null}
          <GroupedList>
            {free.length > 1 ? (
              <GroupedRow
                label={w.send.selectAll}
                checked={free.every((a) => picked.has(a.id))}
                onPress={() =>
                  setPicked(free.every((a) => picked.has(a.id)) ? new Set() : new Set(free.map((a) => a.id)))
                }
              />
            ) : null}
            {agents.map((a) => {
              const already = hasSkill(skill, a);
              return (
                <GroupedRow
                  key={a.id}
                  label={a.name}
                  sub={already ? w.send.has : `@${a.handle}`}
                  leading={
                    <AgentAvatar
                      agent={{
                        ...fullLook(a.appearance),
                        id: a.id,
                        name: a.name,
                        handle: a.handle,
                        role: a.role,
                        photo: a.photo,
                      }}
                      size={28}
                      live={false}
                    />
                  }
                  checked={already || picked.has(a.id)}
                  disabled={already}
                  onPress={() => toggle(a.id)}
                />
              );
            })}
          </GroupedList>
          {!admin && agentIds.length === 0 && !skill.installed ? (
            <Text variant="footnote" tone="muted">
              {w.send.personalNote}
            </Text>
          ) : null}
        </>
      )}
      <Button
        variant="primary"
        wide
        label={label}
        loading={send.isPending}
        disabled={skill.installed && agentIds.length === 0}
        onPress={submit}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { gap: 12 },
});
