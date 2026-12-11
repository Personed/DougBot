import type { KanbanBoard, KanbanCard, KanbanLabel, KanbanList } from "@talos/client";
import {
  checklistCount,
  dueState,
  formatFieldValue,
  isCardStale,
  useCreateKanbanCard,
  useCreateKanbanList,
  useDeleteKanbanBoard,
  useDeleteKanbanList,
  useKanbanBoard,
  useUpdateKanbanBoard,
  useUpdateKanbanCard,
  useUpdateKanbanList,
} from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { type ComponentRef, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrg } from "@/providers/org";
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  type IconName,
  Text,
  useClearBarTop,
  useFieldText,
  useTheme,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { appColors } from "@/ui/palette";
import { ThemeColorsOverride } from "@/ui/theme";
import { usePortalWords } from "../portal/hooks";
import { boardPaint } from "../portal/model";
import { BoardDots } from "../portal/PlanBoard";
import { useFailed } from "../routines/hooks";
import { useOrgId } from "../shared/hooks";
import { pickOne, showActionSheet } from "../shared/PickerSheet";
import { PromptForm } from "../shared/PromptForm";
import { PushedHeader, successHaptic, tapHaptic } from "../shared/parts";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { LabelsManager } from "./LabelsManager";
import {
  COLUMN,
  cardSteps,
  cleanName,
  columnAt,
  columnTotalsText,
  columnWidth,
  dueText,
  labelHex,
  labelInk,
  labelsOn,
  listSteps,
  placeOf,
} from "./logic";
import { openKanbanCard } from "./nav";

type Paint = ReturnType<typeof boardPaint>;

/** Room over and under the lists on the board (the dots' row is under them). */
const LISTS_TOP = 12;
const LISTS_BOTTOM = 8;

/**
 * One board (docs/adr/doug-0050-boards.md), as Trello's app shows a board on a phone: its name in the bar with "…"
 * (rename, labels, delete); its lists side by side, one across the screen with the next one's edge in sight, a swipe
 * stopping on each, dots under them to go to another; each list's name (a tap renames it, its "…" moves or deletes it),
 * its cards scrolling inside it and "Adicionar cartão" at its foot, which stays open for the next one. The last column
 * adds a list. A card's tap opens it; held, its quick actions (move to another list, up or down, done). Whoever may
 * only read sees no way to change it.
 */
export function BoardScreen({ id }: { id: string }) {
  return (
    <SheetHostProvider>
      <BoardPage id={id} />
    </SheetHostProvider>
  );
}

function BoardPage({ id }: { id: string }) {
  const { t } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const orgId = useOrgId();
  const { org } = useOrg();
  const barTop = useClearBarTop();
  const board = useKanbanBoard(orgId, id);
  const may = can(org, "post");
  const paint = boardPaint(scheme === "dark");
  const data = board.data;
  return (
    <View style={[styles.screen, { backgroundColor: c.grouped, paddingTop: barTop }]}>
      <PushedHeader title={data?.name ?? ""} grouped {...(data && may ? { right: <BoardMenu board={data} /> } : {})} />
      {board.isLoading ? (
        <View style={styles.center}>
          <ActivityIndicator color={c.muted} />
        </View>
      ) : !data ? (
        <View style={styles.center}>
          <Text tone="muted" style={styles.centerText}>
            {t("mobile.kanban.notFound")}
          </Text>
          <Button variant="secondary" size="sm" label={t("mobile.common.retry")} onPress={() => void board.refetch()} />
        </View>
      ) : (
        <KeyboardAvoidingView
          style={[styles.screen, { backgroundColor: paint.board }]}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          keyboardVerticalOffset={barTop}
        >
          <Lists board={data} paint={paint} may={may} />
        </KeyboardAvoidingView>
      )}
    </View>
  );
}

