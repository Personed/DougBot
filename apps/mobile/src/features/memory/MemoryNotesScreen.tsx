import { type Memory, useOrgMemories, useWikiTree } from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { EmptyState, GroupedList, GroupedRow, IconButton, SearchField, SectionHeader, SkeletonList } from "@/ui";
import { router } from "@/ui/navigation";
import { AgentFace } from "../shared/Face";
import { useDirectory, useOrgId } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { newWikiPage, openWikiPage } from "../wiki/WikiScreen";
import { memoryNotes } from "./notes";

const NO_MEMORIES: Memory[] = [];

/**
 * Memória as one page of notes (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26, §6; the phone's in
 * docs/adr/doug-0070-native-chrome.md): the team's notes (the wiki's pages, the same store and rules) and, under them,
 * one note per agent with what it learned, with one search over both. A note opens its page; an agent's, its memories.
 * "Nova nota" where the person may write the wiki.
 */
export function MemoryNotesScreen() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const { org } = useOrg();
  const dir = useDirectory();
  const tree = useWikiTree(orgId);
  const memories = useOrgMemories(orgId);
  const [query, setQuery] = useState("");
  const notes = useMemo(
    () => memoryNotes(tree.data ?? [], memories.data ?? NO_MEMORIES, (id) => dir.agentById.get(id)?.name ?? "", query),
    [tree.data, memories.data, dir.agentById, query],
  );
  const writes = can(org, "edit_wiki");
  return (
    <PushedLargeTitle
      title={t("lab.memory")}
      grouped
      keyboard
      {...(writes
        ? { right: <IconButton icon="plus" label={t("lab.memoryNew")} onPress={() => newWikiPage()} /> }
        : {})}
    >
      <View style={styles.search}>
        <SearchField value={query} onChangeText={setQuery} placeholder={t("lab.memorySearch")} />
      </View>
      <SectionHeader title={t("lab.memoryNotes")} />
      {tree.isLoading ? (
        <SkeletonList rows={3} />
      ) : notes.pages.length === 0 ? (
        <EmptyState size="inline" title={query.trim() ? t("lab.noMatch") : t("lab.memoryNoNotes")} />
      ) : (
        <View style={styles.in}>
          <GroupedList>
            {notes.pages.map((p) => (
              <GroupedRow
                key={p.id}
                icon="doc"
                label={p.title}
                {...(p.folder ? { sub: p.folder } : {})}
                onPress={() => openWikiPage(p.slug)}
              />
            ))}
          </GroupedList>
        </View>
      )}
      {notes.agents.length > 0 ? (
        <>
          <SectionHeader title={t("lab.memoryLearned")} />
          <View style={styles.in}>
            <GroupedList>
              {notes.agents.map((a) => (
                <GroupedRow
                  key={a.agentId}
                  leading={<AgentFace agentId={a.agentId} size={28} framed={false} live={false} />}
                  label={t("lab.memoryOf", { name: a.name })}
                  sub={a.preview}
                  onPress={() => router.push({ pathname: "/memory", params: { agent: a.agentId } })}
                />
              ))}
            </GroupedList>
          </View>
        </>
      ) : null}
    </PushedLargeTitle>
  );
}

const styles = StyleSheet.create({
  search: { paddingHorizontal: 16, paddingBottom: 8 },
  in: { paddingHorizontal: 16 },
});
