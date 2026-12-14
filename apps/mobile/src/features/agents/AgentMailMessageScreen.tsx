import { type ApiClient, useAgentInboxMessage, useApi } from "@talos/client";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, View } from "react-native";
import { appHeaders, readCookie } from "@/lib/auth";
import { GroupedField, GroupedHeader, GroupedList, GroupedRow, SkeletonList, Text, useToast } from "@/ui";
import { safeFileName } from "../files/logic";
import { SettingsPage } from "../settings/parts";
import { useOrgId, useWhen } from "../shared/hooks";
import { personLine } from "./agent-mail";

type Attachment = { index: number; filename: string; contentType: string };

/** A file of an email, fetched with the session and handed to the system's share sheet (save, open in another app). */
async function shareAttachment(api: ApiClient, orgId: string, agentId: string, messageId: string, a: Attachment) {
  if (!(await Sharing.isAvailableAsync())) throw new Error("sharing unavailable");
  const dir = new Directory(Paths.cache, "agent-mail", messageId);
  dir.create({ intermediates: true, idempotent: true });
  const name = safeFileName(a.filename);
  const file = new File(dir, name);
  if (file.exists) file.delete();
  const done = await File.downloadFileAsync(api.mail.inboxAttachmentUrl(orgId, agentId, messageId, a.index), file, {
    headers: appHeaders(await readCookie()),
    idempotent: true,
  });
  // On iOS the name already carries the extension; a MIME type there would add a second one.
  await Sharing.shareAsync(
    done.uri,
    Platform.OS === "android" && a.contentType ? { mimeType: a.contentType, dialogTitle: name } : {},
  );
}

/**
 * One email of an agent's mailbox (docs/adr/doug-0134-agent-mailbox.md): who sent it and to whom, its words and its
 * files. Opening it marks it read, so the mailbox's count goes down.
 */
export function AgentMailMessageScreen({ agentId, messageId }: { agentId: string; messageId: string }) {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const toast = useToast();
  const when = useWhen();
  const message = useAgentInboxMessage(orgId, agentId, messageId || null);
  const [opening, setOpening] = useState<number | null>(null);
  const m = message.data;
  if (!m) {
    return (
      <SettingsPage title={t("mail.inbox.title")}>
        {message.isError ? (
          <Text tone="muted" style={styles.words}>
            {t("mobile.app.failed")}
          </Text>
        ) : (
          <SkeletonList rows={3} />
        )}
      </SettingsPage>
    );
  }
  const open = (a: Attachment) => {
    setOpening(a.index);
    shareAttachment(api, orgId, agentId, m.id, a)
      .catch(() => toast({ title: t("mobile.app.failed"), icon: "x" }))
      .finally(() => setOpening(null));
  };
  return (
    <SettingsPage title={m.subject || t("mail.inbox.noSubject")} subtitle={`${when.day(m.date)} ${when.time(m.date)}`}>
      <GroupedList>
        <GroupedField label={t("mail.inbox.from")}>
          <Text selectable numberOfLines={2}>
            {m.from ? personLine(m.from) : ""}
          </Text>
        </GroupedField>
        <GroupedField label={t("mail.inbox.to")}>
          <Text selectable numberOfLines={3}>
            {m.to.map(personLine).join(", ")}
          </Text>
        </GroupedField>
      </GroupedList>
      <View style={styles.body}>
        <Text selectable>{m.text}</Text>
      </View>
      {m.attachments.length > 0 ? (
        <>
          <GroupedHeader>{t("mail.inbox.attachments")}</GroupedHeader>
          <GroupedList>
            {m.attachments.map((a) => (
              <GroupedRow
                key={a.index}
                icon="download"
                label={a.filename}
                disabled={opening !== null}
                onPress={() => open(a)}
              />
            ))}
          </GroupedList>
        </>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingVertical: 24 },
  words: { paddingHorizontal: 16, paddingTop: 16 },
});