/** "…" in the bar: rename the board, its labels, delete it (asked first). */
function BoardMenu({ board }: { board: KanbanBoard }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const sheet = useSheet();
  const toast = useToast();
  const failed = useFailed();
  const update = useUpdateKanbanBoard(orgId, board.id);
  const remove = useDeleteKanbanBoard(orgId);
  const rename = () =>
    sheet.open(
      <PromptForm
        title={t("mobile.kanban.renameBoard")}
        placeholder={t("mobile.kanban.name")}
        submitLabel={t("mobile.kanban.save")}
        initial={board.name}
        limit={{ max: 120 }}
        onSubmit={(text) => {
          const name = cleanName(text);
          sheet.close();
          if (!name || name === board.name) return;
          update.mutate(
            { name },
            {
              onSuccess: () => {
                successHaptic();
                toast({ title: t("mobile.kanban.renamed"), icon: "check" });
              },
              onError: failed,
            },
          );
        }}
      />,
    );
  const askDelete = () =>
    Alert.alert(t("mobile.kanban.deleteBoardTitle", { name: board.name }), t("mobile.kanban.deleteBoardText"), [
      { text: t("mobile.common.cancel"), style: "cancel" },
      {
        text: t("mobile.kanban.delete"),
        style: "destructive",
        onPress: () =>
          remove.mutate(board.id, {
            onSuccess: () => {
              toast({ title: t("mobile.kanban.boardDeleted"), icon: "trash" });
              router.back();
            },
            onError: failed,
          }),
      },
    ]);
  return (
    <IconButton
      icon="more"
      label={t("mobile.kanban.boardOptions")}
      onPress={() =>
        showActionSheet(board.name, [
          { label: t("mobile.kanban.rename"), onPress: rename },
          {
            label: t("mobile.kanban.manageLabels"),
            onPress: () => sheet.open(<LabelsManager boardId={board.id} />),
          },
          { label: t("mobile.kanban.deleteBoard"), destructive: true, onPress: askDelete },
        ])
      }
    />
  );
}

type Column = { kind: "list"; list: KanbanList } | { kind: "add" };

/** The lists, paged sideways, and the dots under them. */
function Lists({ board, paint, may }: { board: KanbanBoard; paint: Paint; may: boolean }) {
  const { t } = useTranslation();
  const portalWords = usePortalWords();
  const insets = useSafeAreaInsets();
  const { width: screen } = useWindowDimensions();
  // The lists draw on the dark palette in both themes, as the portal's board: their words read on the dark lists.
  const listColors = useMemo(() => appColors("dark"), []);
  const width = columnWidth(screen);
  const step = width + COLUMN.gap;
  const pager = useRef<ComponentRef<typeof ScrollView>>(null);
  const [height, setHeight] = useState(0);
  const [at, setAt] = useState(0);
  // A list just added: the board follows it to the end once it lands.
  const follow = useRef(false);
  const onCardMenu = useCardMenu(board);
  const columns: Column[] = [
    ...board.lists.map((list) => ({ kind: "list" as const, list })),
    ...(may ? [{ kind: "add" as const }] : []),
  ];
  const go = (index: number) => pager.current?.scrollTo({ x: index * step, animated: true });
  if (columns.length === 0) {
    return <EmptyState size="page" icon="list" title={t("mobile.kanban.noLists")} />;
  }
  // Before the board is laid out a list takes what it needs; then never more than the room above the dots.
  const maxHeight = height > 0 ? Math.max(0, height - LISTS_TOP - LISTS_BOTTOM) : undefined;
  return (
    <View style={[styles.screen, { paddingBottom: insets.bottom }]}>
      <View style={styles.screen} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}>
        <ThemeColorsOverride colors={listColors}>
          <ScrollView
            ref={pager}
            horizontal
            showsHorizontalScrollIndicator={false}
            snapToInterval={step}
            decelerationRate="fast"
            disableIntervalMomentum
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={32}
            contentContainerStyle={styles.lists}
            onScroll={(e) => setAt(columnAt(e.nativeEvent.contentOffset.x, step, columns.length))}
            onContentSizeChange={() => {
              if (!follow.current) return;
              follow.current = false;
              pager.current?.scrollToEnd({ animated: true });
            }}
          >
            {columns.map((col, i) => (
              <View key={col.kind === "add" ? "+" : col.list.id} style={i > 0 ? styles.gap : null}>
                {col.kind === "add" ? (
                  <AddList
                    boardId={board.id}
                    width={width}
                    paint={paint}
                    noLists={board.lists.length === 0}
                    onAdded={() => {
                      follow.current = true;
                    }}
                  />
                ) : (
                  <ListColumn
                    board={board}
                    list={col.list}
                    width={width}
                    maxHeight={maxHeight}
                    paint={paint}
                    may={may}
                    onCardMenu={may ? onCardMenu : null}
                    onMoved={(index) => go(index)}
                  />
                )}
              </View>
            ))}
          </ScrollView>
        </ThemeColorsOverride>
      </View>
      <BoardDots
        w={portalWords}
        at={at}
        paint={paint}
        onPick={go}
        items={columns.map((col) =>
          col.kind === "add"
            ? { key: "+", name: t("mobile.kanban.addList"), plus: true }
            : { key: col.list.id, name: col.list.name },
        )}
      />
    </View>
  );
}

