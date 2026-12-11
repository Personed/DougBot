import { useAgentProposal, useCreateProposedAgent } from "@talos/client";
import { proposalLines, proposalStatus } from "@talos/client/lib/action-cards";
import { AGENT_HANDLE, cleanHandle } from "@talos/client/lib/new-agent";
import { can } from "@talos/client/lib/permissions";
import { isRightHand } from "@talos/client/lib/right-hand";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, EmptyState, fieldText, GroupedFooter, GroupedHeader, GroupedList, GroupedRow, Text } from "@/ui";
import { router } from "@/ui/navigation";
import { openConnectAi } from "../ai/NoAiCard";
import { requestComposerText } from "../chat/composer-request";
import { chatHref } from "../links/logic";
import { useFailed } from "../routines/hooks";
import { SettingsPage } from "../settings/parts";
import { useColors, useDirectory, useMeId } from "../shared/hooks";
import { TextArea } from "../shared/TextArea";
import { useProposalLineWords } from "./ProposalCard";

/**
 * A proposed agent changed before it is created, in the app (ADR 0081 addendum 2026-11-20): its name, @, role and
 * instructions, then what it gets with a switch each (only to leave things out: anything else is given on its page
 * later). The one button creates it as left here, as "Criar" on the card does with the draft as it came, and "Criar e
 * testar" opens its DM with the first task in the composer.
 */
export function ProposalEditScreen({ messageId }: { messageId: string }) {
  const { t } = useTranslation();
  const { orgId } = useOrg();
  const proposal = useAgentProposal(orgId, messageId);
  const p = proposal.data;
  if (!p || proposalStatus(p) !== "open" || !p.canDecide)
    return (
      <SettingsPage title={t("rightHand.card.editFirst")}>
        {proposal.isPending ? null : (
          <EmptyState
            icon="agent"
            title={
              proposal.error && "status" in proposal.error && proposal.error.status === 403
                ? t("newAgent.proposalNoAccess")
                : t("newAgent.proposalClosed")
            }
          />
        )}
      </SettingsPage>
    );
  return <Form proposal={p} />;
}

function Form({ proposal: p }: { proposal: NonNullable<ReturnType<typeof useAgentProposal>["data"]> }) {
  const { t } = useTranslation();
  const { org, orgId } = useOrg();
  const c = useColors();
  const meId = useMeId();
  const dir = useDirectory();
  const failed = useFailed();
  const create = useCreateProposedAgent(orgId);
  const { draft } = p.params;
  const [name, setName] = useState(draft.name);
  const [handle, setHandle] = useState(draft.handle);
  const [role, setRole] = useState(draft.role);
  const [instructions, setInstructions] = useState(draft.instructions);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const { shown, needs } = useProposalLineWords(draft);
  const lines = proposalLines(p, { userId: meId ?? "", admin: can(org, "manage_agents") });
  const rightHand = isRightHand(dir.agentById.get(p.proposedByAgentId));
  // As on the card: only the person it was written for tries it with its first task.
  const firstTask = rightHand && p.forUserId === meId ? p.params.firstTask : undefined;
  const handleOk = AGENT_HANDLE.test(handle);
  const ready = name.trim().length > 0 && handleOk;
  const shownName = name.trim() || draft.name;
  const toggle = (key: string) =>
    setLeft((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const submit = () =>
    create.mutate(
      {
        messageId: p.messageId,
        test: Boolean(firstTask),
        edits: { name: name.trim(), handle, role: role.trim(), instructions, leave: [...left] },
      },
      {
        onSuccess: ({ agent, ai, testChannelId }) => {
          // Nothing to think with yet: it is created all the same, and Connect opens for it. Tried: its DM, the task in
          // the composer. Else back to the conversation, where the card says it was created.
          if (ai === "none") {
            router.back();
            openConnectAi({ agentId: agent.id });
          } else if (testChannelId) {
            if (firstTask) requestComposerText(testChannelId, firstTask);
            router.replace(chatHref(testChannelId));
          } else router.back();
        },
        onError: failed,
      },
    );
  return (
    <SettingsPage
      title={t("rightHand.card.editFirst")}
      subtitle={draft.name}
      locked={create.isPending}
      bottom={
        <Button
          variant="primary"
          wide
          icon={firstTask ? "bolt" : undefined}
          label={firstTask ? t("rightHand.card.createTest") : t("newAgent.create", { name: shownName })}
          disabled={!ready}
          loading={create.isPending}
          onPress={submit}
        />
      }
    >
      <GroupedHeader>{t("newAgent.name")}</GroupedHeader>
      <View style={[styles.field, { backgroundColor: c.raised }]}>
        <TextInput
          value={name}
          onChangeText={setName}
          maxLength={80}
          autoCapitalize="words"
          placeholder={t("newAgent.namePlaceholder")}
          placeholderTextColor={c.faint}
          accessibilityLabel={t("newAgent.name")}
          style={[styles.input, fieldText("body"), { color: c.ink }]}
        />
      </View>
      {name.trim() ? null : <GroupedFooter>{t("newAgent.errors.nameRequired")}</GroupedFooter>}

      <GroupedHeader>{t("newAgent.handle")}</GroupedHeader>
      <View style={[styles.field, { backgroundColor: c.raised }]}>
        <Text variant="body" tone="muted">
          @
        </Text>
        <TextInput
          value={handle}
          onChangeText={(v) => setHandle(cleanHandle(v))}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={t("newAgent.handlePlaceholder")}
          placeholderTextColor={c.faint}
          accessibilityLabel={t("newAgent.handle")}
          style={[styles.input, fieldText("body"), { color: c.ink }]}
        />
      </View>
      <GroupedFooter>
        {handleOk ? t("newAgent.handleHelp", { handle }) : t("newAgent.errors.handleFormat")}
      </GroupedFooter>

      <GroupedHeader>{t("newAgent.steps.role.name")}</GroupedHeader>
      <TextArea
        value={role}
        onChangeText={setRole}
        minHeight={48}
        scrollEnabled={false}
        maxLength={200}
        accessibilityLabel={t("newAgent.steps.role.name")}
      />

      <GroupedHeader>{t("newAgent.instructions")}</GroupedHeader>
      <TextArea
        value={instructions}
        onChangeText={setInstructions}
        placeholder={t("newAgent.instructionsPlaceholder")}
        accessibilityLabel={t("newAgent.instructions")}
        minHeight={180}
        scrollEnabled={false}
        limit={{ max: 50_000 }}
      />

      {lines.length > 0 ? (
        <>
          <GroupedHeader>{t("mobile.agentLite.editGets")}</GroupedHeader>
          <GroupedList>
            {lines.map((l) => {
              const { icon, text } = shown(l);
              const who = needs(l);
              return (
                <GroupedRow
                  key={l.key}
                  leading={<View style={styles.mark}>{icon}</View>}
                  label={text}
                  labelLines={3}
                  {...(who ? { sub: who } : {})}
                  toggle={!left.has(l.key)}
                  onPress={() => toggle(l.key)}
                />
              );
            })}
          </GroupedList>
          <GroupedFooter>{t("mobile.agentLite.editGetsHelp")}</GroupedFooter>
        </>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  field: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 14, paddingHorizontal: 14, minHeight: 48 },
  input: { flex: 1, paddingVertical: 12 },
  mark: { width: 20, alignItems: "center" },
});
