import { KANBAN_TEMPLATES, type KanbanTemplate, useCreateKanbanBoard } from "@talos/client";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GroupedHeader, GroupedList, GroupedRow, Locked, useTheme, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { useFailed } from "../routines/hooks";
import { useOrgId } from "../shared/hooks";
import { PushedHeader, successHaptic } from "../shared/parts";
import { TextArea } from "../shared/TextArea";
import { cleanName, kanbanHref, templateInput } from "./logic";

/** The longest board name the server keeps. */
const NAME_MAX = 120;

/**
 * "Novo quadro", pushed from Quadros (docs/adr/doug-0050-boards.md): its name and what it starts from (a strategic
 * schedule by week, an action board, a content calendar, or blank). The lists and labels go in the person's language.
 * "Criar" in the bar opens the new board.
 */
export function NewBoardScreen() {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const insets = useSafeAreaInsets();
  const orgId = useOrgId();
  const toast = useToast();
  const failed = useFailed();
  const create = useCreateKanbanBoard(orgId);
  const [name, setName] = useState("");
  const [pick, setPick] = useState<KanbanTemplate["id"]>("actions");
  const word = (group: "lists" | "labels" | "fields" | "options", key: string) => t(`mobile.kanban.${group}.${key}`);
  const ready = cleanName(name).length > 0 && !create.isPending;
  const submit = () => {
    if (!ready) return;
    const template = KANBAN_TEMPLATES.find((x) => x.id === pick) ?? KANBAN_TEMPLATES[0];
    if (!template) return;
    create.mutate(
      { name: cleanName(name), ...templateInput(template, word) },
      {
        onSuccess: (board) => {
          successHaptic();
          toast({ title: t("mobile.kanban.created"), icon: "check" });
          router.replace(kanbanHref(board.id));
        },
        onError: failed,
      },
    );
  };
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped }]}>
      <PushedHeader
        title={t("mobile.kanban.newBoard")}
        solid={false}
        grouped
        action={{ label: t("mobile.kanban.create"), disabled: !ready, onPress: submit }}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[styles.in, { paddingBottom: 24 + insets.bottom }]}
      >
        <Locked when={create.isPending}>
          <View>
            <GroupedHeader>{t("mobile.kanban.name")}</GroupedHeader>
            <TextArea
              value={name}
              onChangeText={setName}
              placeholder={t("mobile.kanban.namePlaceholder")}
              accessibilityLabel={t("mobile.kanban.name")}
              multiline={false}
              minHeight={50}
              maxLength={NAME_MAX}
              returnKeyType="done"
              autoFocus
            />
          </View>
          <View>
            <GroupedHeader>{t("mobile.kanban.startFrom")}</GroupedHeader>
            <GroupedList>
              {KANBAN_TEMPLATES.map((tpl) => (
                <GroupedRow
                  key={tpl.id}
                  label={t(`mobile.kanban.templates.${tpl.id}`)}
                  sub={
                    tpl.lists.length > 0
                      ? tpl.lists.map((key) => word("lists", key)).join(" · ")
                      : t("mobile.kanban.blankText")
                  }
                  subLines={2}
                  checked={pick === tpl.id}
                  onPress={() => setPick(tpl.id)}
                />
              ))}
            </GroupedList>
          </View>
        </Locked>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  in: { paddingHorizontal: 16, paddingTop: 4, gap: 8 },
});