/**
 * One list: its head (the name, a tap renames it in place; the count; "…" moves it sideways or deletes it), its cards
 * scrolling inside it, and "Adicionar cartão" at its foot.
 */
function ListColumn({
  board,
  list,
  width,
  maxHeight,
  paint,
  may,
  onCardMenu,
  onMoved,
}: {
  board: KanbanBoard;
  list: KanbanList;
  width: number;
  maxHeight: number | undefined;
  paint: Paint;
  may: boolean;
  onCardMenu: ((card: KanbanCard) => void) | null;
  /** The list moved to this column: the board follows it. */
  onMoved: (index: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const failed = useFailed();
  const update = useUpdateKanbanList(orgId, board.id);
  const remove = useDeleteKanbanList(orgId, board.id);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const cardsView = useRef<ComponentRef<typeof ScrollView>>(null);
  const steps = listSteps(board, list.id);
  const totalText = columnTotalsText(board, list, i18n.language);
  const staleCount =
    board.aggregations?.byList[list.id]?.staleCount ?? list.cards.filter((c) => isCardStale(c, list)).length;
  const wipExceeded = list.wipLimit != null && list.cards.length > list.wipLimit;
  const moveTo = (position: number) => {
    update.mutate({ listId: list.id, position }, { onError: failed });
    onMoved(position);
  };
  const askDelete = () =>
    Alert.alert(t("mobile.kanban.deleteListTitle", { name: list.name }), t("mobile.kanban.deleteListText"), [
      { text: t("mobile.common.cancel"), style: "cancel" },
      {
        text: t("mobile.kanban.delete"),
        style: "destructive",
        onPress: () =>
          remove.mutate(list.id, {
            onSuccess: () => toast({ title: t("mobile.kanban.listDeleted"), icon: "trash" }),
            onError: failed,
          }),
      },
    ]);
  const menu = () =>
    showActionSheet(list.name, [
      { label: t("mobile.kanban.renameList"), onPress: () => setRenaming(true) },
      ...(steps.left !== null ? [{ label: t("mobile.kanban.moveLeft"), onPress: () => moveTo(steps.left ?? 0) }] : []),
      ...(steps.right !== null
        ? [{ label: t("mobile.kanban.moveRight"), onPress: () => moveTo(steps.right ?? 0) }]
        : []),
      { label: t("mobile.kanban.deleteList"), destructive: true, onPress: askDelete },
    ]);
  return (
    <View style={[styles.list, { width, maxHeight, backgroundColor: paint.list }]}>
      <View style={styles.listHead}>
        {renaming ? (
          <RenameField
            name={list.name}
            label={t("mobile.kanban.renameList")}
            onDone={(name) => {
              setRenaming(false);
              if (name && name !== list.name) update.mutate({ listId: list.id, name }, { onError: failed });
            }}
          />
        ) : (
          <Pressable
            onPress={may ? () => setRenaming(true) : undefined}
            disabled={!may}
            accessibilityRole={may ? "button" : "header"}
            accessibilityLabel={list.name}
            {...(may ? { accessibilityHint: t("mobile.kanban.renameList") } : {})}
            style={styles.listNameHit}
          >
            <Text variant="subhead" style={styles.listName}>
              {list.name}
            </Text>
          </Pressable>
        )}
        <Text
          variant="footnote"
          tone="muted"
          style={[styles.tabular, styles.listCount, wipExceeded ? styles.wipWarn : null]}
        >
          {list.wipLimit != null ? `${list.cards.length}/${list.wipLimit}` : String(list.cards.length)}
        </Text>
        {may ? (
          <IconButton icon="more" small label={t("mobile.kanban.listOptions", { name: list.name })} onPress={menu} />
        ) : null}
      </View>
      {totalText || staleCount > 0 ? (
        <View style={styles.listSummary}>
          {totalText ? (
            <Text variant="caption" tone="muted" style={styles.tabular} numberOfLines={1}>
              {totalText}
            </Text>
          ) : null}
          {staleCount > 0 ? (
            <Text variant="caption" style={styles.staleWarn} numberOfLines={1}>
              {t("mobile.kanban.staleCount", { count: staleCount })}
            </Text>
          ) : null}
        </View>
      ) : null}
      <ScrollView
        ref={cardsView}
        style={styles.cardsScroll}
        contentContainerStyle={styles.cards}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          // While the field is open, the card just added comes into sight with the field still under it.
          if (adding) cardsView.current?.scrollToEnd({ animated: true });
        }}
      >
        {list.cards.map((card) => (
          <CardFace
            key={card.id}
            card={card}
            list={list}
            fields={board.fields ?? []}
            labels={board.labels}
            paint={paint}
            onMenu={onCardMenu}
          />
        ))}
      </ScrollView>
      {may ? (
        adding ? (
          <AddCard boardId={board.id} listId={list.id} paint={paint} onClose={() => setAdding(false)} />
        ) : (
          <Pressable
            onPress={() => setAdding(true)}
            accessibilityRole="button"
            style={({ pressed }) => [styles.addRow, pressed ? styles.pressed : null]}
          >
            <AddLabel label={t("mobile.kanban.addCard")} />
          </Pressable>
        )
      ) : (
        <View style={styles.listFoot} />
      )}
    </View>
  );
}

