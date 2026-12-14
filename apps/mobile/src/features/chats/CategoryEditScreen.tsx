import { useSetSidebarView, useSidebarView } from "@talos/client";
import {
  addFolder,
  byLatest,
  type ConversationKey,
  deleteFolder,
  FOLDER_NAME_MAX,
  folderOf,
  renameFolder,
  setFolderItems,
} from "@talos/client/lib/lab-list";
import { matchesWords } from "@talos/ui/search";
import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, StyleSheet, TextInput } from "react-native";
import { GroupedField, GroupedHeader, GroupedList, GroupedRow, SearchField, Text, useFieldText, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { Gap, SettingsPage } from "../settings/parts";
import { AgentFace, Face } from "../shared/Face";
import { useColors, useDirectory, useOrgId } from "../shared/hooks";
import { successHaptic } from "../shared/parts";
import { ChannelFace } from "./ConversationRowView";
import { type LabRow, labKeyOf } from "./lab-list";
import type { ConversationRow } from "./logic";
import { useLabSource } from "./useLabSource";

/** With more conversations than this, a search over them. */
const SEARCH_FROM = 8;

/** The kinds of conversations, in the order the screen lists them (`mobile.chats.section.*`). */
const KINDS = ["agents", "channels", "people"] as const;
type Kind = (typeof KINDS)[number];
const kindOf = (key: ConversationKey): Kind =>
  key.startsWith("a:") ? "agents" : key.startsWith("c:") ? "channels" : "people";

/** A new category's id: short and random, as the web's. */
const newFolderId = () => Math.random().toString(36).slice(2, 14);

/**
 * A person's own category of conversations, made or edited in one place (the owner's pass of 4 December 2026): its
 * name and what goes in it, every conversation the list shows grouped as Agentes, Grupos and Pessoas, newest first,
 * one tap each (a conversation is in one category at most: one in another says so, and moving it here takes it from
 * there). Editing, the category can also be deleted (its conversations stay in the list). The same categories as the
 * web's tabs (`SidebarView.folders`, the rules of `@talos/client/lib/lab-list`), saved on the server.
 * `folderId`: the category to edit; none makes one, with `withKey` already in it (a row's "Nova categoria").
 */
export function CategoryEditScreen({ folderId, withKey }: { folderId?: string; withKey?: ConversationKey }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const c = useColors();
  const words = useFieldText("body");
  const toast = useToast();
  const folders = useSidebarView(orgId).folders ?? [];
  const setView = useSetSidebarView(orgId);
  const folder = folderId ? folders.find((f) => f.id === folderId) : undefined;
  const dir = useDirectory();
  const source = useLabSource();
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: LabRow[] = [];
    for (const row of source) {
      const key = labKeyOf(row);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ key, name: rowName(row, dir.nameOf), at: row.at, row });
    }
    return byLatest(out);
  }, [source, dir.nameOf]);
  const [name, setName] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [q, setQ] = useState("");
  const shownName = name ?? folder?.name ?? "";
  const chosen = picked ?? new Set<string>(folder ? folder.items : withKey ? [withKey] : []);
  const shown = q.trim() ? rows.filter((r) => matchesWords(r.name, q)) : rows;
  const groups = KINDS.map((kind) => ({ kind, rows: shown.filter((r) => kindOf(r.key) === kind) })).filter(
    (g) => g.rows.length > 0,
  );

  const toggle = (key: string) =>
    setPicked(() => {
      const next = new Set(chosen);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  // What goes in it: the ones chosen on screen in the list's order, then any the list doesn't show (a hidden agent,
  // a group left): they stay where they were.
  const keysOf = () => {
    const listed = rows.filter((r) => chosen.has(r.key)).map((r) => r.key);
    const rest = [...chosen].filter((k) => !rows.some((r) => r.key === k)) as ConversationKey[];
    return [...listed, ...rest];
  };
  const save = () => {
    const clean = shownName.trim();
    if (!clean) return toast({ title: t("channelCategories.nameEmpty"), icon: "x" });
    const keys = keysOf();
    if (folder) {
      setView((now) => ({
        ...now,
        folders: setFolderItems(renameFolder(now.folders ?? [], folder.id, clean), folder.id, keys),
      }));
    } else {
      const id = newFolderId();
      setView((now) => {
        const made = addFolder(now.folders ?? [], clean, id);
        return made ? { ...now, folders: setFolderItems(made, id, keys) } : now;
      });
    }
    successHaptic();
    router.back();
  };
  const askDelete = () =>
    folder &&
    Alert.alert(t("mobile.categories.deleteTitle", { name: folder.name }), undefined, [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("lab.folders.delete"),
        style: "destructive",
        onPress: () => {
          setView((now) => ({ ...now, folders: deleteFolder(now.folders ?? [], folder.id) }));
          router.back();
        },
      },
    ]);

  return (
    <SettingsPage
      title={folder ? t("lab.folders.edit") : t("lab.folders.new")}
      action={{
        label: folder ? t("common.save") : t("mobile.categories.create"),
        onPress: save,
        disabled: !shownName.trim(),
      }}
    >
      <Gap />
      <GroupedList>
        <GroupedField label={t("lab.folders.name")}>
          <TextInput
            value={shownName}
            onChangeText={setName}
            placeholder={t("lab.folders.placeholder")}
            placeholderTextColor={c.faint}
            maxLength={FOLDER_NAME_MAX}
            autoFocus={!folder}
            autoCapitalize="sentences"
            returnKeyType="done"
            style={[styles.input, words, { color: c.ink }]}
          />
        </GroupedField>
      </GroupedList>
      {rows.length > SEARCH_FROM ? (
        <SearchField
          value={q}
          onChangeText={setQ}
          placeholder={t("lab.folders.find")}
          accessibilityLabel={t("lab.folders.find")}
          autoCorrect={false}
        />
      ) : null}
      {groups.length === 0 ? (
        <Text variant="body" tone="faint" style={styles.empty}>
          {t("lab.noMatch")}
        </Text>
      ) : (
        groups.map((g, i) => (
          <Fragment key={g.kind}>
            {i > 0 ? <Gap /> : null}
            <GroupedHeader>{t(`mobile.chats.section.${g.kind}`)}</GroupedHeader>
            <GroupedList>
              {g.rows.map((r) => {
                const other = folderOf(folders, r.key);
                const elsewhere = other && other.id !== folder?.id && !chosen.has(r.key) ? other : null;
                return (
                  <GroupedRow
                    key={r.key}
                    leading={<RowFace row={r.row} />}
                    label={r.name}
                    {...(elsewhere ? { sub: t("lab.folders.inOther", { name: elsewhere.name }) } : {})}
                    checked={chosen.has(r.key)}
                    onPress={() => toggle(r.key)}
                  />
                );
              })}
            </GroupedList>
          </Fragment>
        ))
      )}
      {folder ? (
        <>
          <Gap />
          <GroupedList>
            <GroupedRow icon="trash" danger label={t("lab.folders.delete")} onPress={askDelete} />
          </GroupedList>
        </>
      ) : null}
      <Gap />
    </SettingsPage>
  );
}

/** A conversation's name as the list says it (`useLabMenus`' `nameOf`): a group by its shown name, else the person's. */
const rowName = (r: ConversationRow, nameOf: (who: { type: "agent" | "person"; id: string }) => string) =>
  r.kind === "channel" ? r.displayName || `#${r.name}` : r.kind === "dm" ? nameOf(r.with) : "";

/** A conversation's face in the list, at the rows' small size: the agent, the person or the group's own photo. */
function RowFace({ row }: { row: ConversationRow }) {
  if (row.kind === "dm")
    return row.with.type === "agent" ? (
      <AgentFace agentId={row.with.id} size={30} live={false} />
    ) : (
      <Face who={{ type: row.with.type, id: row.with.id }} size={30} live={false} />
    );
  if (row.kind === "channel") return <ChannelFace channelId={row.channelId} icon={row.icon} size={30} />;
  return null;
}

const styles = StyleSheet.create({
  input: { flex: 1, paddingVertical: 12, paddingHorizontal: 0 },
  empty: { textAlign: "center", paddingVertical: 24 },
});
