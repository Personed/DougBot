import type { PlanCard, PortalJob, PortalLabel, PortalList, PortalListKind, PortalPlan } from "@talos/client";
import { keys, useMovePortalCard, usePortalJob, usePortalLists, useSavePortalCard } from "@talos/client";
import { portalClientName, portalDayOf, portalOrderAt, portalPlaceAt, portalWhen } from "@talos/client/lib/portal";
import { outsideWeek, type WeekMove, weekMoveFor } from "@talos/client/lib/portal-week";
import { useQueryClient } from "@tanstack/react-query";
import { LinearGradient } from "expo-linear-gradient";
import { type ComponentRef, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Platform,
  Pressable,
  Text as RNText,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { FlatList, type NativeGesture, RefreshControl, ScrollView } from "react-native-gesture-handler";
import Animated, { useAnimatedRef, useAnimatedStyle, useReducedMotion, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DB_FONTES } from "@/brand/tokens";
import {
  Button,
  EmptyState,
  haptics,
  Icon,
  IconButton,
  type IconName,
  SearchField,
  Text,
  useFieldText,
  useTheme,
  useToast,
} from "@/ui";
import { SPOKEN_ELSEWHERE, spokenActions } from "@/ui/a11y";
import { GlassFill } from "@/ui/GlassFill";
import { glassInk, glassLook } from "@/ui/glass-look";
import { LimeInput } from "@/ui/LimeInput";
import { Face } from "../shared/Face";
import { useDirectory, useOrgId } from "../shared/hooks";
import { pickOne, showActionSheet } from "../shared/PickerSheet";
import {
  DragBoard,
  DragCard,
  DragListEnd,
  DragListHead,
  DragOverlay,
  useBoardDrag,
  useBoardZoomStyle,
  useDragged,
  useDragListBox,
  useHeldCardOver,
  useListHoleStyles,
  useListSlide,
  useOverTrash,
} from "./BoardDrag";
import { usePortalFailed, usePortalRights, usePortalWords, useSendCard } from "./hooks";
import {
  BOARD,
  boardListWidth,
  type boardPaint,
  boardQuery,
  cardBadges,
  cardLabels,
  dueSoon,
  glassBoardPaint,
  inPortalApproval,
  LABEL_COLOR,
  LABEL_INK,
  listsFor,
  orderAfterDrop,
  orderNudged,
  type PlanGroup,
  planGroups,
  readinessOf,
  readyToSend,
  scheduleDays,
  searchGroups,
  shortDay,
  spanWords,
  stageDot,
  todayYmd,
  toggledLabels,
  typeTag,
  weekMoveOf,
} from "./model";
import { InPortalApprovalBadge, openCard } from "./parts";
import type { PortalWords } from "./words";

type Paint = ReturnType<typeof glassBoardPaint>;
/** The Quadro by stage still hands the old paint's keys: the dots only read `dot` and `dotOn`. */
type DotPaint = Pick<ReturnType<typeof boardPaint>, "dot" | "dotOn">;
type Column = { kind: "list"; group: PlanGroup } | { kind: "add" } | { kind: "new" };

/** The dots' row under the lists. */
const DOTS_H = 36;
/** Room under the lists, over the dots, as `LISTS_TOP` over them: a list's foot is never cut. */
const LISTS_BOTTOM = 12;
/** Past this many lists the dots would crowd the row: one line says which list it is instead. */
const DOTS_MAX = 14;
/** The pick that means "in no list" (a list's id is never empty). */
const NO_LIST = "";
/** The trash at the board's foot while a list is held: the finger this far above its own bottom is over it. */
const TRASH_H = 48;
const TRASH_REACH = 40;
/**
 * The lists' first line on the board (`styles.lists`' top padding): a list's cards box starts this far down plus its
 * head. With the switches' own 10 above, the redesign's 14 from the switches to the lists.
 */
const LISTS_TOP = 4;
/** A list's side to its cards (`styles.cards`), and a card's side to its words (`styles.card`), Trello's density. */
const LIST_X = 8;
const CARD_X = 12;

const columnKey = (col: Column) => (col.kind === "add" ? "+" : col.kind === "new" ? "new" : (col.group.id ?? "none"));

/**
 * A client's schedule, or its materials, as Trello's app shows a board on a phone (ADR 9001): a search and "+" (a new
 * list, first) over the board; the lists side by side, one across the screen with the next one's edge in sight, a
 * swipe stopping on each; dots under them say which one is in front and take you to another. The board is light, the
 * lists and cards dark on it, in both themes.
 *
 * As Trello's: a card's tap opens it; held, it lifts and is dragged anywhere, in its list or to another, the board
 * paging near its sides and a long list scrolling near its ends (`BoardDrag`); held and let go where it was, its quick
 * actions. A list's head held lifts the list to another place or onto the trash; a tap on its name renames it, its "…"
 * holds the rest. Only whoever may change the board sees the ways to change it; a screen reader moves cards and lists
 * with their actions instead of a drag.
 */
export function PlanBoard({
  client,
  plan: livePlan,
  section,
  numbers,
  refreshing,
  onRefresh,
  showTools = false,
  newListAt = 0,
}: {
  client: string;
  plan: PortalPlan;
  section: PortalListKind;
  numbers: Map<string, number>;
  refreshing: boolean;
  onRefresh: () => void;
  /** The search and "+" (a new list, first) over the board: asked for from the screen's "···". */
  showTools?: boolean;
  /** A new value opens a new list's name as the first column (the screen's "···" › Nova lista). */
  newListAt?: number;
}) {
  const w = usePortalWords();
  const { colors: c, scheme } = useTheme();
  // The redesign's board (rule 14): no board color, the stage shows through; glass lists, solid cards on them.
  const paint = useMemo(() => glassBoardPaint(scheme === "dark"), [scheme]);
  const orgId = useOrgId();
  const qc = useQueryClient();
  const toast = useToast();
  const failed = usePortalFailed();
  const lists = usePortalLists(orgId, client);
  const moveCard = useMovePortalCard(orgId, client);
  const sayWeekMove = useSayWeekMove();
  const reduced = useReducedMotion();
  const insets = useSafeAreaInsets();
  // The lists' own box, not the window's: a list fits what the board was given (a split screen, a sheet), and a list
  // is never taller than the room above the dots.
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [boardH, setBoardH] = useState(0);
  const listWidth = boardListWidth(box.width);
  const step = listWidth + BOARD.gap;
  const { changes } = usePortalRights();
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [boardScroll, setBoardScroll] = useState<NativeGesture | null>(null);
  const pager = useRef<ComponentRef<typeof FlatList<Column>>>(null);
  const query = useMemo(() => boardQuery(search), [search]);
  const searching = query !== null;
  const lists0 = creating ? 1 : 0;

  // While anything is held the board draws the schedule as it was at the lift: a read landing mid-drag would move
  // the cards under the finger. The drop's own change is drawn as soon as it is made.
  const frozen = useRef<PortalPlan | null>(null);
  const heldNow = useRef(false);
  const plan = heldNow.current && frozen.current ? frozen.current : livePlan;
  const all = useMemo(() => planGroups(plan, section), [plan, section]);
  const ids = useMemo(() => all.flatMap((g) => (g.id ? [g.id] : [])), [all]);
  const groups = useMemo(() => searchGroups(all, query, numbers, plan.labels), [all, query, numbers, plan.labels]);
  const columns = useMemo<Column[]>(
    () => [
      ...(creating ? [{ kind: "new" as const }] : []),
      ...groups.map((group) => ({ kind: "list" as const, group })),
      ...(changes && !query ? [{ kind: "add" as const }] : []),
    ],
    [creating, groups, changes, query],
  );
  const droppable = useMemo(() => columns.map((col) => col.kind === "list"), [columns]);
  const go = (index: number, animated = true) =>
    pager.current?.scrollToOffset({ offset: Math.max(0, index) * step, animated });
  const move = useMoveCard(client, plan);
  // Dragging changes the board's order: only whoever may change it, and never on a search's cut of it or while a
  // new list's name is being typed (the columns would not be the board's).
  const drags = changes && !searching && !creating;

  const drag = useBoardDrag({
    pager,
    droppable,
    orderable: true,
    step,
    width: box.width,
    height: boardH,
    boxHeight: box.height,
    lists0,
    listCount: ids.length,
    trashZone: insets.bottom + 8 + TRASH_H + TRASH_REACH,
    reduced,
    version: livePlan,
    onCardDrop: ({ id, fromL, toL, toI }) => {
      const col = columns[toL];
      if (col?.kind !== "list") return false;
      const others = col.group.cards.filter((x) => x.id !== id);
      // Carried to another week, it goes out on that week's same weekday: the day the lifted card said (`HeldCard`).
      const card = toL !== fromL ? all.flatMap((g) => g.cards).find((x) => x.id === id) : undefined;
      // Only the list's own week decides (`weekMoveFor`): a card with the client keeps its date and the toast says so.
      const outcome = card ? weekMoveFor(card, col.group.week) : null;
      const date = outcome?.kind === "moved" ? outcome.date : null;
      moveCard.mutate(
        { cardId: id, list: col.group.id, ...portalPlaceAt(others, toI), ...(date ? { date } : {}) },
        {
          onError: failed,
          onSuccess: () => {
            if (card && outcome) sayWeekMove(outcome, () => moveCard.mutate(backOf(card, date), { onError: failed }));
          },
        },
      );
      return true;
    },
    onCardHold: (id) => {
      const card = all.flatMap((g) => g.cards).find((x) => x.id === id);
      if (card) move(card);
    },
    onListDrop: ({ id, slot, trash }) => {
      const group = all.find((g) => g.id === id);
      if (!group) return false;
      if (trash) {
        remove(group);
        return false;
      }
      const next = orderAfterDrop(ids, id, slot);
      if (next.join() === ids.join()) return false;
      reorder(next);
      return true;
    },
  });
  const held = drag.held;
  if (held && !held.settling) {
    if (!heldNow.current) frozen.current = livePlan;
    heldNow.current = true;
  } else {
    heldNow.current = false;
    frozen.current = null;
  }

  // A list just made comes into view as soon as the board has it (the portal puts a new one wherever it puts it).
  const focusAt = focus ? columns.findIndex((col) => col.kind === "list" && col.group.id === focus) : -1;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the new list's place is first known.
  useEffect(() => {
    if (focusAt < 0) return;
    const t = setTimeout(() => {
      go(focusAt);
      setFocus(null);
    }, 60);
    return () => clearTimeout(t);
  }, [focusAt]);

  /** A list the portal made: shown where the board has it, or said plainly when the portal's board doesn't list it. */
  const added = (list: PortalList) => {
    const now = qc.getQueryData<PortalPlan>(keys.portalPlan(orgId, client));
    if (now && !now.lists.some((l) => l.id === list.id)) {
      toast({ title: w.listMissing(list.name), icon: "x" });
      return;
    }
    toast({ title: w.listAdded(list.name), icon: "check" });
    setFocus(list.id);
  };

  const startNew = () => {
    haptics.selection();
    setSearch("");
    setCreating(true);
    go(0);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new ask from the screen opens it.
  useEffect(() => {
    if (newListAt > 0 && changes) startNew();
  }, [newListAt]);
  // Closing the search from the screen's "···" shows the whole board again.
  useEffect(() => {
    if (!showTools) setSearch("");
  }, [showTools]);

  function remove(group: PlanGroup) {
    if (!group.id) return;
    const id = group.id;
    const name = group.name ?? "";
    haptics.warning();
    Alert.alert(w.deleteListTitle, section === "materials" ? w.deleteMaterialsText(name) : w.deleteListText(name), [
      { text: w.cancel, style: "cancel" },
      {
        text: w.deleteList,
        style: "destructive",
        onPress: () =>
          lists.remove.mutate(id, {
            onSuccess: () => {
              haptics.success();
              toast({ title: w.listDeleted(name), icon: "check" });
            },
            onError: failed,
          }),
      },
    ]);
  }

  function reorder(next: string[] | null) {
    if (!next || next.join() === ids.join()) return;
    lists.order.mutate(next, { onError: failed });
  }

  const menu = (group: PlanGroup, rename: () => void) => {
    if (!group.id) return;
    const id = group.id;
    const name = group.name ?? "";
    const left = orderNudged(ids, id, -1);
    const right = orderNudged(ids, id, 1);
    const other: PortalListKind = section === "materials" ? "plan" : "materials";
    showActionSheet(w.listActions(name), [
      { label: w.rename, onPress: rename },
      {
        label: other === "materials" ? w.toMaterials : w.toPlan,
        onPress: () =>
          lists.kind.mutate(
            { listId: id, kind: other },
            {
              onSuccess: () =>
                toast({ title: other === "materials" ? w.movedToMaterials(name) : w.movedToPlan(name), icon: "check" }),
              onError: failed,
            },
          ),
      },
      ...(left ? [{ label: w.moveLeft, onPress: () => reorder(left) }] : []),
      ...(right ? [{ label: w.moveRight, onPress: () => reorder(right) }] : []),
      { label: w.deleteList, destructive: true, onPress: () => remove(group) },
    ]);
  };

  // The lists' box less the room over and under them: a list as tall as the box ran past its foot.
  const listHeight = Math.max(0, box.height - LISTS_TOP - LISTS_BOTTOM);
  const heldList = held?.kind === "list" ? all.find((g) => g.id === held.id) : undefined;
  const heldCard = held?.kind === "card" ? all.flatMap((g) => g.cards).find((x) => x.id === held.id) : undefined;

  const moveRef = useRef(move);
  moveRef.current = move;
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const addedRef = useRef(added);
  addedRef.current = added;

  const onMoveStable = useCallback((card: PlanCard) => moveRef.current(card), []);
  const onMenuStable = useCallback((group: PlanGroup, rename: () => void) => menuRef.current(group, rename), []);
  const onRefreshStable = useCallback(() => onRefreshRef.current(), []);
  const onAddedStable = useCallback((list: PortalList) => addedRef.current(list), []);
  const onCloseNew = useCallback(() => setCreating(false), []);
  const onAddedNew = useCallback((list: PortalList) => {
    setCreating(false);
    addedRef.current(list);
  }, []);

  const listMove = changes ? onMoveStable : null;
  const listMenu = changes ? onMenuStable : null;
  const material = section === "materials";

  const renderColumn = useCallback(
    ({ item, index }: { item: Column; index: number }) =>
      item.kind === "add" ? (
        <AddList
          w={w}
          client={client}
          section={section}
          width={listWidth}
          paint={paint}
          first={false}
          onAdded={onAddedStable}
        />
      ) : item.kind === "new" ? (
        <AddList
          w={w}
          client={client}
          section={section}
          width={listWidth}
          paint={paint}
          first
          onAdded={onAddedNew}
          onClose={onCloseNew}
        />
      ) : (
        <ListColumn
          w={w}
          client={client}
          group={item.group}
          width={listWidth}
          maxHeight={listHeight}
          step={step}
          paint={paint}
          numbers={numbers}
          material={material}
          labels={plan.labels}
          onMove={listMove}
          refreshing={refreshing}
          onRefresh={onRefreshStable}
          column={index}
          listIndex={item.group.id ? ids.indexOf(item.group.id) : -1}
          cardDrag={drags}
          listDrag={drags && Boolean(item.group.id)}
          boardScroll={boardScroll}
          onMenu={item.group.id ? listMenu : null}
        />
      ),
    [
      w,
      client,
      section,
      listWidth,
      paint,
      onAddedStable,
      onAddedNew,
      onCloseNew,
      listHeight,
      step,
      numbers,
      material,
      plan.labels,
      listMove,
      refreshing,
      onRefreshStable,
      ids,
      drags,
      boardScroll,
      listMenu,
    ],
  );

  const toolbar = showTools && (all.length > 0 || changes) && (
    <View style={styles.toolbar}>
      <View style={styles.searchBox}>
        <SearchField
          value={search}
          onChangeText={setSearch}
          placeholder={w.search}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          raised
        />
      </View>
      {changes ? (
        <Pressable
          onPress={startNew}
          accessibilityRole="button"
          accessibilityLabel={w.newList}
          accessibilityHint={w.newListHint}
          hitSlop={4}
          style={({ pressed }) => [
            styles.plus,
            { backgroundColor: paint.due, borderWidth: StyleSheet.hairlineWidth, borderColor: paint.edge },
            pressed ? styles.pressed : null,
          ]}
        >
          <Icon name="plus" size={20} color={c.ink} />
        </Pressable>
      ) : null}
    </View>
  );

  if (searching && groups.length === 0) {
    return (
      <View style={styles.board}>
        {toolbar}
        <EmptyState
          size="page"
          icon="search"
          title={w.noMatch}
          subtitle={w.noMatchText(search.trim())}
          action={<Button variant="secondary" label={w.clearSearch} onPress={() => setSearch("")} />}
        />
      </View>
    );
  }
  if (columns.length === 0) {
    return section === "materials" ? (
      <EmptyState size="page" icon="archive" title={w.noMaterials} subtitle={w.materialsIntro} />
    ) : (
      <EmptyState size="page" icon="calendar" title={w.noLists} subtitle={w.noListsText} />
    );
  }

  return (
    <View style={styles.board}>
      {toolbar}
      <DragBoard
        engine={drag}
        style={[styles.pager, { backgroundColor: paint.board, paddingBottom: insets.bottom }]}
        onLayout={(e) => setBoardH(e.nativeEvent.layout.height)}
      >
        <View
          style={[styles.pager, styles.clip]}
          accessibilityLabel={searching ? w.found(groups.reduce((n, g) => n + g.cards.length, 0)) : undefined}
        >
          <BoardZoomBox style={[styles.pager, styles.visible]}>
            <FlatList
              ref={pager}
              horizontal
              data={columns}
              keyExtractor={columnKey}
              onGestureUpdate_CAN_CAUSE_INFINITE_RERENDER={(g) =>
                setBoardScroll((now) => (now?.handlerTag === g.handlerTag ? now : g))
              }
              renderItem={renderColumn}
              ItemSeparatorComponent={Gap}
              contentContainerStyle={styles.lists}
              style={[styles.pager, styles.visible]}
              removeClippedSubviews={false}
              windowSize={21}
              onContentSizeChange={(contentW) => drag.boardSized(contentW)}
              onLayout={(e) => {
                const { width, height } = e.nativeEvent.layout;
                setBox((b) => (b.width === width && b.height === height ? b : { width, height }));
              }}
              showsHorizontalScrollIndicator={false}
              snapToInterval={step}
              decelerationRate="fast"
              disableIntervalMomentum
              keyboardShouldPersistTaps="handled"
              scrollEventThrottle={16}
              onScroll={(e) => {
                const x = e.nativeEvent.contentOffset.x;
                drag.boardScrolled(x);
              }}
            />
          </BoardZoomBox>
        </View>
        <DragOverlay
          rim={scheme === "dark" ? GHOST_RIM_DARK : GHOST_RIM_LIGHT}
          radius={held?.kind === "list" ? 20 : 14}
        >
          {heldList ? (
            <ListColumn
              w={w}
              client={client}
              group={heldList}
              width={listWidth}
              maxHeight={listHeight}
              step={step}
              paint={paint}
              numbers={numbers}
              material={material}
              labels={plan.labels}
              onMove={listMove}
              refreshing={refreshing}
              onRefresh={onRefreshStable}
              column={-1}
              listIndex={-1}
              cardDrag={false}
              listDrag={false}
              boardScroll={null}
              onMenu={listMenu}
            />
          ) : heldCard && held ? (
            <HeldCard
              w={w}
              card={heldCard}
              from={held.from}
              columns={columns}
              paint={paint}
              task={numbers.get(heldCard.id)}
              material={material}
              labels={plan.labels}
            />
          ) : null}
        </DragOverlay>
        {/* Over the held list: a list hangs down from the finger, and over the trash it used to hide it just as it
            turned red. */}
        {held?.kind === "list" ? <Trash w={w} reduced={reduced} bottom={insets.bottom + 8} /> : null}
      </DragBoard>
    </View>
  );
}

function BoardZoomBox({ style, children }: { style: StyleProp<ViewStyle>; children: React.ReactNode }) {
  const zoomStyle = useBoardZoomStyle();
  return <Animated.View style={[style, zoomStyle]}>{children}</Animated.View>;
}

/**
 * The lifted card's or list's crisp green rim (no blurred offscreen boxShadow per frame).
 */
const GHOST_RIM_DARK = "rgba(217, 119, 6, 0.65)";
const GHOST_RIM_LIGHT = "rgba(107, 81, 0, 0.5)";

function Gap() {
  return <View style={styles.gap} />;
}

/**
 * The lifted card, saying the day it would take in the week it is over ("5 dez → 12 dez", `weekMoveOf`): what the
 * drop then saves.
 */
function HeldCard({
  w,
  card,
  from,
  columns,
  paint,
  task,
  material,
  labels,
}: {
  w: PortalWords;
  card: PlanCard;
  /** The column it was lifted from. */
  from: number;
  columns: readonly Column[];
  paint: Paint;
  task: number | undefined;
  material: boolean;
  labels: readonly PortalLabel[];
}) {
  const over = useHeldCardOver();
  const col = over >= 0 && over !== from ? columns[over] : undefined;
  const dayTo = col?.kind === "list" ? weekMoveOf(card, col.group.week) : null;
  return (
    <BoardCard
      w={w}
      card={card}
      paint={paint}
      task={task}
      material={material}
      onMove={null}
      labels={labels}
      dayTo={dayTo}
    />
  );
}

/**
 * While a list is held: the trash at the board's foot, shown once the list comes down into the board's lower half
 * (a list carried along the row has nothing under it), red when the list is over it.
 */
function Trash({ w, reduced, bottom }: { w: PortalWords; reduced: boolean; bottom: number }) {
  const over = useOverTrash();
  const shown = useAnimatedStyle(() => {
    const on = over.value >= 1 ? 1 : 0;
    return {
      opacity: reduced ? on : withTiming(on, { duration: 140 }),
      transform: [{ translateY: reduced ? 0 : withTiming(on ? 0 : 12, { duration: 140 }) }],
    };
  });
  const look = useAnimatedStyle(() => ({
    backgroundColor: over.value === 2 ? "#DC2626" : "#141414",
    transform: [{ scale: over.value === 2 ? 1.08 : 1 }],
  }));
  return (
    // Hidden until the list comes down: no fade in or out of its own, which would flash a hidden trash as it goes.
    <Animated.View pointerEvents="none" style={[styles.trashRow, { bottom }, shown]} accessibilityLiveRegion="polite">
      <Animated.View style={[styles.trash, look]}>
        <Icon name="trash" size={18} color="#FFFFFF" />
        <Text variant="subhead" style={styles.trashWord}>
          {w.dropToDelete}
        </Text>
      </Animated.View>
    </Animated.View>
  );
}

/**
 * The dots under a board (the Cronograma's lists, the Quadro's columns): one per column, the one in front long, a
 * press going to it; a line of words past `DOTS_MAX`. `color`: a column's own dot color (the Quadro's stages).
 */
export function BoardDots({
  w,
  items,
  at,
  paint,
  onPick,
}: {
  w: PortalWords;
  items: { key: string; name: string; plus?: boolean; color?: string }[];
  at: number;
  paint: DotPaint;
  onPick: (index: number) => void;
}) {
  if (items.length < 2) return <View style={styles.dots} />;
  if (items.length > DOTS_MAX) {
    return (
      <View style={styles.dots}>
        <Text variant="footnote" style={{ color: paint.dot }}>
          {w.listOf(at + 1, items.length)}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.dots}>
      {items.map((item, i) => {
        const on = i === at;
        const tint = on ? (item.color ?? paint.dotOn) : (item.color ?? paint.dot);
        return (
          <Pressable
            key={item.key}
            onPress={() => onPick(i)}
            hitSlop={{ top: 12, bottom: 12, left: 3, right: 3 }}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={w.goToList(item.name)}
            style={styles.dotHit}
          >
            {item.plus ? (
              <Icon name="plus" size={10} color={tint} />
            ) : (
              <View
                style={[
                  styles.dot,
                  on ? styles.dotOn : null,
                  { backgroundColor: tint, opacity: item.color && !on ? 0.45 : 1 },
                ]}
              />
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

type ListMenu = (group: PlanGroup, rename: () => void) => void;

/**
 * One list: its head (a tap on the name renames it, the "…" holds the rest, a hold anywhere on it lifts the list), its
 * cards scrolling inside it (each one dragged by itself), and "Adicionar cartão" at its foot. `column` -1: the copy in
 * the air, which takes no part in the board's drag.
 */
const ListColumn = memo(function ListColumn({
  w,
  client,
  group,
  width,
  maxHeight,
  step,
  paint,
  numbers,
  material,
  labels,
  onMove,
  refreshing,
  onRefresh,
  column,
  listIndex,
  cardDrag,
  listDrag,
  boardScroll,
  onMenu = null,
}: {
  w: PortalWords;
  client: string;
  group: PlanGroup;
  width: number;
  maxHeight: number;
  step: number;
  paint: Paint;
  numbers: Map<string, number>;
  material: boolean;
  labels: readonly PortalLabel[];
  onMove: ((card: PlanCard) => void) | null;
  refreshing: boolean;
  onRefresh: () => void;
  /** Its column on the board, and its place among the lists (-1: not a list of the board). */
  column: number;
  listIndex: number;
  cardDrag: boolean;
  listDrag: boolean;
  boardScroll: NativeGesture | null;
  onMenu?: ListMenu | null;
}) {
  const live = column >= 0;
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const glass = glassLook(scheme, "card");
  // Its own week, never its cards' dates (docs/adr/doug-0057-redesign-vidro-celular.md, addendum 2026-11-22).
  const dates = material || !group.week ? null : spanWords(i18n.language, group.week.from, group.week.to);
  const listRef = useAnimatedRef<Animated.View>();
  const slid = useListSlide(live ? listIndex : -1, step);
  const { holeStyle, contentStyle } = useListHoleStyles(live ? group.id : null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [listScroll, setListScroll] = useState<NativeGesture | null>(null);
  const dragged = useDragged();
  // While the composer is open, a card just added comes into sight at the list's end, the field still open under it
  // for the next one, as Trello's.
  const cardsView = useRef<ComponentRef<typeof ScrollView>>(null);
  const cardCount = group.cards.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs again when a card lands in the list.
  useEffect(() => {
    if (!adding) return;
    const t = setTimeout(() => cardsView.current?.scrollToEnd({ animated: true }), 60);
    return () => clearTimeout(t);
  }, [adding, cardCount]);
  // Its cards' box on the board, for the drag: kept as last laid out, and handed again when its column changes.
  // The cards' box starts under the head, on the lists' first line; the cards 8 in from the list's sides.
  const [headH, setHeadH] = useState(0);
  const box = useDragListBox(column, live, cardsView, { top: LISTS_TOP + headH, left: 0, padX: 8, padTop: 0 });

  const id = group.id;
  const headScrollGestures = useMemo(() => [boardScroll], [boardScroll]);
  const scrollGestures = useMemo(() => [boardScroll, listScroll], [boardScroll, listScroll]);
  const head = (
    <View style={styles.listHead} onLayout={(e) => setHeadH(e.nativeEvent.layout.height)}>
      {renaming && id ? (
        <RenameField w={w} client={client} listId={id} name={group.name ?? ""} onClose={() => setRenaming(false)} />
      ) : (
        <Pressable
          onPress={onMenu && id ? () => !dragged.current && setRenaming(true) : undefined}
          disabled={!onMenu || !id}
          accessibilityRole={onMenu ? "button" : "header"}
          accessibilityLabel={group.name ?? w.noList}
          accessibilityHint={onMenu ? `${w.renameList}. ${w.holdList}` : undefined}
          style={styles.listNameHit}
        >
          <RNText style={[styles.listName, { color: ink.ink }]}>
            {group.name ?? w.noList}
            {dates ? <RNText style={[styles.listDates, { color: ink.ink3 }]}>{`  ${dates}`}</RNText> : null}
          </RNText>
        </Pressable>
      )}
      {renaming ? null : (
        <View style={[styles.listCount, { backgroundColor: paint.count }]}>
          <RNText style={[styles.listCountWord, styles.tabular, { color: ink.ink2 }]}>
            {String(group.cards.length)}
          </RNText>
        </View>
      )}
      {onMenu && id && !renaming ? (
        <View style={styles.headMore}>
          <IconButton
            icon="more"
            small
            label={w.listActions(group.name ?? "")}
            onPress={() => !dragged.current && onMenu(group, () => setRenaming(true))}
          />
        </View>
      ) : null}
    </View>
  );
  return (
    <Animated.View ref={listRef} collapsable={false} style={[styles.list, { width, maxHeight }, live ? slid : null]}>
      {live ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.listHole, { backgroundColor: paint.hole, borderColor: paint.holeEdge }, holeStyle]}
        />
      ) : null}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.listChrome,
          glass.rim,
          {
            borderWidth: glass.rimWidth,
            backgroundColor: scheme === "dark" ? "rgba(20, 21, 22, 0.5)" : "rgba(255, 255, 255, 0.35)",
          },
          live ? contentStyle : null,
        ]}
      >
        <GlassFill look={glass} />
      </Animated.View>
      <View style={styles.listBody}>
        {live && listDrag && id ? (
          <DragListHead
            id={id}
            column={column}
            index={listIndex}
            enabled={!renaming}
            listRef={listRef}
            scrollGestures={headScrollGestures}
          >
            <View collapsable={false}>
              <Animated.View style={contentStyle}>{head}</Animated.View>
            </View>
          </DragListHead>
        ) : (
          head
        )}
        <Animated.View style={[styles.listCardsWrap, live ? contentStyle : null]}>
          <ScrollView
            ref={cardsView}
            style={styles.cardsScroll}
            contentContainerStyle={styles.cards}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={16}
            onGestureUpdate_CAN_CAUSE_INFINITE_RERENDER={(g) =>
              setListScroll((now) => (now?.handlerTag === g.handlerTag ? now : g))
            }
            {...box}
            refreshControl={live ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} /> : undefined}
          >
            {group.cards.map((card, k) =>
              live ? (
                <DragCard
                  key={card.id}
                  id={card.id}
                  L={column}
                  k={k}
                  enabled={cardDrag && !renaming}
                  scrollGestures={scrollGestures}
                >
                  <BoardCard
                    w={w}
                    card={card}
                    paint={paint}
                    task={numbers.get(card.id)}
                    material={material}
                    onMove={onMove}
                    labels={labels}
                    dragged={dragged}
                    outside={outsideWeek(card, group.week)}
                  />
                </DragCard>
              ) : (
                <BoardCard
                  key={card.id}
                  w={w}
                  card={card}
                  paint={paint}
                  task={numbers.get(card.id)}
                  material={material}
                  onMove={null}
                  labels={labels}
                  outside={outsideWeek(card, group.week)}
                />
              ),
            )}
            {live ? <DragListEnd L={column} color={paint.slot} radius={14} edge={paint.holeEdge} /> : null}
          </ScrollView>
          {onMove ? (
            adding ? (
              <AddCard w={w} client={client} group={group} paint={paint} onClose={() => setAdding(false)} />
            ) : (
              <Pressable
                onPress={() => setAdding(true)}
                accessibilityRole="button"
                style={({ pressed }) => [styles.addRow, pressed ? styles.pressed : null]}
              >
                <AddLabel label={w.addCard} />
              </Pressable>
            )
          ) : (
            <View style={styles.listFoot} />
          )}
        </Animated.View>
      </View>
    </Animated.View>
  );
});

/** A list's name in place, as Trello's: saved on return or when the field loses focus, an empty name changes nothing. */
function RenameField({
  w,
  client,
  listId,
  name,
  onClose,
}: {
  w: PortalWords;
  client: string;
  listId: string;
  name: string;
  onClose: () => void;
}) {
  const { colors: c, scheme } = useTheme();
  const orgId = useOrgId();
  const failed = usePortalFailed();
  const field = useFieldText("subhead");
  const lists = usePortalLists(orgId, client);
  const [text, setText] = useState(name);
  const done = useRef(false);
  const save = () => {
    if (done.current) return;
    done.current = true;
    const next = text.trim();
    if (next && next !== name) lists.rename.mutate({ listId, name: next }, { onError: failed });
    onClose();
  };
  return (
    <LimeInput
      value={text}
      onChangeText={setText}
      accessibilityLabel={w.renameList}
      autoFocus
      selectTextOnFocus
      maxLength={80}
      returnKeyType="done"
      onSubmitEditing={save}
      onBlur={save}
      style={[
        styles.renameField,
        field,
        // The name keeps its own face while it is written (the mockups' `.ed`): Space Grotesk 700, as the list's head.
        styles.renameWords,
        {
          color: c.ink,
          backgroundColor: scheme === "dark" ? "rgba(0, 0, 0, 0.35)" : "#FFFFFF",
          borderColor: "#D97706",
          boxShadow: scheme === "dark" ? RENAME_GLOW_DARK : RENAME_GLOW_LIGHT,
        },
      ]}
    />
  );
}

/** The field being written in glows lime on the dark stage, a lime halo on the light one (the mockups' `.ed`). */
const RENAME_GLOW_DARK = "0px 0px 14px -4px rgba(217, 119, 6, 0.6)";
const RENAME_GLOW_LIGHT = "0px 0px 0px 4px rgba(217, 119, 6, 0.2)";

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
 * A card on the board, as the web's (`CardFace`): its title whole first, then where it is (the stage's dot and word,
 * its task's number) and a line of what it holds (the post's date, a description, the checklist, comments, files).
 * No cover picture: the board is for reading the plan at a glance; the pictures are in the card when it opens.
 */
export const BoardCard = memo(function BoardCard({
  w,
  card,
  paint,
  task,
  material,
  onMove,
  typeFirst = false,
  dragged,
  onAction,
  labels = [],
  dayTo = null,
  outside = false,
}: {
  w: PortalWords;
  card: PlanCard;
  paint: Paint;
  task: number | undefined;
  material: boolean;
  onMove: ((card: PlanCard) => void) | null;
  /** Lifted over another week: the date it would take there, said after its own ("5 dez → 12 dez"). */
  dayTo?: string | null;
  /** Already with the client, its date outside its list's week (`outsideWeek`): "fora da semana", as on the web. */
  outside?: boolean;
  /** In a column that already names the stage (the Quadro): the type takes the stage's place beside the dot. */
  typeFirst?: boolean;
  /** Set while the card is being dragged by a gesture around it: the press that ends the drag opens nothing. */
  dragged?: { current: boolean };
  /** A screen reader's way to do what a drag does. */
  onAction?: { label: string; hint: string; run: () => void } | null;
  /** The board's labels: the card's show as small colored tags over its title, as Trello's. */
  labels?: readonly PortalLabel[];
}) {
  const { t, i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const ink = glassInk(scheme);
  const dark = scheme === "dark";
  const dir = useDirectory();
  const badges = cardBadges(card);
  const tags = cardLabels(card, labels);
  // Its kind as the first tag (Reel, Carrossel, Story), unless the line under the title already says it.
  const kind = material || typeFirst ? null : typeTag(card.type);
  const toast = useToast();
  const orgId = useOrgId();
  const { changes } = usePortalRights();
  const ready = changes && readyToSend(card);
  const inApproval = inPortalApproval(card);
  // Everything the post needs is on the card (doug-0162): the green "Subir para aprovação cliente".
  const forClient = ready && readinessOf(card).ready;
  const [jobId, setJobId] = useState<string | null>(null);
  const job = usePortalJob(orgId, jobId).data;
  const send = useSendCard(card, (started) => {
    if (started.state === "done") {
      toast({ title: w.inPortalForApproval, icon: "check" });
    } else if (started.state === "failed") {
      toast({ title: started.error ?? w.sendFailed, icon: "x" });
    } else {
      setJobId(started.id);
      toast({ title: w.sending(portalClientName(card.client)), icon: "check" });
    }
  });
  const lastJobState = useRef<PortalJob["state"] | undefined>(undefined);
  useEffect(() => {
    const state = job?.state;
    const prev = lastJobState.current;
    lastJobState.current = state;
    if (!job || state === prev) return;
    if (state === "done") {
      toast({ title: w.inPortalForApproval, icon: "check" });
      setJobId(null);
    } else if (state === "failed") {
      toast({ title: job.error ?? w.sendFailed, icon: "x" });
      setJobId(null);
    }
  }, [job, toast, w.inPortalForApproval, w.sendFailed]);
  const day = material ? null : portalWhen(i18n.language, card.postOn);
  const dayShort =
    material || !card.postOn
      ? null
      : dayTo
        ? `${shortDay(i18n.language, card.postOn)} → ${shortDay(i18n.language, dayTo)}`
        : shortDay(i18n.language, card.postOn);
  const soon = !material && !card.done && dueSoon(card.postOn, todayYmd(), card.stage);
  const stage = card.stage === "posted" ? w.status.published : w.columns[card.stage];
  const facts: { icon: IconName; text?: string; label: string }[] = [
    ...(badges.described ? [{ icon: "text" as const, label: w.description }] : []),
    ...(badges.comments > 0
      ? [{ icon: "chat" as const, text: String(badges.comments), label: `${w.comments}: ${badges.comments}` }]
      : []),
    ...(badges.checks
      ? [
          {
            icon: "checkbox" as const,
            text: `${badges.checks.done}/${badges.checks.total}`,
            label: w.checks(badges.checks.done, badges.checks.total),
          },
        ]
      : []),
    ...(badges.files > 0
      ? [{ icon: "file" as const, text: String(badges.files), label: w.fileCount(badges.files) }]
      : []),
  ];
  // Who is on it, as small faces at the badges' end (three at most, the first is the one responsible).
  const members = card.members.slice(0, 3).map((id) => ({ type: dir.anyAgent(id) ? "agent" : "user", id }));
  const spoken = [
    card.title,
    material ? null : stage,
    typeFirst ? w.types[card.type] : null,
    inApproval ? w.inPortalForApproval : null,
    ...tags.map((l) => l.name),
    card.done ? w.done : null,
    task !== undefined ? `#${task}` : null,
    day ? `${w.postOn}: ${day}` : null,
    ...facts.map((f) => f.label),
  ]
    .filter(Boolean)
    .join(", ");
  const hasBadges = Boolean(dayShort) || facts.length > 0 || members.length > 0;
  return (
    <Pressable
      onPress={() => {
        if (!dragged?.current) openCard(card.client, card.id);
      }}
      // Moving it and, done with its files, sending it for approval: the card's actions, its Enviar never swallowed.
      {...spokenActions([
        onMove
          ? { name: "move", label: w.moveCard, run: () => onMove(card) }
          : onAction
            ? { name: "move", label: onAction.label, run: onAction.run }
            : null,
        ready ? { name: "send", label: w.send, run: () => send.confirm() } : null,
      ])}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityHint={onAction ? onAction.hint : onMove ? w.moveCard : undefined}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: paint.card,
          borderColor: paint.edge,
          borderTopColor: paint.edgeTop,
        },
        pressed ? styles.pressed : null,
      ]}
    >
      {dark ? (
        <LinearGradient pointerEvents="none" colors={[paint.cardTop, paint.card]} style={StyleSheet.absoluteFill} />
      ) : null}
      <View style={[styles.cardBody, card.done && !ready ? styles.done : null]}>
        {tags.length > 0 || kind ? (
          <View style={styles.labels}>
            {kind ? (
              <View style={[styles.label, { backgroundColor: kind.fill }]}>
                <RNText style={[styles.labelWord, { color: kind.ink }]}>{w.types[card.type]}</RNText>
              </View>
            ) : null}
            {tags.map((l) => (
              <View key={l.id} style={[styles.label, { backgroundColor: LABEL_COLOR[l.color] }]}>
                {l.name ? <RNText style={[styles.labelWord, { color: LABEL_INK[l.color] }]}>{l.name}</RNText> : null}
              </View>
            ))}
          </View>
        ) : null}
        <RNText style={[styles.title, { color: ink.ink }]}>{card.title}</RNText>
        {material && task === undefined && !card.done ? null : (
          <View style={styles.cardTop}>
            {material ? null : (
              <View style={styles.stageDot}>
                <View style={[styles.sdot, { backgroundColor: stageDot(card.stage, dark) }]} />
                <RNText style={[styles.stageWord, { color: ink.ink2 }]}>
                  {typeFirst ? w.types[card.type] : stage}
                </RNText>
              </View>
            )}
            {card.done ? (
              <View style={styles.doneMark}>
                <Icon name="check" size={12} color={c.greenText} />
                <RNText style={[styles.stageWord, { color: c.greenText }]}>{w.done}</RNText>
              </View>
            ) : null}
            {task !== undefined ? (
              <RNText style={[styles.task, styles.tabular, styles.stageWord, { color: ink.ink3 }]}>{`#${task}`}</RNText>
            ) : null}
          </View>
        )}
        {hasBadges ? (
          <View style={styles.facts}>
            {dayShort ? (
              <View style={[styles.due, { backgroundColor: soon ? paint.dueSoon : paint.due }]}>
                <Icon name="clock" size={12} color={soon ? "#0A0A0A" : ink.ink2} />
                <RNText style={[styles.factWord, styles.tabular, soon ? styles.dueSoonWord : { color: ink.ink2 }]}>
                  {dayShort}
                </RNText>
              </View>
            ) : null}
            {outside ? (
              <View style={styles.fact}>
                <Icon name="calendar" size={12} color={c.amber} />
                <RNText style={[styles.factWord, { color: c.amber }]}>{t("portal.plan.outsideWeek")}</RNText>
              </View>
            ) : null}
            {facts.map((f) => (
              <View key={f.icon} style={styles.fact}>
                <Icon name={f.icon} size={13} color={ink.ink2} />
                {f.text ? (
                  <RNText style={[styles.factWord, styles.tabular, { color: ink.ink2 }]}>{f.text}</RNText>
                ) : null}
              </View>
            ))}
            {members.length > 0 ? (
              <View style={styles.members}>
                {members.map((m, i) => (
                  <View key={m.id} style={[styles.member, i > 0 ? styles.memberNext : null]}>
                    <Face who={m} size={20} radius={6} live={false} />
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      {/* Done and with its files, the card goes up for approval from here, as from its own screen. */}
      {inApproval ? (
        <View style={styles.sendRow} {...SPOKEN_ELSEWHERE}>
          <InPortalApprovalBadge size="sm" />
        </View>
      ) : ready ? (
        <View style={styles.sendRow} {...SPOKEN_ELSEWHERE}>
          <Button
            variant={forClient ? "primary" : "secondary"}
            size="sm"
            icon="send"
            label={forClient ? w.sendToClient : w.send}
            onPress={() => {
              if (!dragged?.current) send.confirm();
            }}
            loading={send.pending || job?.state === "sending"}
          />
        </View>
      ) : null}
    </Pressable>
  );
});

/**
 * A card's quick actions, when it is held and let go where it was (and a screen reader's "move"), as Trello's: open it, move it to another list, put on or take off a
 * label, set its post date, mark it finished (Trello's archive: a finished card stays in its list as history). Each
 * runs once the menu is gone, so its own picker never lands under it.
 */
function useMoveCard(client: string, plan: PortalPlan) {
  const w = usePortalWords();
  const { i18n } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const failed = usePortalFailed();
  const move = useMovePortalCard(orgId, client);
  const save = useSavePortalCard(orgId);
  const sayWeekMove = useSayWeekMove();
  const toList = async (card: PlanCard) => {
    const lists = listsFor(plan, card);
    // As a drag does: carried to another week, it goes out on that week's same weekday, said under the list's name.
    const outcomeIn = (list: PortalList) => (list.id === card.list ? null : weekMoveFor(card, list.week));
    const dateIn = (list: PortalList) => {
      const outcome = outcomeIn(list);
      return outcome?.kind === "moved" ? outcome.date : null;
    };
    const options = [
      ...lists.map((l) => {
        const to = dateIn(l);
        return to && card.postOn
          ? {
              key: l.id,
              label: l.name,
              sub: `${shortDay(i18n.language, card.postOn)} → ${shortDay(i18n.language, to)}`,
            }
          : { key: l.id, label: l.name };
      }),
      ...(card.material ? [] : [{ key: NO_LIST, label: w.noList }]),
    ];
    const key = await pickOne({ title: w.moveCardTitle(card.title), options, value: card.list ?? NO_LIST });
    if (key === null) return;
    const list = key === NO_LIST ? null : key;
    if (list === card.list) return;
    const target = list === null ? undefined : lists.find((l) => l.id === list);
    const others = (list === null ? plan.unlisted : (target?.cards ?? [])).filter((x) => x.id !== card.id);
    const outcome = target ? outcomeIn(target) : null;
    const date = outcome?.kind === "moved" ? outcome.date : null;
    const name = options.find((o) => o.key === key)?.label ?? "";
    move.mutate(
      { cardId: card.id, list, order: portalOrderAt(others, others.length), ...(date ? { date } : {}) },
      {
        onSuccess: () => {
          // The week's toast says the date (moved or kept, with Desfazer); else the plain "moved to".
          if (!(outcome && sayWeekMove(outcome, () => move.mutate(backOf(card, date), { onError: failed }))))
            toast({ title: w.moved(name), icon: "check" });
        },
        onError: failed,
      },
    );
  };
  const toLabel = async (card: PlanCard) => {
    const key = await pickOne({
      title: w.labelsTitle,
      options: plan.labels.map((l) => ({
        key: l.id,
        label: l.name || w.labels,
        sub: card.labels.includes(l.id) ? w.onCard : undefined,
        leading: {
          kind: "node" as const,
          node: <View style={[styles.swatch, { backgroundColor: LABEL_COLOR[l.color] }]} />,
        },
      })),
    });
    if (key === null) return;
    const label = plan.labels.find((l) => l.id === key);
    const on = !card.labels.includes(key);
    save.mutate(
      { cardId: card.id, labels: toggledLabels(card.labels, key) },
      {
        onSuccess: () =>
          toast({ title: on ? w.labelOn(label?.name ?? "") : w.labelOff(label?.name ?? ""), icon: "check" }),
        onError: failed,
      },
    );
  };
  const toDate = async (card: PlanCard) => {
    const now = new Date();
    const days = scheduleDays(now, 21, portalDayOf(card.date));
    const dayName = (d: string, i: number) =>
      i === 0
        ? w.today
        : i === 1
          ? w.tomorrow
          : new Intl.DateTimeFormat(i18n.language, { weekday: "long", day: "numeric", month: "short" }).format(
              new Date(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))),
            );
    const key = await pickOne({
      title: w.postOn,
      options: [{ key: NO_LIST, label: w.noDate }, ...days.map((d, i) => ({ key: d, label: dayName(d, i) }))],
      value: portalDayOf(card.date) ?? NO_LIST,
    });
    if (key === null) return;
    const date = key === NO_LIST ? null : key;
    if (date === portalDayOf(card.date)) return;
    save.mutate(
      { cardId: card.id, date },
      {
        onSuccess: () =>
          toast({ title: date ? w.dateSet(portalWhen(i18n.language, date) ?? date) : w.dateCleared, icon: "check" }),
        onError: failed,
      },
    );
  };
  return (card: PlanCard) => {
    showActionSheet(w.cardActions(card.title), [
      { label: w.openCard, onPress: () => openCard(card.client, card.id) },
      { label: w.moveToList, onPress: () => void toList(card) },
      ...(plan.labels.length > 0 ? [{ label: w.labels, onPress: () => void toLabel(card) }] : []),
      ...(card.material ? [] : [{ label: w.postDate, onPress: () => void toDate(card) }]),
      ...(card.material
        ? []
        : [
            {
              label: card.done ? w.reopen : w.markDone,
              onPress: () =>
                save.mutate(
                  { cardId: card.id, done: !card.done },
                  {
                    onSuccess: () => toast({ title: card.done ? w.reopened : w.markedDone, icon: "check" }),
                    onError: failed,
                  },
                ),
            },
          ]),
    ]);
  };
}

/** A new card's title at a list's foot: added at the list's end on Adicionar or the keyboard's return; it stays open. */
function AddCard({
  w,
  client,
  group,
  paint,
  onClose,
}: {
  w: PortalWords;
  client: string;
  group: PlanGroup;
  paint: Paint;
  onClose: () => void;
}) {
  const { colors: c } = useTheme();
  const orgId = useOrgId();
  const failed = usePortalFailed();
  const field = useFieldText("subhead");
  const save = useSavePortalCard(orgId);
  const [title, setTitle] = useState("");
  const add = () => {
    const words = title.trim();
    if (!words) return;
    save.mutate(
      { client, title: words, list: group.id, order: portalOrderAt(group.cards, group.cards.length) },
      { onError: failed },
    );
    setTitle("");
  };
  return (
    <View style={styles.form}>
      <LimeInput
        value={title}
        onChangeText={setTitle}
        placeholder={w.cardTitle}
        placeholderTextColor={c.faint}
        accessibilityLabel={w.cardTitle}
        autoFocus
        maxLength={120}
        returnKeyType="done"
        submitBehavior="submit"
        onSubmitEditing={add}
        style={[styles.field, field, { color: c.ink, backgroundColor: paint.card, borderColor: paint.edge }]}
      />
      <View style={styles.formActs}>
        <Button variant="primary" size="sm" label={w.add} onPress={add} disabled={!title.trim()} />
        <IconButton icon="x" small label={w.cancel} onPress={onClose} />
      </View>
    </View>
  );
}

/**
 * A new list's name: at the board's end ("Adicionar lista", the portal puts it last) or, from the "+" over the board,
 * as the first column, open at once (`first`: the list is made first, `createFirst`). Either way the board shows the
 * new list where it lands, by its id (`onAdded`), never by a column count read before the board had it.
 */
function AddList({
  w,
  client,
  section,
  width,
  paint,
  first,
  onAdded,
  onClose,
}: {
  w: PortalWords;
  client: string;
  section: PortalListKind;
  width: number;
  paint: Paint;
  first: boolean;
  onAdded: (list: PortalList) => void;
  onClose?: () => void;
}) {
  const { colors: c } = useTheme();
  const orgId = useOrgId();
  const failed = usePortalFailed();
  const field = useFieldText("subhead");
  const lists = usePortalLists(orgId, client);
  const make = first ? lists.createFirst : lists.create;
  const [open, setOpen] = useState(first);
  const [name, setName] = useState("");
  const close = () => {
    setOpen(false);
    setName("");
    onClose?.();
  };
  const add = () => {
    const words = name.trim();
    if (!words || make.isPending) return;
    make.mutate(
      { name: words, kind: section },
      {
        onSuccess: (list) => {
          setName("");
          if (!first) setOpen(false);
          onAdded(list);
        },
        onError: failed,
      },
    );
  };
  return (
    <View style={[styles.list, styles.addList, { width, backgroundColor: paint.list }]}>
      {open ? (
        <View style={styles.form}>
          <LimeInput
            value={name}
            onChangeText={setName}
            placeholder={w.listName}
            placeholderTextColor={c.faint}
            accessibilityLabel={w.listName}
            autoFocus
            maxLength={80}
            returnKeyType="done"
            submitBehavior="submit"
            onSubmitEditing={add}
            style={[styles.field, field, { color: c.ink, backgroundColor: paint.card, borderColor: paint.edge }]}
          />
          <View style={styles.formActs}>
            <Button
              variant="primary"
              size="sm"
              label={w.add}
              onPress={add}
              disabled={!name.trim()}
              loading={make.isPending}
            />
            <IconButton icon="x" small label={w.cancel} onPress={close} />
          </View>
        </View>
      ) : (
        <Pressable
          onPress={() => setOpen(true)}
          accessibilityRole="button"
          style={({ pressed }) => [styles.addRow, pressed ? styles.pressed : null]}
        >
          <AddLabel label={w.addList} />
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  board: { flex: 1 },
  pager: { flex: 1 },
  clip: { overflow: "hidden" },
  visible: { overflow: "visible" },
  // The search and "+" over the board: the screen's 16 at the sides, 12 to the board under them.
  toolbar: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingBottom: 12 },
  searchBox: { flex: 1, minWidth: 160 },
  // As tall and as round as the search beside it.
  plus: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  lists: {
    paddingHorizontal: BOARD.side,
    paddingTop: LISTS_TOP,
    paddingBottom: LISTS_BOTTOM,
    alignItems: "flex-start",
  },
  gap: { width: BOARD.gap },
  list: { borderRadius: 20, overflow: "hidden", paddingTop: 4 },
  listHole: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, borderRadius: 20, borderWidth: 1.5 },
  listChrome: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, borderRadius: 20, overflow: "hidden" },
  listBody: { flexShrink: 1 },
  listCardsWrap: { flexShrink: 1 },
  // The name's line centred on the 32 "…" beside it: 6 above a 20 line.
  listHead: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 4,
    paddingLeft: 12,
    paddingRight: 4,
    paddingTop: 6,
    paddingBottom: 6,
  },
  // The name and its days, then the count right after them and the "…" at the end (`.lh`, `.more`'s auto margin).
  listNameHit: { flexShrink: 1, minWidth: 0, paddingVertical: 6 },
  headMore: { marginLeft: "auto" },
  // The week's name in Space Grotesk 700 and its days small beside it (`.lh`).
  listName: { fontFamily: DB_FONTES.titulo800, fontSize: 14.5, lineHeight: 20, letterSpacing: -0.15 },
  listDates: { fontFamily: DB_FONTES.texto400, fontSize: 11.5, letterSpacing: 0 },
  // The list name's face without its line height: a field's own line keeps the words centered on every platform.
  renameWords: { fontFamily: DB_FONTES.titulo800, fontSize: 14.5, letterSpacing: -0.15 },
  // The redesign's field in place (`.ed`): its lime rim the only ring, no focus outline of its own.
  renameField: {
    flex: 1,
    minWidth: 0,
    minHeight: 32,
    borderRadius: 8,
    borderWidth: 2,
    paddingHorizontal: 8,
    outlineWidth: 0,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  tabular: { fontVariant: ["tabular-nums"] },
  // The count's small plate sits on the name's first line.
  listCount: {
    marginTop: 7,
    marginHorizontal: 4,
    paddingHorizontal: 7,
    height: 18,
    borderRadius: 8,
    justifyContent: "center",
  },
  listCountWord: { fontFamily: DB_FONTES.texto500, fontSize: 11 },
  cardsScroll: { flexGrow: 0, flexShrink: 1 },
  cards: { paddingHorizontal: LIST_X, paddingBottom: 4, gap: 8 },
  listFoot: { height: 8 },
  // Inside the list's 20, 8 in: 12 (rounded inside rounded).
  // Trello's density: 10 over and under, 12 at the sides.
  // The redesign's card (`.tc2`): 14 round, a hairline rim lit on top, 8 over and 10 at the sides, no cover.
  card: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    paddingTop: 8,
    paddingBottom: 9,
    paddingHorizontal: 10,
    gap: 10,
  },
  cardBody: { gap: 6 },
  cardTop: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  // Labels as small tags (`.lbls i`): the name inside, a bar alone when it has none.
  labels: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  label: {
    minWidth: 28,
    minHeight: 8,
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
    justifyContent: "center",
  },
  labelWord: { color: "#FFFFFF", fontFamily: DB_FONTES.texto700, fontSize: 10, lineHeight: 13 },
  stageDot: { flexDirection: "row", alignItems: "center", gap: 5 },
  sdot: { width: 7, height: 7, borderRadius: 4 },
  stageWord: { fontFamily: DB_FONTES.texto600, fontSize: 10.5, lineHeight: 14 },
  doneMark: { flexDirection: "row", alignItems: "center", gap: 4 },
  title: { fontFamily: DB_FONTES.texto500, fontSize: 14, lineHeight: 18 },
  task: { marginLeft: "auto" },
  sendRow: { flexDirection: "row" },
  // What the card holds, as Trello's badges: a quiet line under the title.
  facts: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 9,
    rowGap: 4,
  },
  fact: { flexDirection: "row", alignItems: "center", gap: 3 },
  factWord: { fontFamily: DB_FONTES.texto400, fontSize: 11.5, lineHeight: 15 },
  // The post's day as a small plate, lime when it is close (`.due.soon`).
  due: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
  },
  dueSoonWord: { color: "#0A0A0A", fontFamily: DB_FONTES.texto700 },
  members: { marginLeft: "auto", flexDirection: "row" },
  member: { borderRadius: 7, overflow: "hidden" },
  memberNext: { marginLeft: -4 },
  done: { opacity: 0.6 },
  pressed: { opacity: 0.7 },
  // The plus lines up with the cards' words: the list's side to the card, the card's to its words.
  addRow: { minHeight: 44, justifyContent: "center", paddingHorizontal: LIST_X + CARD_X },
  addLabel: { flexDirection: "row", alignItems: "center", gap: 8 },
  swatch: { width: 28, height: 12, borderRadius: 4 },
  addList: { alignSelf: "flex-start" },
  form: { padding: 8, gap: 8 },
  field: { minHeight: 40, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12 },
  formActs: { flexDirection: "row", alignItems: "center", gap: 8 },
  dots: { height: DOTS_H, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  dotHit: { height: 16, minWidth: 8, alignItems: "center", justifyContent: "center" },
  dot: { width: 6, height: 6, borderRadius: 3 },
  dotOn: { width: 16 },
  // The trash takes the dots' place and rises over the lists' feet, 8 from the board's bottom.
  trashRow: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  trash: {
    height: TRASH_H,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    borderRadius: 14,
  },
  trashWord: { color: "#FFFFFF", fontWeight: "600" },
});

/** Where a moved card goes back to on "Desfazer": its list, its order and, when the move changed it, its date. */
const backOf = (card: PlanCard, date: string | null) => ({
  cardId: card.id,
  list: card.list ?? null,
  order: card.order,
  ...(date ? { date: card.date ?? null } : {}),
});

/**
 * The toast a card carried to another week says, as the web's (`weekMoveFor`): "Data movida para 24/11" or, for a card
 * already with the client, "Já está com o cliente: a data continua 10/12", with Desfazer. False: nothing to say.
 */
function useSayWeekMove() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  return (outcome: WeekMove, undo: () => void): boolean => {
    if (!outcome) return false;
    const date = outcome.kind === "moved" ? outcome.date : outcome.day;
    const [, m = "1", d = "1"] = date.slice(0, 10).split("-");
    const day = new Intl.DateTimeFormat(i18n.language, { day: "2-digit", month: "2-digit" }).format(
      new Date(2000, Number(m) - 1, Number(d)),
    );
    toast({
      title: t(outcome.kind === "moved" ? "portal.plan.drag.dateMoved" : "portal.plan.drag.kept", { day }),
      icon: outcome.kind === "moved" ? "check" : "calendar",
      action: { label: t("portal.plan.drag.undo"), onPress: undo },
      // The date ends the phrase: it wraps to a second line rather than being cut off.
      lines: 2,
    });
    return true;
  };
}