/** A name in place, as Trello's: saved on return or when the field loses focus; empty changes nothing. */
function RenameField({ name, label, onDone }: { name: string; label: string; onDone: (name: string) => void }) {
  const { colors: c } = useTheme();
  const field = useFieldText("subhead");
  const [text, setText] = useState(name);
  const done = useRef(false);
  const save = () => {
    if (done.current) return;
    done.current = true;
    onDone(cleanName(text));
  };
  return (
    <TextInput
      value={text}
      onChangeText={setText}
      accessibilityLabel={label}
      autoFocus
      selectTextOnFocus
      maxLength={120}
      returnKeyType="done"
      onSubmitEditing={save}
      onBlur={save}
      style={[styles.renameField, field, { color: c.ink, backgroundColor: c.raised2, borderColor: c.green }]}
    />
  );
}

/** "+ Adicionar …": the plus and the words, quiet, as Trello's list foot. */
function AddLabel({ label }: { label: string }) {
  const { colors: c } = useTheme();
  return (
    <View style={styles.addLabel}>
      <Icon name="plus" size={16} color={c.muted} />
      <Text variant="subhead" tone="muted">
        {label}
      </Text>
    </View>
  );
}

/**
 * A card on the board: its labels as colored bars with their names, its title (muted with a check once done), then a
 * quiet line of what it holds: the due day (red when late, amber today or tomorrow), a description, the checklist's
 * "2/5", the comments.
 */
