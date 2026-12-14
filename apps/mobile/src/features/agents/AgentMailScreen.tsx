import {
  type AgentInbox,
  type AgentInboxFolder,
  type AgentInboxItem,
  ApiError,
  useAgentInbox,
  useAgentInboxAction,
  useAgentInboxMessages,
} from "@talos/client";
import { managesAgent } from "@talos/client/lib/audience";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TextInput, View } from "react-native";
import {
  Button,
  EmptyState,
  Filters,
  GroupedField,
  GroupedFooter,
  GroupedList,
  GroupedRow,
  Icon,
  SearchField,
  SkeletonList,
  Text,
  useFieldText,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { confirmAction, Gap, SettingsPage } from "../settings/parts";
import { useColors, useDirectory, useOrgId, useWhen } from "../shared/hooks";
import { copyText, successHaptic } from "../shared/parts";
import { addressTail, cleanLocal, createRefusal, MAIL_FOLDERS, mailShown, suggestedLocal } from "./agent-mail";

/** Opens an agent's own mailbox (docs/adr/doug-0134-agent-mailbox.md). */
export const openAgentMail = (agentId: string) =>
  router.push({ pathname: "/agent-mail/[id]", params: { id: agentId } });

/** Opens one email of an agent's mailbox. */
export const openAgentMailMessage = (agentId: string, messageId: string) =>
  router.push({ pathname: "/agent-mail-message/[id]", params: { id: agentId, message: messageId } });

/** The profile's "E-mail" row: shown, the address (or none yet) and what is unread. */
export function useAgentMailRow(agentId: string, manages: boolean) {
  const inbox = useAgentInbox(useOrgId(), agentId, manages);
  const box = inbox.data?.mailbox ?? null;
  return { shown: mailShown(inbox.data, manages), address: box?.address ?? null, unread: box?.unread ?? 0 };
}

/**
 * The agent's own mailbox, as the web's dialog from its fact sheet: with none yet, the address to make (its own part,
 * the workspace's part and the domain fixed after it), which also makes the routine that wakes the agent on each email;
 * with one, the address (a tap copies it), the routine, the folders, a search and the emails, and its removal. Only
 * who manages the agent, and only on a server with `AGENT_MAIL_DOMAIN`.
 */
export function AgentMailScreen({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const agent = useDirectory().agentById.get(agentId);
  const manages = managesAgent(agent);
  const inbox = useAgentInbox(orgId, agentId, manages);
  const title = t("mail.inbox.title");
  const subtitle = agent?.name;
  if (!agent || (manages && inbox.isLoading)) {
    return (
      <SettingsPage title={title} subtitle={subtitle}>
        <SkeletonList rows={3} />
      </SettingsPage>
    );
  }
  if (!inbox.data || !mailShown(inbox.data, manages)) {
    return (
      <SettingsPage title={title} subtitle={subtitle}>
        <EmptyState size="page" icon="mail" title={t("mail.inbox.noAddress")} />
      </SettingsPage>
    );
  }
  const box = inbox.data.mailbox;
  return (
    <SettingsPage title={title} subtitle={subtitle}>
      {box ? (
        <Mailbox agentId={agentId} box={box} sends={inbox.data.sends} />
      ) : (
        <NewAddress agentId={agentId} inbox={inbox.data} />
      )}
    </SettingsPage>
  );
}

function NewAddress({ agentId, inbox }: { agentId: string; inbox: AgentInbox }) {
  const { t } = useTranslation();
  const c = useColors();
  const words = useFieldText("body");
  const { create } = useAgentInboxAction(useOrgId(), agentId);
  const tail = addressTail(inbox.workspacePart, inbox.domain);
  const [local, setLocal] = useState(() => suggestedLocal(inbox.suggested, tail));
  const [error, setError] = useState<string | null>(null);
  const clean = local.trim().toLowerCase();
  const submit = () => {
    if (create.isPending) return;
    setError(null);
    create.mutate(
      {
        local: clean || null,
        routine: { name: t("mail.inbox.routine.name"), prompt: t("mail.inbox.routine.prompt") },
      },
      {
        onSuccess: () => successHaptic(),
        onError: (e) => setError(t(`mail.inbox.${createRefusal(e instanceof ApiError ? e.code : undefined)}`)),
      },
    );
  };
  return (
    <>
      <GroupedFooter>{t("mail.inbox.hint")}</GroupedFooter>
      <GroupedList>
        <GroupedField label={t("mail.inbox.address")} stacked>
          <View style={styles.address}>
            <TextInput
              value={local}
              onChangeText={(text) => {
                setLocal(cleanLocal(text));
                setError(null);
              }}
              placeholder="…"
              placeholderTextColor={c.faint}
              maxLength={32}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              returnKeyType="done"
              onSubmitEditing={submit}
              accessibilityLabel={t("mail.inbox.address")}
              style={[styles.input, words, { color: c.ink }]}
            />
            <Text variant="body" tone="muted" numberOfLines={1} style={styles.tail}>
              {tail}
            </Text>
          </View>
        </GroupedField>
      </GroupedList>
      {error ? (
        <Text variant="footnote" tone="danger" style={styles.note}>
          {error}
        </Text>
      ) : null}
      <Gap />
      <Button
        variant="primary"
        label={create.isPending ? t("mail.inbox.creating") : t("mail.inbox.create")}
        loading={create.isPending}
        onPress={submit}
      />
    </>
  );
}

function Mailbox({
  agentId,
  box,
  sends,
}: {
  agentId: string;
  box: NonNullable<AgentInbox["mailbox"]>;
  sends: boolean;
}) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const actions = useAgentInboxAction(orgId, agentId);
  const [folder, setFolder] = useState<AgentInboxFolder>("inbox");
  const [q, setQ] = useState("");
  const messages = useAgentInboxMessages(orgId, agentId, { folder, q: q.trim() || undefined });
  const list = messages.data ?? [];
  const folderName = (f: AgentInboxFolder) =>
    f === "drafts" ? t("mobile.agentMail.drafts") : t(`mail.inbox.folder.${f}`);
  const copy = () =>
    void copyText(box.address).then((ok) => {
      if (ok) toast({ title: t("mail.inbox.copied") });
    });
  const remove = () =>
    confirmAction({
      title: t("mail.inbox.removeTitle"),
      // The address under the question, whole: the system's title would cut it.
      text: `${box.address}\n\n${t("mail.inbox.removeText")}`,
      action: t("mail.inbox.remove"),
      cancel: t("mobile.common.cancel"),
      onConfirm: () =>
        actions.remove.mutate(undefined, {
          onSuccess: () => {
            successHaptic();
            toast({ title: t("mail.inbox.removed") });
          },
        }),
    });
  const routine = box.routine;
  return (
    <>
      <GroupedList>
        <GroupedRow
          icon="mail"
          label={box.address}
          labelLines={0}
          {...(box.unread > 0 ? { value: t("mail.inbox.unread", { count: box.unread }) } : {})}
          trailing={<Icon name="copy" size={17} />}
          onPress={copy}
        />
        <GroupedRow
          icon={routine?.active ? "check" : "clock"}
          label={
            routine?.active
              ? t("mail.inbox.routineOn")
              : routine
                ? t("mail.inbox.routinePaused")
                : t("mail.inbox.routineNone")
          }
          labelLines={0}
          {...(routine
            ? {
                chevron: true,
                onPress: () => router.push({ pathname: "/routines", params: { agent: agentId } }),
              }
            : {})}
        />
        {routine ? null : (
          <GroupedRow
            icon="calendar"
            label={t("mail.inbox.routineMake")}
            disabled={actions.restoreRoutine.isPending}
            onPress={() =>
              actions.restoreRoutine.mutate({
                name: t("mail.inbox.routine.name"),
                prompt: t("mail.inbox.routine.prompt"),
              })
            }
          />
        )}
      </GroupedList>
      <GroupedFooter>{sends ? t("mail.inbox.hint") : t("mail.inbox.noSend")}</GroupedFooter>
      <View style={styles.tools}>
        <Filters
          items={MAIL_FOLDERS.map((f) => ({ key: f, label: folderName(f) }))}
          value={folder}
          onChange={(key) => setFolder(key as AgentInboxFolder)}
        />
        {list.length > 0 || q ? (
          <SearchField
            value={q}
            onChangeText={setQ}
            maxLength={200}
            placeholder={t("mail.inbox.search")}
            accessibilityLabel={t("mail.inbox.search")}
          />
        ) : null}
      </View>
      {messages.isLoading ? (
        <SkeletonList rows={3} />
      ) : list.length === 0 ? (
        <EmptyState size="inline" icon="mail" title={t("mail.inbox.empty")} />
      ) : (
        <GroupedList>
          {list.map((m) => (
            <MessageRow key={m.id} agentId={agentId} message={m} />
          ))}
        </GroupedList>
      )}
      <Gap />
      <GroupedList>
        <GroupedRow
          icon="trash"
          label={t("mail.inbox.remove")}
          danger
          disabled={actions.remove.isPending}
          onPress={remove}
        />
      </GroupedList>
    </>
  );
}

/** One email: its subject, who sent it and when; a dot while unread, a clip where it carries files. */
function MessageRow({ agentId, message: m }: { agentId: string; message: AgentInboxItem }) {
  const { t } = useTranslation();
  const c = useColors();
  const when = useWhen();
  const from = m.from?.name || m.from?.address || "";
  return (
    <GroupedRow
      label={m.subject || t("mail.inbox.noSubject")}
      sub={[from, when.short(m.date)].filter(Boolean).join(" · ")}
      {...(m.unread ? { leading: <View style={[styles.dot, { backgroundColor: c.green }]} /> } : {})}
      {...(m.attachments.length > 0 ? { trailing: <Icon name="file" size={15} color={c.faint} /> } : {})}
      chevron
      onPress={() => openAgentMailMessage(agentId, m.id)}
    />
  );
}

const styles = StyleSheet.create({
  address: { flexDirection: "row", alignItems: "center", gap: 2 },
  input: { flexShrink: 1, minWidth: 64, paddingVertical: 4 },
  tail: { flexShrink: 1 },
  note: { paddingHorizontal: 16, paddingTop: 8 },
  tools: { gap: 12, paddingTop: 24, paddingBottom: 12 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
