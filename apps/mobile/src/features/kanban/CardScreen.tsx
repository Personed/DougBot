import type { KanbanAuthor, KanbanBoard, KanbanCard, KanbanCardPatch, KanbanFieldDef } from "@talos/client";
import {
  cardOf,
  checklistCount,
  dueState,
  formatFieldValue,
  isCardStale,
  useAgents,
  useDeleteKanbanCard,
  useKanbanBoard,
  useKanbanComment,
  useMembers,
  useRemoveKanbanComment,
  useUpdateKanbanCard,
} from "@talos/client";
import { listsAgent } from "@talos/client/lib/audience";
import { can } from "@talos/client/lib/permissions";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  View,
} from "react-native";
import { useOrg } from "@/providers/org";
import { Button, GroupedHeader, GroupedList, GroupedRow, IconButton, Text, useFieldText, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { DateSheet } from "../portal/CardEdit";
import { useFailed } from "../routines/hooks";
import { Face } from "../shared/Face";
import { useColors, useDirectory, useMeId, useOrgId, usePullRefresh, useWhen } from "../shared/hooks";
import { pickOne, showActionSheet } from "../shared/PickerSheet";
import { PromptForm, SheetTitle } from "../shared/PromptForm";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { PushedHeader, successHaptic } from "../shared/parts";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import {
  cardSteps,
  dueText,
  faceOf,
  labelHex,
  labelInk,
  labelsOn,
  newestFirst,
  placeOf,
  sameMember,
  toggled,
  toggledMember,
} from "./logic";

/**
 * One card of a board (docs/adr/doug-0050-boards.md), pushed from the board: its title, list and place in it, done,
 * due day, labels and members, each changed in place; its description (saved when the field is left), its checklist
 * (ticked, added to, edited, taken from) and what was said about it (one's own comment deleted with its ×). "…" deletes
 * it. Every change shows at once and goes back if the server refuses it. Whoever may only read sees it all, unchanged.
 */
export function CardScreen({ boardId, cardId }: { boardId: string; cardId: string }) {
  return (
    <SheetHostProvider>
      <CardPage boardId={boardId} cardId={cardId} />
    </SheetHostProvider>
  );
}

/** A card's fields saved at once, a refusal as a toast. */
function useCardPatch(boardId: string, cardId: string) {
  const orgId = useOrgId();
  const failed = useFailed();
  const update = useUpdateKanbanCard(orgId, boardId);
  return (patch: KanbanCardPatch, onSaved?: () => void) =>
    update.mutate({ cardId, ...patch }, { onError: failed, ...(onSaved ? { onSuccess: onSaved } : {}) });
}

function useMayChange() {
  const { org } = useOrg();
  return can(org, "post");
}

function CardPage({ boardId, cardId }: { boardId: string; cardId: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const board = useKanbanBoard(orgId, boardId);
  const pull = usePullRefresh(() => board.refetch());
  const card = cardOf(board.data, cardId);
  if (!card || !board.data) {
    return (
      <View style={[styles.fill, { backgroundColor: c.grouped }]}>
        <PushedHeader title="" solid={false} grouped />
        <View style={styles.center}>
          {board.isLoading ? (
            <ActivityIndicator color={c.muted} />
          ) : (
            <Text tone="muted" style={styles.centerText}>
              {t("mobile.kanban.card.notFound")}
            </Text>
          )}
        </View>
      </View>
    );
  }
  return (
    <PushedLargeTitle
      title={card.title}
      grouped
      keyboard
      right={<CardMenu board={board.data} card={card} />}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      <View style={styles.parts}>
        <Facts board={board.data} card={card} />
        {board.data.fields && board.data.fields.length > 0 ? <CustomFields board={board.data} card={card} /> : null}
        <Description boardId={boardId} card={card} />
        <Checklist boardId={boardId} card={card} />
        <Comments boardId={boardId} card={card} />
      </View>
    </PushedLargeTitle>
  );
}

/** "…" in the bar: archive/restore or delete the card, asked first. */
function CardMenu({ board, card }: { board: KanbanBoard; card: KanbanCard }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const failed = useFailed();
  const may = useMayChange();
  const update = useUpdateKanbanCard(orgId, board.id);
  const remove = useDeleteKanbanCard(orgId, board.id);
  if (!may) return null;
  const toggleArchive = () => {
    const archived = !card.archivedAt;
    update.mutate(
      { cardId: card.id, archived },
      {
        onSuccess: () => {
          toast({ title: t(archived ? "mobile.kanban.archivedToast" : "mobile.kanban.restoredToast"), icon: "check" });
          if (archived) router.back();
        },
        onError: failed,
      },
    );
  };
  const askDelete = () =>
    Alert.alert(
      t("mobile.kanban.card.deleteCardTitle", { title: card.title }),
      t("mobile.kanban.card.deleteCardText"),
      [
        { text: t("mobile.common.cancel"), style: "cancel" },
        {
          text: t("mobile.kanban.delete"),
          style: "destructive",
          onPress: () => {
            router.back();
            remove.mutate(card.id, {
              onSuccess: () => toast({ title: t("mobile.kanban.card.cardDeleted"), icon: "trash" }),
              onError: failed,
            });
          },
        },
      ],
    );
  return (
    <IconButton
      icon="more"
      label={t("mobile.kanban.card.cardOptions")}
      onPress={() =>
        showActionSheet(card.title, [
          {
            label: card.archivedAt ? t("mobile.kanban.card.restore") : t("mobile.kanban.card.archive"),
            onPress: toggleArchive,
          },
          { label: t("mobile.kanban.card.deleteCard"), destructive: true, onPress: askDelete },
        ])
      }
    />
  );
}

/** The card's facts, each changed in place: title, list, place, done, due day, labels, members. */
function Facts({ board, card }: { board: KanbanBoard; card: KanbanCard }) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const toast = useToast();
  const sheet = useSheet();
  const may = useMayChange();
  const patch = useCardPatch(board.id, card.id);
  const [picking, setPicking] = useState(false);
  const place = placeOf(board, card.id);
  const steps = cardSteps(place);
  const listName = board.lists.find((l) => l.id === card.listId)?.name ?? "";
  const labels = labelsOn(card.labels, board.labels);
  const names = card.members.map((m) => dir.nameOf(faceOf(m))).filter(Boolean);
  const due = dueText(card.due, i18n.language);
  const dueIs = dueState(card.due, card.done);
  const moveTo = (listId: string) => {
    setPicking(false);
    if (listId === card.listId) return;
    const name = board.lists.find((l) => l.id === listId)?.name ?? "";
    patch({ listId }, () => toast({ title: t("mobile.kanban.moved", { name }), icon: "check" }));
  };
  const placeMenu = () => {
    const to = (position: number | null) => () => {
      if (position !== null) patch({ listId: card.listId, position });
    };
    showActionSheet(t("mobile.kanban.card.place"), [
      ...(steps.top !== null ? [{ label: t("mobile.kanban.moveTop"), onPress: to(steps.top) }] : []),
      ...(steps.up !== null ? [{ label: t("mobile.kanban.moveUp"), onPress: to(steps.up) }] : []),
      ...(steps.down !== null ? [{ label: t("mobile.kanban.moveDown"), onPress: to(steps.down) }] : []),
      ...(steps.bottom !== null ? [{ label: t("mobile.kanban.moveBottom"), onPress: to(steps.bottom) }] : []),
    ]);
  };
  const editTitle = () =>
    sheet.open(
      <PromptForm
        title={t("mobile.kanban.card.title")}
        placeholder={t("mobile.kanban.cardTitle")}
        submitLabel={t("mobile.kanban.save")}
        initial={card.title}
        limit={{ max: 500 }}
        onSubmit={(text) => {
          sheet.close();
          if (!text || text === card.title) return;
          patch({ title: text }, () => {
            successHaptic();
            toast({ title: t("mobile.kanban.renamed"), icon: "check" });
          });
        }}
      />,
    );
  const editDue = () =>
    sheet.open(
      <DateSheet
        title={t("mobile.kanban.card.due")}
        day={card.due}
        onSave={(day) => {
          if (day === card.due) return;
          patch({ due: day }, () =>
            toast({
              title: day
                ? t("mobile.kanban.card.dueSet", { date: dueText(day, i18n.language) ?? day })
                : t("mobile.kanban.card.dueCleared"),
              icon: "check",
            }),
          );
        }}
      />,
    );
  const moves = [steps.top, steps.up, steps.down, steps.bottom].some((s) => s !== null);
  return (
    <GroupedList>
      {may ? (
        <GroupedRow label={t("mobile.kanban.card.title")} sub={card.title} subLines={3} chevron onPress={editTitle} />
      ) : null}
      <GroupedRow
        label={t("mobile.kanban.card.list")}
        value={listName}
        {...(card.archivedAt
          ? { valueNote: t("mobile.kanban.card.archivedBadge") }
          : (() => {
              const currentList = board.lists.find((l) => l.id === card.listId);
              return currentList && isCardStale(card, currentList)
                ? { valueNote: t("mobile.kanban.card.staleBadge") }
                : {};
            })())}
        {...(may && board.lists.length > 1 ? { menu: true, onPress: () => setPicking(!picking) } : {})}
      />
      {picking
        ? board.lists.map((l) => (
            <GroupedRow key={l.id} label={l.name} checked={l.id === card.listId} onPress={() => moveTo(l.id)} />
          ))
        : null}
      {place ? (
        <GroupedRow
          label={t("mobile.kanban.card.place")}
          value={`${place.index + 1}/${place.count}`}
          {...(may && moves ? { menu: true, onPress: placeMenu } : {})}
        />
      ) : null}
      <GroupedRow
        label={t("mobile.kanban.card.done")}
        toggle={card.done}
        disabled={!may}
        {...(may ? { onPress: () => patch({ done: !card.done }) } : {})}
      />
      <GroupedRow
        label={t("mobile.kanban.card.due")}
        value={due ?? t("mobile.kanban.card.noDue")}
        {...(dueIs === "late" ? { valueNote: t("mobile.kanban.late") } : {})}
        {...(may ? { chevron: true, onPress: editDue } : {})}
      />
      <GroupedRow
        label={t("mobile.kanban.card.labels")}
        {...(labels.length === 0 ? { value: t("mobile.kanban.card.none") } : {})}
        below={
          labels.length > 0 ? (
            <View style={styles.labelChips}>
              {labels.map((l) => (
                <View key={l.id} style={[styles.labelChip, { backgroundColor: labelHex(l.color) }]}>
                  <Text variant="caption" style={[styles.labelText, { color: labelInk(l.color) }]} numberOfLines={1}>
                    {l.name || " "}
                  </Text>
                </View>
              ))}
            </View>
          ) : undefined
        }
        {...(may
          ? { chevron: true, onPress: () => sheet.open(<LabelsSheet boardId={board.id} cardId={card.id} />) }
          : {})}
      />
      <GroupedRow
        label={t("mobile.kanban.card.members")}
        {...(names.length > 0 ? { sub: names.join(", "), subLines: 3 } : { value: t("mobile.kanban.card.nobody") })}
        {...(may
          ? { chevron: true, onPress: () => sheet.open(<MembersSheet boardId={board.id} cardId={card.id} />) }
          : {})}
      />
    </GroupedList>
  );
}

/** Typed custom fields defined on the board, read and edited in place. */
function CustomFields({ board, card }: { board: KanbanBoard; card: KanbanCard }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const sheet = useSheet();
  const dir = useDirectory();
  const members = useMembers(orgId).data ?? [];
  const may = useMayChange();
  const patch = useCardPatch(board.id, card.id);
  const fields = board.fields ?? [];
  if (fields.length === 0) return null;

  const setVal = (fieldId: string, next: string | number | boolean | string[] | null) => {
    patch({ values: { [fieldId]: next } });
  };

  const displayOf = (f: KanbanFieldDef): string => {
    const raw = card.values?.[f.id];
    if (raw === undefined || raw === null || raw === "") return "—";
    if (f.type === "person" && typeof raw === "string") {
      return dir.nameOf({ type: "user", id: raw }) || raw;
    }
    return formatFieldValue(f, raw, i18n.language) || "—";
  };

  const editField = async (f: KanbanFieldDef) => {
    const raw = card.values?.[f.id];
    if (f.type === "select") {
      const picked = await pickOne({
        title: f.name,
        options: [{ key: "__clear__", label: "—" }, ...(f.options ?? []).map((o) => ({ key: o.id, label: o.label }))],
        value: typeof raw === "string" ? raw : "",
      });
      if (picked !== null) setVal(f.id, picked === "__clear__" ? null : picked);
      return;
    }
    if (f.type === "person") {
      const picked = await pickOne({
        title: f.name,
        options: [{ key: "__clear__", label: "—" }, ...members.map((m) => ({ key: m.userId, label: m.name }))],
        value: typeof raw === "string" ? raw : "",
      });
      if (picked !== null) setVal(f.id, picked === "__clear__" ? null : picked);
      return;
    }
    if (f.type === "date") {
      sheet.open(
        <DateSheet title={f.name} day={typeof raw === "string" ? raw : null} onSave={(day) => setVal(f.id, day)} />,
      );
      return;
    }
    sheet.open(
      <PromptForm
        title={f.name}
        placeholder={f.name}
        submitLabel={t("mobile.kanban.save")}
        initial={raw !== undefined && raw !== null ? String(raw) : ""}
        limit={{ max: 500 }}
        onSubmit={(text) => {
          sheet.close();
          const trimmed = text.trim();
          if (!trimmed) {
            setVal(f.id, null);
            return;
          }
          if (f.type === "currency" || f.type === "number") {
            const parsed = Number(trimmed.replace(",", "."));
            if (Number.isFinite(parsed)) setVal(f.id, parsed);
            return;
          }
          setVal(f.id, trimmed);
        }}
      />,
    );
  };

  return (
    <View style={styles.say}>
      <GroupedHeader>{t("mobile.kanban.card.customFields")}</GroupedHeader>
      <GroupedList>
        {fields.map((f) =>
          f.type === "checkbox" ? (
            <GroupedRow
              key={f.id}
              label={f.name}
              toggle={card.values?.[f.id] === true}
              disabled={!may}
              {...(may ? { onPress: () => setVal(f.id, card.values?.[f.id] !== true) } : {})}
            />
          ) : (
            <GroupedRow
              key={f.id}
              label={f.name}
              value={displayOf(f)}
              {...(may
                ? f.type === "select" || f.type === "person"
                  ? { menu: true, onPress: () => void editField(f) }
                  : { chevron: true, onPress: () => void editField(f) }
                : {})}
            />
          ),
        )}
      </GroupedList>
    </View>
  );
}

/** The board's labels, each put on or taken off the card with a press, kept at once. */
function LabelsSheet({ boardId, cardId }: { boardId: string; cardId: string }) {
  const { t } = useTranslation();
  const sheet = useSheet();
  const orgId = useOrgId();
  const board = useKanbanBoard(orgId, boardId).data;
  const card = cardOf(board, cardId);
  const patch = useCardPatch(boardId, cardId);
  if (!board || !card) return null;
  return (
    <>
      <SheetTitle title={t("mobile.kanban.card.labels")} subtitle={card.title} />
      {board.labels.length === 0 ? (
        <Text variant="body" tone="muted">
          {t("mobile.kanban.card.noBoardLabels")}
        </Text>
      ) : (
        <GroupedList>
          {board.labels.map((l) => (
            <GroupedRow
              key={l.id}
              label={l.name || t(`mobile.kanban.labelsEdit.colors.${l.color}`)}
              leading={<View style={[styles.swatch, { backgroundColor: labelHex(l.color) }]} />}
              checked={card.labels.includes(l.id)}
              onPress={() => patch({ labels: toggled(card.labels, l.id) })}
            />
          ))}
        </GroupedList>
      )}
      <Button variant="primary" wide label={t("mobile.common.done")} onPress={() => sheet.close()} />
    </>
  );
}

/** Who is on the card: the workspace's people, then its agents (those listed here, and any already on it). */
function MembersSheet({ boardId, cardId }: { boardId: string; cardId: string }) {
  const { t } = useTranslation();
  const sheet = useSheet();
  const orgId = useOrgId();
  const { org } = useOrg();
  const board = useKanbanBoard(orgId, boardId).data;
  const card = cardOf(board, cardId);
  const patch = useCardPatch(boardId, cardId);
  const people = useMembers(orgId).data ?? [];
  const agents = useAgents(orgId).data ?? [];
  if (!card) return null;
  const has = (who: KanbanAuthor) => card.members.some((m) => sameMember(m, who));
  const shownAgents = agents.filter((a) => listsAgent(org, a) || has({ type: "agent", id: a.id }));
  const row = (who: KanbanAuthor, name: string) => (
    <GroupedRow
      key={`${who.type}:${who.id}`}
      label={name}
      leading={<Face who={faceOf(who)} size={28} live={false} />}
      checked={has(who)}
      onPress={() => patch({ members: toggledMember(card.members, who) })}
    />
  );
  return (
    <>
      <SheetTitle title={t("mobile.kanban.card.members")} subtitle={card.title} />
      {people.length > 0 ? (
        <View>
          <GroupedHeader>{t("mobile.kanban.card.people")}</GroupedHeader>
          <GroupedList>{people.map((m) => row({ type: "person", id: m.userId }, m.name))}</GroupedList>
        </View>
      ) : null}
      {shownAgents.length > 0 ? (
        <View>
          <GroupedHeader>{t("mobile.kanban.card.agents")}</GroupedHeader>
          <GroupedList>{shownAgents.map((a) => row({ type: "agent", id: a.id }, a.name))}</GroupedList>
        </View>
      ) : null}
      <Button variant="primary" wide label={t("mobile.common.done")} onPress={() => sheet.close()} />
    </>
  );
}

/**
 * The description, as Trello's card has it: what it says, and a press to edit it in place. Saved when the field is
 * left (or on Salvar); empty, whoever may change the board sees "Adicione uma descrição…".
 */
function Description({ boardId, card }: { boardId: string; card: KanbanCard }) {
  const { t } = useTranslation();
  const c = useColors();
  const field = useFieldText("body");
  const may = useMayChange();
  const patch = useCardPatch(boardId, card.id);
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<TextInputInstance | null>(null);
  const text = card.description.trim();
  if (!text && !may) return null;
  const save = () => {
    if (draft === null) return;
    const next = draft.trim();
    setDraft(null);
    if (next !== card.description.trim()) patch({ description: next }, successHaptic);
  };
  return (
    <View style={styles.say}>
      <GroupedHeader>{t("mobile.kanban.card.description")}</GroupedHeader>
      {draft !== null ? (
        <>
          <TextInput
            ref={input}
            value={draft}
            onChangeText={setDraft}
            onBlur={save}
            placeholder={t("mobile.kanban.card.addDescription")}
            placeholderTextColor={c.faint}
            accessibilityLabel={t("mobile.kanban.card.description")}
            autoFocus
            multiline
            maxLength={20000}
            style={[styles.field, styles.described, field, { color: c.ink, backgroundColor: c.raised }]}
          />
          <Button variant="primary" wide label={t("mobile.kanban.save")} onPress={() => input.current?.blur()} />
        </>
      ) : (
        <Pressable
          onPress={may ? () => setDraft(card.description) : undefined}
          disabled={!may}
          accessibilityRole={may ? "button" : "text"}
          accessibilityLabel={text || t("mobile.kanban.card.addDescription")}
          style={({ pressed }) => [styles.descBox, { backgroundColor: c.raised }, pressed ? styles.pressed : null]}
        >
          <Text variant="body" tone={text ? "ink" : "muted"}>
            {text || t("mobile.kanban.card.addDescription")}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

/** The checklist: ticked in place, an item edited with its pencil or taken off with its ×, a new one at its foot. */
function Checklist({ boardId, card }: { boardId: string; card: KanbanCard }) {
  const { t } = useTranslation();
  const c = useColors();
  const sheet = useSheet();
  const field = useFieldText("body");
  const may = useMayChange();
  const patch = useCardPatch(boardId, card.id);
  const [text, setText] = useState("");
  const checks = checklistCount(card);
  if (!checks && !may) return null;
  const items = card.checklist.map((x) => ({ id: x.id, text: x.text, done: x.done }));
  const tick = (id: string) => patch({ checklist: items.map((x) => (x.id === id ? { ...x, done: !x.done } : x)) });
  const add = () => {
    const words = text.trim();
    if (!words) return;
    patch({ checklist: [...items, { text: words, done: false }] });
    setText("");
  };
  const edit = (id: string, initial: string) =>
    sheet.open(
      <PromptForm
        title={t("mobile.kanban.card.editCheck")}
        placeholder={t("mobile.kanban.card.addCheck")}
        submitLabel={t("mobile.kanban.save")}
        initial={initial}
        limit={{ max: 500 }}
        onSubmit={(next) => {
          sheet.close();
          if (!next || next === initial) return;
          patch({ checklist: items.map((x) => (x.id === id ? { ...x, text: next } : x)) });
        }}
      />,
    );
  return (
    <View style={styles.say}>
      <GroupedHeader
        aside={
          checks ? (
            <Text variant="footnote" tone="faint" style={styles.count}>
              {`${checks.done}/${checks.total}`}
            </Text>
          ) : undefined
        }
      >
        {t("mobile.kanban.card.checklist")}
      </GroupedHeader>
      {card.checklist.length > 0 ? (
        <GroupedList>
          {card.checklist.map((x) => (
            <GroupedRow
              key={x.id}
              label={x.text}
              labelLines={3}
              icon={x.done ? "checkc" : "circle"}
              faint={x.done}
              disabled={!may}
              {...(may
                ? {
                    onPress: () => tick(x.id),
                    buttons: [
                      {
                        icon: "pen" as const,
                        label: `${t("mobile.kanban.card.editCheck")}: ${x.text}`,
                        onPress: () => edit(x.id, x.text),
                      },
                    ],
                    remove: {
                      label: t("mobile.kanban.card.removeCheck", { text: x.text }),
                      onPress: () => patch({ checklist: items.filter((y) => y.id !== x.id) }),
                    },
                  }
                : {})}
            />
          ))}
        </GroupedList>
      ) : null}
      {may ? (
        <View style={styles.addRow}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={t("mobile.kanban.card.addCheck")}
            placeholderTextColor={c.faint}
            accessibilityLabel={t("mobile.kanban.card.addCheck")}
            maxLength={500}
            returnKeyType="done"
            submitBehavior="submit"
            onSubmitEditing={add}
            style={[styles.addField, field, { color: c.ink, backgroundColor: c.raised }]}
          />
          <IconButton icon="plus" label={t("mobile.kanban.card.addCheck")} onPress={add} disabled={!text.trim()} />
        </View>
      ) : null}
    </View>
  );
}

/** What was said about the card, newest first, under a field to say more; one's own deleted with its ×. */
function Comments({ boardId, card }: { boardId: string; card: KanbanCard }) {
  const { t } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const when = useWhen();
  const dir = useDirectory();
  const failed = useFailed();
  const field = useFieldText("body");
  const meId = useMeId();
  const may = useMayChange();
  const add = useKanbanComment(orgId, boardId);
  const remove = useRemoveKanbanComment(orgId, boardId);
  const [text, setText] = useState("");
  const say = () => {
    const words = text.trim();
    if (!words) return;
    add.mutate(
      { cardId: card.id, text: words },
      {
        onSuccess: () => {
          successHaptic();
          setText("");
        },
        onError: failed,
      },
    );
  };
  const list = newestFirst(card.comments);
  return (
    <View style={styles.say}>
      <GroupedHeader>{t("mobile.kanban.card.comments")}</GroupedHeader>
      {may ? (
        <>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={t("mobile.kanban.card.writeComment")}
            placeholderTextColor={c.faint}
            accessibilityLabel={t("mobile.kanban.card.writeComment")}
            multiline
            maxLength={5000}
            style={[styles.field, field, { color: c.ink, backgroundColor: c.raised }]}
          />
          <Button
            variant="secondary"
            wide
            label={t("mobile.kanban.card.comment")}
            onPress={say}
            disabled={!text.trim()}
            loading={add.isPending}
          />
        </>
      ) : null}
      {list.length === 0 ? (
        <Text variant="footnote" tone="muted" style={styles.pad}>
          {t("mobile.kanban.card.noComments")}
        </Text>
      ) : (
        <GroupedList>
          {list.map((x) => {
            const mine = x.by.type === "person" && x.by.id === meId;
            return (
              <GroupedRow
                key={x.id}
                label={dir.nameOf(faceOf(x.by)) || t("mobile.kanban.card.someone")}
                value={when.short(new Date(x.at).toISOString())}
                below={
                  <Text variant="subhead" tone="ink2" style={styles.commentText}>
                    {x.text}
                  </Text>
                }
                leading={<Face who={faceOf(x.by)} size={32} live={false} />}
                {...(mine
                  ? {
                      remove: {
                        label: t("mobile.kanban.card.deleteComment"),
                        onPress: () => remove.mutate({ cardId: card.id, commentId: x.id }, { onError: failed }),
                      },
                    }
                  : {})}
              />
            );
          })}
        </GroupedList>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  centerText: { textAlign: "center" },
  parts: { gap: 24, paddingHorizontal: 16 },
  pad: { paddingHorizontal: 16 },
  say: { gap: 8 },
  field: { minHeight: 64, maxHeight: 160, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  described: { minHeight: 120, maxHeight: 320, textAlignVertical: "top", paddingHorizontal: 16, paddingVertical: 12 },
  descBox: { borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 48 },
  pressed: { opacity: 0.7 },
  count: { paddingTop: 20, paddingBottom: 8, paddingRight: 0 },
  commentText: { marginTop: 2 },
  labelChips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 },
  labelChip: { borderRadius: 6, paddingHorizontal: 8, minHeight: 22, justifyContent: "center", maxWidth: 220 },
  labelText: { fontWeight: "600" },
  swatch: { width: 28, height: 12, borderRadius: 4 },
  addRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  addField: { flex: 1, minHeight: 44, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
});
