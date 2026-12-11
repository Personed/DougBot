import { KANBAN_COLORS, type KanbanColor, useKanbanBoard, useUpdateKanbanBoard } from "@talos/client";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { Button, GroupedList, GroupedRow, Icon, Text, useFieldText } from "@/ui";
import { useFailed } from "../routines/hooks";
import { useColors, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";
import { cleanName, LABEL_HEX, labelHex, labelInk } from "./logic";

/** A label's color as the server takes it; one the phone doesn't know goes back to gray. */
const colorOf = (color: string): KanbanColor =>
  (KANBAN_COLORS as readonly string[]).includes(color) ? (color as KanbanColor) : "gray";

/** A label being written: one of the board's (its id) or a new one. */
type Draft = { id: string | null; name: string; color: KanbanColor };

/**
 * The board's labels in a sheet (docs/adr/doug-0050-boards.md): each with its color and name, its pencil opening it to
 * rename or recolor and its × deleting it (it leaves every card that had it); "Nova etiqueta" adds one. Saved at once,
 * the whole list as the server keeps it.
 */
export function LabelsManager({ boardId }: { boardId: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const sheet = useSheet();
  const failed = useFailed();
  const field = useFieldText("body");
  const board = useKanbanBoard(orgId, boardId).data;
  const update = useUpdateKanbanBoard(orgId, boardId);
  const [draft, setDraft] = useState<Draft | null>(null);
  if (!board) return null;
  const save = (labels: readonly { id?: string; name: string; color: string }[]) =>
    update.mutate(
      { labels: labels.map((l) => ({ ...(l.id ? { id: l.id } : {}), name: l.name, color: colorOf(l.color) })) },
      { onError: failed },
    );
  const done = () => {
    if (!draft) return;
    const name = cleanName(draft.name);
    if (draft.id === null) save([...board.labels, { name, color: draft.color }]);
    else save(board.labels.map((l) => (l.id === draft.id ? { ...l, name, color: draft.color } : l)));
    setDraft(null);
  };
  const colorName = (color: string) => t(`mobile.kanban.labelsEdit.colors.${color}`);
  return (
    <>
      <SheetTitle title={t("mobile.kanban.labelsEdit.title")} subtitle={board.name} />
      {board.labels.length === 0 && !draft ? (
        <Text variant="body" tone="muted">
          {t("mobile.kanban.labelsEdit.none")}
        </Text>
      ) : null}
      {board.labels.length > 0 ? (
        <GroupedList>
          {board.labels.map((l) => (
            <GroupedRow
              key={l.id}
              label={l.name || colorName(l.color)}
              leading={<View style={[styles.swatch, { backgroundColor: labelHex(l.color) }]} />}
              buttons={[
                {
                  icon: "pen",
                  label: `${t("mobile.kanban.labelsEdit.rename")}: ${l.name || colorName(l.color)}`,
                  onPress: () =>
                    setDraft({
                      id: l.id,
                      name: l.name,
                      color: colorOf(l.color),
                    }),
                },
              ]}
              remove={{
                label: `${t("mobile.kanban.labelsEdit.remove")}: ${l.name || colorName(l.color)}`,
                onPress: () => save(board.labels.filter((x) => x.id !== l.id)),
              }}
            />
          ))}
        </GroupedList>
      ) : null}
      {draft ? (
        <View style={styles.form}>
          <TextInput
            value={draft.name}
            onChangeText={(name) => setDraft({ ...draft, name })}
            placeholder={t("mobile.kanban.labelsEdit.name")}
            placeholderTextColor={c.faint}
            accessibilityLabel={t("mobile.kanban.labelsEdit.name")}
            autoFocus
            maxLength={60}
            returnKeyType="done"
            onSubmitEditing={done}
            style={[styles.field, field, { color: c.ink, backgroundColor: c.raised }]}
          />
          <View style={styles.colors} accessibilityLabel={t("mobile.kanban.labelsEdit.color")}>
            {KANBAN_COLORS.map((color) => {
              const on = draft.color === color;
              return (
                <Pressable
                  key={color}
                  onPress={() => setDraft({ ...draft, color })}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={colorName(color)}
                  hitSlop={4}
                  style={({ pressed }) => [
                    styles.color,
                    { backgroundColor: LABEL_HEX[color] },
                    on ? { borderColor: c.ink } : null,
                    pressed ? styles.pressed : null,
                  ]}
                >
                  {on ? <Icon name="check" size={16} color={labelInk(color)} /> : null}
                </Pressable>
              );
            })}
          </View>
          <View style={styles.acts}>
            <View style={styles.grow}>
              <Button variant="primary" wide label={t("mobile.kanban.save")} onPress={done} />
            </View>
            <View style={styles.grow}>
              <Button variant="secondary" wide label={t("mobile.common.cancel")} onPress={() => setDraft(null)} />
            </View>
          </View>
        </View>
      ) : (
        <>
          <Button
            variant="secondary"
            wide
            icon="plus"
            label={t("mobile.kanban.labelsEdit.add")}
            onPress={() => setDraft({ id: null, name: "", color: "blue" })}
          />
          <Button variant="primary" wide label={t("mobile.common.done")} onPress={() => sheet.close()} />
        </>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  swatch: { width: 28, height: 12, borderRadius: 4 },
  form: { gap: 12 },
  field: { minHeight: 44, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  colors: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  color: {
    width: 36,
    height: 36,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  acts: { flexDirection: "row", gap: 8 },
  grow: { flex: 1 },
  pressed: { opacity: 0.7 },
});