function CardFace({
  card,
  list,
  fields,
  labels,
  paint,
  onMenu,
}: {
  card: KanbanCard;
  list: KanbanList;
  fields: KanbanBoard["fields"];
  labels: readonly KanbanLabel[];
  paint: Paint;
  onMenu: ((card: KanbanCard) => void) | null;
}) {
  const { t, i18n } = useTranslation();
  const { colors: c } = useTheme();
  const tags = labelsOn(card.labels, labels);
  const stale = isCardStale(card, list);
  const shownValues = (fields ?? [])
    .filter((f) => f.showOnCard)
    .map((f) => ({ id: f.id, text: formatFieldValue(f, card.values?.[f.id], i18n.language) }))
    .filter((x) => x.text.length > 0)
    .slice(0, 2);
  const due = dueText(card.due, i18n.language);
  const dueIs = dueState(card.due, card.done);
  const checks = checklistCount(card);
  const comments = card.comments.length;
  const facts: { key: string; icon: IconName; text?: string; label: string }[] = [
    ...(card.description.trim()
      ? [{ key: "text", icon: "text" as const, label: t("mobile.kanban.card.description") }]
      : []),
    ...(checks
      ? [
          {
            key: "checks",
            icon: "checkc" as const,
            text: `${checks.done}/${checks.total}`,
            label: t("mobile.kanban.checks", { done: checks.done, total: checks.total }),
          },
        ]
      : []),
    ...(comments > 0
      ? [
          {
            key: "comments",
            icon: "message" as const,
            text: String(comments),
            label: t("mobile.kanban.commentCount", { count: comments }),
          },
        ]
      : []),
  ];
  const spoken = [
    card.title,
    card.done ? t("mobile.kanban.done") : null,
    ...tags.map((l) => l.name),
    due ? t("mobile.kanban.due", { date: due }) : null,
    dueIs === "late" ? t("mobile.kanban.late") : null,
    ...facts.map((f) => f.label),
  ]
    .filter(Boolean)
    .join(", ");
  const dueFill = dueIs === "late" ? "#DC2626" : dueIs === "soon" ? "#D9A406" : null;
  const dueInk = dueIs === "late" ? "#FFFFFF" : dueIs === "soon" ? "#111111" : c.muted;
  return (
    <Pressable
      onPress={() => openKanbanCard(card.boardId, card.id)}
      {...(onMenu
        ? {
            onLongPress: () => {
              tapHaptic();
              onMenu(card);
            },
            accessibilityHint: t("mobile.kanban.cardHint"),
            accessibilityActions: [{ name: "longpress", label: t("mobile.kanban.card.cardOptions") }],
            onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => {
              if (e.nativeEvent.actionName === "longpress") onMenu(card);
            },
          }
        : {})}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: paint.card, borderColor: paint.edge },
        pressed ? styles.pressed : null,
      ]}
    >
      {tags.length > 0 ? (
        <View style={styles.labels}>
          {tags.map((l) => (
            <View key={l.id} style={[styles.label, { backgroundColor: labelHex(l.color) }]}>
              {l.name ? (
                <Text variant="caption" style={[styles.labelWord, { color: labelInk(l.color) }]} numberOfLines={1}>
                  {l.name}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      <View style={styles.titleRow}>
        {card.done ? <Icon name="checkc" size={16} color={c.greenText} /> : null}
        <Text variant="subhead" tone={card.done ? "muted" : "ink"} style={[styles.title, styles.grow]}>
          {card.title}
        </Text>
      </View>
      {due || stale || shownValues.length > 0 || facts.length > 0 ? (
        <View style={styles.facts}>
          {stale ? (
            <View style={styles.stalePill}>
              <Text variant="caption" style={styles.staleWord}>
                {t("mobile.kanban.card.staleBadge")}
              </Text>
            </View>
          ) : null}
          {shownValues.map((v) => (
            <View key={v.id} style={[styles.valuePill, { backgroundColor: paint.list }]}>
              <Text variant="caption" tone="ink2" style={styles.tabular} numberOfLines={1}>
                {v.text}
              </Text>
            </View>
          ))}
          {due ? (
            <View style={[styles.due, dueFill ? { backgroundColor: dueFill } : null]}>
              <Icon name="clock" size={12} color={dueInk} />
              <Text variant="caption" style={[styles.tabular, styles.dueWord, { color: dueInk }]}>
                {due}
              </Text>
            </View>
          ) : null}
          {facts.map((f) => (
            <View key={f.key} style={styles.fact}>
              <Icon name={f.icon} size={13} color={c.muted} />
              {f.text ? (
                <Text variant="caption" tone="muted" style={styles.tabular}>
                  {f.text}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
    </Pressable>
  );
}

/**
 * A card's quick actions, held on the board (and a screen reader's action): open it, move it to another list (at its
 * end), up or down in its list, mark it done or reopen it. Each runs once the menu is gone.
 */
function useCardMenu(board: KanbanBoard) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const failed = useFailed();
  const update = useUpdateKanbanCard(orgId, board.id);
  return (card: KanbanCard) => {
    const place = placeOf(board, card.id);
    const steps = cardSteps(place);
    const toList = async () => {
      const key = await pickOne({
        title: t("mobile.kanban.movePick", { title: card.title }),
        options: board.lists.map((l) => ({ key: l.id, label: l.name })),
        value: card.listId,
      });
      if (key === null || key === card.listId) return;
      const name = board.lists.find((l) => l.id === key)?.name ?? "";
      update.mutate(
        { cardId: card.id, listId: key },
        { onSuccess: () => toast({ title: t("mobile.kanban.moved", { name }), icon: "check" }), onError: failed },
      );
    };
    const to = (position: number | null) => () => {
      if (position === null) return;
      update.mutate({ cardId: card.id, listId: card.listId, position }, { onError: failed });
    };
    showActionSheet(card.title, [
      { label: t("mobile.kanban.open"), onPress: () => openKanbanCard(board.id, card.id) },
      ...(board.lists.length > 1 ? [{ label: t("mobile.kanban.moveToList"), onPress: () => void toList() }] : []),
      ...(steps.up !== null ? [{ label: t("mobile.kanban.moveUp"), onPress: to(steps.up) }] : []),
      ...(steps.down !== null ? [{ label: t("mobile.kanban.moveDown"), onPress: to(steps.down) }] : []),
      {
        label: card.done ? t("mobile.kanban.reopen") : t("mobile.kanban.markDone"),
        onPress: () => update.mutate({ cardId: card.id, done: !card.done }, { onError: failed }),
      },
    ]);
  };
}

/** A new card's title at a list's foot: added at the list's end on Adicionar or return; it stays open for the next. */
function AddCard({
  boardId,
  listId,
  paint,
  onClose,
}: {
  boardId: string;
  listId: string;
  paint: Paint;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const orgId = useOrgId();
  const failed = useFailed();
  const field = useFieldText("subhead");
  const create = useCreateKanbanCard(orgId, boardId);
  const [title, setTitle] = useState("");
  const add = () => {
    const words = title.trim();
    if (!words) return;
    create.mutate({ title: words, listId }, { onError: failed });
    setTitle("");
  };
  return (
    <View style={styles.form}>
      <TextInput
        value={title}
        onChangeText={setTitle}
        placeholder={t("mobile.kanban.cardTitle")}
        placeholderTextColor={c.faint}
        accessibilityLabel={t("mobile.kanban.cardTitle")}
        autoFocus
        maxLength={500}
        returnKeyType="done"
        submitBehavior="submit"
        onSubmitEditing={add}
        style={[styles.field, field, { color: c.ink, backgroundColor: paint.card, borderColor: paint.edge }]}
      />
      <View style={styles.formActs}>
        <Button variant="primary" size="sm" label={t("mobile.kanban.add")} onPress={add} disabled={!title.trim()} />
        <IconButton icon="x" small label={t("mobile.common.cancel")} onPress={onClose} />
      </View>
    </View>
  );
}

/** The board's last column: a new list's name, put at the end. Open at once on a board with no lists. */
function AddList({
  boardId,
  width,
  paint,
  noLists,
  onAdded,
}: {
  boardId: string;
  width: number;
  paint: Paint;
  noLists: boolean;
  onAdded: () => void;
}) {
  const { t } = useTranslation();
  const { colors: c } = useTheme();
  const orgId = useOrgId();
  const failed = useFailed();
  const field = useFieldText("subhead");
  const create = useCreateKanbanList(orgId, boardId);
  const [open, setOpen] = useState(noLists);
  const [name, setName] = useState("");
  const add = () => {
    const words = cleanName(name);
    if (!words || create.isPending) return;
    create.mutate(
      { name: words },
      {
        onSuccess: () => {
          setName("");
          onAdded();
        },
        onError: failed,
      },
    );
  };
  return (
    <View style={[styles.list, styles.addList, { width, backgroundColor: paint.list }]}>
      {open ? (
        <View style={styles.form}>
          {noLists ? (
            <Text variant="footnote" tone="muted">
              {t("mobile.kanban.noListsText")}
            </Text>
          ) : null}
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={t("mobile.kanban.listName")}
            placeholderTextColor={c.faint}
            accessibilityLabel={t("mobile.kanban.listName")}
            autoFocus={!noLists}
            maxLength={120}
            returnKeyType="done"
            submitBehavior="submit"
            onSubmitEditing={add}
            style={[styles.field, field, { color: c.ink, backgroundColor: paint.card, borderColor: paint.edge }]}
          />
          <View style={styles.formActs}>
            <Button
              variant="primary"
              size="sm"
              label={t("mobile.kanban.add")}
              onPress={add}
              disabled={!name.trim()}
              loading={create.isPending}
            />
            {noLists ? null : (
              <IconButton
                icon="x"
                small
                label={t("mobile.common.cancel")}
                onPress={() => {
                  setOpen(false);
                  setName("");
                }}
              />
            )}
          </View>
        </View>
      ) : (
        <Pressable
          onPress={() => setOpen(true)}
          accessibilityRole="button"
          style={({ pressed }) => [styles.addRow, pressed ? styles.pressed : null]}
        >
          <AddLabel label={t("mobile.kanban.addList")} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 32 },
  centerText: { textAlign: "center" },
  lists: {
    paddingHorizontal: COLUMN.side,
    paddingTop: LISTS_TOP,
    paddingBottom: LISTS_BOTTOM,
    alignItems: "flex-start",
  },
  gap: { marginLeft: COLUMN.gap },
  list: { borderRadius: 20, overflow: "hidden" },
  listHead: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 4,
    paddingLeft: 12,
    paddingRight: 4,
    paddingTop: 6,
    paddingBottom: 6,
  },
  listNameHit: { flex: 1, minWidth: 0, paddingVertical: 6 },
  listName: { fontWeight: "700" },
  renameField: { flex: 1, minWidth: 0, minHeight: 32, borderRadius: 8, borderWidth: 2, paddingHorizontal: 8 },
  tabular: { fontVariant: ["tabular-nums"] },
  listCount: { paddingTop: 7, paddingHorizontal: 4 },
  wipWarn: { color: "#DC2626", fontWeight: "700" },
  listSummary: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 12,
    paddingBottom: 6,
  },
  staleWarn: { color: "#B45309", fontWeight: "600" },
  stalePill: {
    backgroundColor: "#FEF3C7",
    borderRadius: 4,
    paddingHorizontal: 5,
    minHeight: 20,
    justifyContent: "center",
  },
  staleWord: { color: "#92400E", fontWeight: "600" },
  valuePill: { borderRadius: 4, paddingHorizontal: 5, minHeight: 20, justifyContent: "center", maxWidth: 180 },
  cardsScroll: { flexGrow: 0, flexShrink: 1 },
  cards: { paddingHorizontal: 8, paddingBottom: 4, gap: 8 },
  listFoot: { height: 8 },
  card: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  labels: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginBottom: 8 },
  label: { minWidth: 40, minHeight: 8, maxWidth: 200, borderRadius: 4, paddingHorizontal: 6, justifyContent: "center" },
  labelWord: { fontWeight: "700", lineHeight: 16 },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  title: { fontWeight: "600" },
  grow: { flex: 1, minWidth: 0 },
  facts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4, marginTop: 8 },
  fact: { flexDirection: "row", alignItems: "center", gap: 4 },
  due: { flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 4, paddingHorizontal: 4, minHeight: 20 },
  dueWord: { fontWeight: "600" },
  pressed: { opacity: 0.7 },
  // The plus lines up with the cards' words: the list's side to the card (8), the card's to its words (12).
  addRow: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 + 12 },
  addLabel: { flexDirection: "row", alignItems: "center", gap: 8 },
  addList: { alignSelf: "flex-start" },
  form: { padding: 8, gap: 8 },
  field: { minHeight: 40, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12 },
  formActs: { flexDirection: "row", alignItems: "center", gap: 8 },
});
