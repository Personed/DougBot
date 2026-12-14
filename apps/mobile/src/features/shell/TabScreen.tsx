import { useIsFocused, usePathname, useScrollToTop } from "expo-router";
import { type ReactElement, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Platform,
  Pressable,
  type RefreshControlProps,
  Text as RNText,
  StyleSheet,
  TextInput,
  type TextInputInstance,
  View,
} from "react-native";
import Animated, {
  interpolate,
  type SharedValue,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LivePause } from "@/agent/live";
import { DB_FONTES } from "@/brand/tokens";
import { recordAction } from "@/lib/breadcrumbs";
import { TAB_BADGE } from "@/lib/nav";
import { uiThreadCaught } from "@/lib/ui-thread-errors";
import { useOrg } from "@/providers/org";
import { Count, type HeaderAction, Icon, PersonAvatar, TabFoot, useReducedMotion, useTheme } from "@/ui";
import { DougLogo } from "@/ui/DougLogo";
import { Glass, liquidHere } from "@/ui/Glass";
import { androidGlassBarTint, barTint, focusRim, glassInk, glassLook } from "@/ui/glass-look";
import { ICON_BUTTON_SIZE, IconButton } from "@/ui/IconButton";
import { BottomEdgeGlow } from "@/ui/motion/BottomEdgeGlow";
import { TOP_BOTTOM, TOP_GAP, TOP_ROW, tabBarUnderGlowLayout, tabHeaderHeight } from "@/ui/motion/header-polish";
import { useEntranceStyle, useWakeStyle } from "@/ui/motion/light";
import { PullDoug, useDougRefresh } from "@/ui/motion/PullDoug";
import { router } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import { PAGE_X } from "@/ui/rhythm";
import { Stage } from "@/ui/Stage";
import { useReducedTransparency } from "@/ui/transparency";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { OrgAvatar } from "../shared/OrgAvatar";
import { SectionErrorBoundary } from "../shared/SectionErrorBoundary";
import { useMyFace } from "../shared/tabHeader";
import { HeaderStatusPill } from "./HeaderStatusPill";
import { HeaderUsageRing } from "./HeaderUsageRing";
import { NOTICES_ROUTE, PLACES, searchTabShown, tabRootEnd } from "./places";
import { useNoticesButton } from "./useTabPlaces";

export { TOP_BOTTOM, TOP_GAP, TOP_ROW, tabHeaderHeight, tabRootEnd };

/**
 * The top of every tab root (rule 5; the owner, 4 December 2026): one line, the workspace's own logo (TALOS's where
 * it has none) and its name in bold with the chevron to the others, then what waits on the person (`NoticesButton`: the
 * bell and its count, out of the tab bar), then their face, which opens the settings sheet (rule 4). The same on every
 * phone: the search is the tab bar's round button on iOS 26, else a field under Conversas' title (`SearchUnderTitle`),
 * so the name keeps its room, with `TOP_BOTTOM` breathing room below the row so circular controls stay clear of the
 * bottom hairline.
 * Fixed: clear at rest over the stage, a frosted `<Glass>` surface fading in once the list passes under it (UI thread,
 * `y`), keeping the backdrop translucent on iOS/web and clean over scroll-under content on Android.
 */
export function TabTop({
  y,
  paused = false,
}: {
  y?: SharedValue<number>;
  /** The tab isn't on show: the reconnect pill's timer and spinner stop. */
  paused?: boolean;
}) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const safe = useSafeAreaInsets();
  const reducedTransparency = useReducedTransparency();
  const ink = glassInk(scheme);
  const me = useMyFace();
  const org = useOrg().org;
  const orgName = org?.name ?? "";
  const glass = useAnimatedStyle(() => ({ opacity: y ? interpolate(y.value, [0, 14], [0, 1], "clamp") : 0 }));
  const wake = useWakeStyle();
  return (
    <>
      <View
        style={[
          styles.top,
          { paddingTop: safe.top + TOP_GAP, paddingBottom: TOP_BOTTOM, height: tabHeaderHeight(safe.top) },
        ]}
      >
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, glass]}>
          <Glass
            intensity={65}
            solid={reducedTransparency}
            tint={barTint(scheme, true)}
            opaque={reducedTransparency ? barTint(scheme, false) : androidGlassBarTint(scheme)}
            style={StyleSheet.absoluteFill}
          />
          <View style={[styles.hair, { backgroundColor: ink.hair }]} />
        </Animated.View>
        <View style={styles.row}>
          {/* The workspace open now and the way to the others (the redesign's switcher, `.wsb`). */}
          <PressScale
            onPress={() => router.push("/workspaces-sheet")}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.vidro.workspaces.switch", { name: orgName })}
            hitSlop={6}
            style={styles.switcherPress}
          >
            <View style={styles.switcher}>
              {/* Coming back to the app, the workspace's mark wakes: a small scale up to its size, once. */}
              <Animated.View style={wake}>
                {org?.logo ? <OrgAvatar logo={org.logo} size={LOGO} /> : <DougLogo size={LOGO} />}
              </Animated.View>
              {/* On a narrow phone (an SE with the larger display zoom, 320 wide) beside the round buttons, the name gives
                  up a little size before it gives up words. */}
              <RNText
                accessibilityRole="header"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.72}
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[styles.brand, { color: ink.ink }]}
              >
                {orgName || "TALOS"}
              </RNText>
              <Icon name="chev" size={14} color={ink.ink2} />
            </View>
          </PressScale>
          <View style={styles.right}>
            <SectionErrorBoundary component="HeaderUsageRing" silent>
              <HeaderUsageRing />
            </SectionErrorBoundary>
            <SectionErrorBoundary component="NoticesButton" silent>
              <NoticesButton />
            </SectionErrorBoundary>
            {/* "New" left the top bar for the tab bar's "+" (its Create panel, docs/adr/doug-0060-animations.md). */}
            <PressScale
              onPress={() => router.push("/settings-sheet")}
              accessibilityRole="button"
              accessibilityLabel={t("mobile.vidro.settings")}
              hitSlop={4}
              style={styles.round}
            >
              {me.photo ? (
                <PersonAvatar name={me.name} size={ROUND} radius={ROUND / 2} photo={me.photo} />
              ) : (
                // The person's initials on the same glass as the search beside it.
                <Glass liquid intensity={40} style={styles.roundFace}>
                  <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[styles.initials, { color: ink.ink }]}>
                    {initialsOf(me.name)}
                  </RNText>
                </Glass>
              )}
            </PressScale>
          </View>
        </View>
      </View>
      <View pointerEvents="none" style={[styles.statusBannerSlot, { top: tabHeaderHeight(safe.top) }]}>
        <SectionErrorBoundary component="HeaderStatusPill" silent>
          <HeaderStatusPill paused={paused} />
        </SectionErrorBoundary>
      </View>
    </>
  );
}

/**
 * What waits on the person, at the top (the owner, 4 December 2026, docs/adr/doug-0045-simple-mode.md): the round glass
 * button beside the face, the bell in the lab's shape (Decisões' check with Modo Dev), the count of what waits on its
 * corner as the tab bar's badge was, in the same red. It opens the page pushed, with its way back (`NOTICES_ROUTE`).
 */
function NoticesButton() {
  const notices = useNoticesButton();
  return (
    <View>
      <IconButton plate icon={notices.icon} label={notices.label} onPress={() => router.push(NOTICES_ROUTE)} />
      {notices.badge ? (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.badge}
        >
          <Count value={notices.count} size={12} inverted fill={TAB_BADGE.background} color={TAB_BADGE.text} max={99} />
        </View>
      ) : null}
    </View>
  );
}

/** The workspace's logo (the launch's walk lands on it, `LaunchSplash`), and the round glass buttons (the kit's 40, 8 apart, rule 8). */
export const TAB_LOGO = 32;
const LOGO = TAB_LOGO;
const ROUND = ICON_BUTTON_SIZE;

/** "Ana Ribeiro" → "AR": the first letters of the first and last names. */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toLocaleUpperCase() || "?";
}

/** The small search field's width beside the title (rule 5), and the room between it and "Cancelar" once open. */
const SEARCH_W = 148;
const CANCEL_GAP = 10;

/**
 * A tab's search in place (the owner's call on the redesign): the words typed, given back to the page, which filters
 * what it shows as they come; a row of chips under the field while there are words.
 */
export interface TabSearch {
  query: string;
  onQuery: (query: string) => void;
  /** Under the field while there are words (`Filters`: one scrollable row, faded at its ends). */
  chips?: ReactNode;
}

/**
 * The most the page's title grows with the system's text size: twice its 22, so the longest one ("Ferramentas") still
 * reads whole on one line of a phone at the largest size, where it took over three times and broke inside the word.
 */
const TITLE_MAX_SCALE = 2;

/** The room a header action takes beside the title: its 32 box and the row's 10 gap. */
const ACTION_ROOM = 32 + 10;

/**
 * Whether the page's title fits on one line beside the small search field (`actions`: how many header actions sit
 * beside it; null with no field). At a large text size it doesn't ("Conversas" was cut to "Co…" at the largest one), so
 * the field takes a row of its own under the title, the row's whole width, and the title stays whole above it (rule 1:
 * the search never squeezes what's beside it). The title is measured on one line, unseen, in the row (`measure`).
 */
function useTitleFit(title: string, actions: number | null) {
  const [rowWidth, setRowWidth] = useState(0);
  const [titleWidth, setTitleWidth] = useState(0);
  const room = rowWidth - 2 * PAGE_X - SEARCH_W - CANCEL_GAP - (actions ?? 0) * ACTION_ROOM;
  const stacked = actions !== null && rowWidth > 0 && titleWidth > 0 && titleWidth > room;
  const measure = (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.measure}
    >
      <RNText
        maxFontSizeMultiplier={TITLE_MAX_SCALE}
        style={styles.title}
        onLayout={(e) => setTitleWidth(Math.ceil(e.nativeEvent.layout.width))}
      >
        {title}
      </RNText>
    </View>
  );
  return { stacked, measure, onRowWidth: (width: number) => setRowWidth((w) => (w === width ? w : width)) };
}

/**
 * The page's title, small (≈22 Space Grotesk 700), with the small search field beside it (rule 5). With `find`, the field
 * is the page's own search: a tap grows it over the title, full width with "Cancelar" beside it, and the page
 * filters as the words come; "Cancelar" clears them and puts the title back. Without it, the field opens the
 * workspace's search.
 */
export function TitleRow({
  title,
  actions,
  search = true,
  find,
  large = false,
}: {
  title: string;
  actions?: HeaderAction[];
  search?: boolean;
  find?: TabSearch;
  /** The large title (Conversas): no field beside it; its search is the tab bar's round button or a field under it. */
  large?: boolean;
}) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const wellLook = glassLook(scheme, "well");
  const well = { ...wellLook.rim, borderWidth: wellLook.rimWidth, backgroundColor: wellLook.solid };
  const measured = useTitleFit(title, search ? (actions?.length ?? 0) : null);
  if (large)
    return (
      // Whole, never cut with "…" (rule 17): it wraps when it must.
      <View style={styles.largeRow}>
        <RNText
          accessibilityRole="header"
          maxFontSizeMultiplier={TITLE_MAX_SCALE}
          style={[styles.largeTitle, { color: ink.ink }]}
        >
          {title}
        </RNText>
      </View>
    );
  const fit = measured;
  const words = (
    <>
      {/* Whole, never cut with "…": stacked over the field, it wraps when it must (rule 17). */}
      <RNText
        accessibilityRole="header"
        numberOfLines={fit.stacked ? undefined : 1}
        maxFontSizeMultiplier={TITLE_MAX_SCALE}
        style={[styles.title, { color: ink.ink }]}
      >
        {title}
      </RNText>
      {(actions ?? []).map((a) => (
        <Pressable
          key={a.label}
          onPress={a.onPress}
          disabled={a.disabled}
          accessibilityRole="button"
          accessibilityLabel={a.label}
          hitSlop={6}
          style={styles.action}
        >
          <Icon name={a.icon} size={18} color={ink.ink2} />
        </Pressable>
      ))}
    </>
  );
  if (find && search)
    return (
      <SearchInPlace find={find} well={well} stacked={fit.stacked} onRowWidth={fit.onRowWidth} measure={fit.measure}>
        {words}
      </SearchInPlace>
    );
  return (
    <View
      style={[styles.titleRow, fit.stacked ? styles.titleStacked : null]}
      onLayout={(e) => fit.onRowWidth(e.nativeEvent.layout.width)}
    >
      {fit.measure}
      {fit.stacked ? <View style={styles.titleWords}>{words}</View> : words}
      {search ? (
        <Pressable
          onPress={() => router.push("/search")}
          accessibilityRole="search"
          accessibilityLabel={t("mobile.vidro.search")}
          hitSlop={6}
          style={[styles.search, well, fit.stacked ? styles.searchStacked : null]}
        >
          <Icon name="search" size={14} color={ink.ink3} />
          <RNText
            numberOfLines={1}
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            style={[styles.searchText, { color: ink.ink3 }]}
          >
            {t("mobile.vidro.search")}
          </RNText>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * The title row with its search in place: the field sits beside the title until it is focused, then grows to the
 * row's width over the title as the title fades, "Cancelar" coming in quietly at its end; the caret and selection in
 * the lime. One shared value drives the three, on the UI thread.
 */
function SearchInPlace({
  find,
  well,
  stacked,
  onRowWidth,
  measure,
  titleless = false,
  children,
}: {
  find: TabSearch;
  well: object;
  /** The title doesn't fit beside the field (a large text size): the field has its own row under the title. */
  stacked: boolean;
  onRowWidth: (width: number) => void;
  /** The title's measure (`useTitleFit`), laid out unseen in the row. */
  measure: ReactNode;
  /** The field alone on its row, under a large title that stays (`SearchUnderTitle`). */
  titleless?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const reduced = useReducedMotion();
  const input = useRef<TextInputInstance>(null);
  const [open, setOpen] = useState(false);
  const [rowWidth, setRowWidth] = useState(0);
  const [cancelWidth, setCancelWidth] = useState(64);
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = reduced
      ? withTiming(open ? 1 : 0, { duration: 0 })
      : withSpring(open ? 1 : 0, { mass: 1, damping: 24, stiffness: 300 });
  }, [open, reduced, progress]);
  const full = Math.max(SEARCH_W, rowWidth - 2 * PAGE_X - cancelWidth - CANCEL_GAP);
  // Stacked, the field starts at the row's whole width and only makes room for "Cancelar".
  const start = stacked ? Math.max(SEARCH_W, rowWidth - 2 * PAGE_X) : SEARCH_W;
  // Both keys every time: an animated style keeps a key it stops returning, and a `right` left over from beside the
  // title shifted the stacked field off the page's side.
  const fieldStyle = useAnimatedStyle(() => ({
    width: start + progress.value * (full - start),
    right: stacked ? 0 : PAGE_X + progress.value * (cancelWidth + CANCEL_GAP),
  }));
  // Beside the title the field grows over it, so the title fades; stacked, the title stays.
  const titleStyle = useAnimatedStyle(() => ({ opacity: stacked ? 1 : 1 - progress.value }));
  const cancelStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateX: (1 - progress.value) * 16 }],
  }));
  const cancel = () => {
    find.onQuery("");
    input.current?.blur();
    setOpen(false);
  };
  const lime = scheme === "dark" ? "#F59E0B" : ink.green;
  return (
    <View>
      <View
        style={[styles.titleRow, stacked ? styles.titleStacked : null, titleless ? styles.titlelessRow : null]}
        onLayout={(e) => {
          setRowWidth(e.nativeEvent.layout.width);
          onRowWidth(e.nativeEvent.layout.width);
        }}
      >
        {measure}
        {titleless ? (
          children
        ) : (
          <Animated.View
            pointerEvents={open && !stacked ? "none" : "auto"}
            style={[styles.titleWords, stacked ? null : { marginRight: SEARCH_W + CANCEL_GAP }, titleStyle]}
          >
            {children}
          </Animated.View>
        )}
        <Animated.View
          style={[
            styles.search,
            stacked ? styles.searchUnder : styles.searchOver,
            well,
            open ? focusRim(scheme) : null,
            fieldStyle,
          ]}
        >
          <Icon name="search" size={14} color={ink.ink3} />
          <TextInput
            ref={input}
            value={find.query}
            onChangeText={find.onQuery}
            onFocus={() => setOpen(true)}
            placeholder={t("mobile.vidro.search")}
            placeholderTextColor={ink.ink3}
            accessibilityRole="search"
            accessibilityLabel={t("mobile.vidro.search")}
            returnKeyType="search"
            autoCorrect={false}
            autoCapitalize="none"
            clearButtonMode="while-editing"
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            keyboardAppearance={scheme}
            selectionColor={lime}
            cursorColor={lime}
            style={[styles.searchText, styles.searchInput, { color: ink.ink }]}
          />
        </Animated.View>
        <Animated.View
          pointerEvents={open ? "auto" : "none"}
          style={[
            styles.cancel,
            stacked ? styles.cancelUnder : null,
            titleless ? styles.cancelTitleless : null,
            cancelStyle,
          ]}
        >
          <Pressable onPress={cancel} accessibilityRole="button" hitSlop={8}>
            <RNText
              onLayout={(e) => setCancelWidth(Math.ceil(e.nativeEvent.layout.width))}
              maxFontSizeMultiplier={CHROME_MAX_SCALE}
              style={[styles.cancelText, { color: ink.ink2 }]}
            >
              {t("mobile.common.cancel")}
            </RNText>
          </Pressable>
        </Animated.View>
      </View>
      {find.query.trim() && find.chips ? <View style={styles.chips}>{find.chips}</View> : null}
    </View>
  );
}

/**
 * A large page's search where the tab bar has no round search (Android, an iPhone before iOS 26, the web): a field of
 * its own under the title, the row's whole width, "Cancelar" coming in at its end once focused, as the system's search
 * bar sits under a large title. The top bar stays the same on every phone, the bell and the face, and the workspace's
 * name keeps its room (four round buttons cut it to "Estúdio …" on a 375 wide phone).
 */
function SearchUnderTitle({ find }: { find: TabSearch }) {
  const { scheme } = useTheme();
  const wellLook = glassLook(scheme, "well");
  const well = { ...wellLook.rim, borderWidth: wellLook.rimWidth, backgroundColor: wellLook.solid };
  return (
    <SearchInPlace find={find} well={well} stacked titleless onRowWidth={noRowWidth} measure={null}>
      {null}
    </SearchInPlace>
  );
}

const noRowWidth = () => {};

/**
 * The small search field of the redesign (rule 5) as a real input, for a screen that searches in place (Memória):
 * the same 148 × 32 well as the tabs' field beside the small title.
 */
export function SmallSearchField({
  value,
  onChangeText,
  placeholder,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
}) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const wellLook = glassLook(scheme, "well");
  return (
    <View style={[styles.search, { ...wellLook.rim, borderWidth: wellLook.rimWidth, backgroundColor: wellLook.solid }]}>
      <Icon name="search" size={14} color={ink.ink3} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={ink.ink3}
        accessibilityLabel={placeholder}
        returnKeyType="search"
        clearButtonMode="while-editing"
        autoCorrect={false}
        maxFontSizeMultiplier={CHROME_MAX_SCALE}
        keyboardAppearance={scheme}
        selectionColor={scheme === "dark" ? "#F59E0B" : ink.green}
        style={[styles.searchText, styles.searchInput, { color: ink.ink }]}
      />
    </View>
  );
}

/** The scroll position of a tab root, for its top bar's glass. */
export function useTabScroll() {
  const y = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    // Never throws: a scroll handler runs straight from the native event, where an exception closes the app
    // (`ui-thread-errors.ts`). A finite number only: a scroll view hands a `NaN` offset for a frame as it settles, and
    // this `y` reaches the pull's Skia paths and transforms (the crash of TestFlight build 57, ADR 0104).
    try {
      const offset = e?.contentOffset?.y;
      y.value = typeof offset === "number" && Number.isFinite(offset) ? offset : 0;
    } catch (error) {
      uiThreadCaught("scroll:TabScreen", error);
    }
  });
  return { y, onScroll };
}

export interface TabScreenProps {
  title: string;
  /**
   * The owner's pass of 4 December 2026 (Conversas): the large title, the search a round glass button in the top bar
   * that opens the field in the title's place, and no carbon behind the top.
   */
  large?: boolean;
  actions?: HeaderAction[];
  /** No search field beside the title. */
  noSearch?: boolean;
  /** The page's own search, in place (`TabSearch`); without it the field opens the workspace's search. */
  find?: TabSearch;
  /** Above the title, scrolling with it (e.g. Conversas' compact daily summary bar). */
  above?: ReactNode;
  /** Render prop receiving the scroll `y` shared value so UI-thread hero overscroll avoids extra scroll handlers. */
  aboveWithScroll?: (y: SharedValue<number>) => ReactNode;
  /** Suppress `PullDoug` when an above hero drives Doug's own overscroll reaction. */
  hidePullDoug?: boolean;
  /** Between the title and the content, scrolling with it (filters, chips). */
  below?: ReactNode;
  children?: ReactNode;
  refreshControl?: ReactElement<RefreshControlProps>;
  onScrollBeginDrag?: () => void;
  /** The list scrolls sideways inside (the widgets): no paging by the parent. */
  scrollEnabled?: boolean;
  /** Kept from the old tab roots' props (`useTabHeader`, `LargeTitleScreen`), with nothing to draw here. */
  brand?: boolean;
  grouped?: boolean;
  pullMark?: ReactNode;
  bare?: boolean;
}

/**
 * A tab root of the redesign: the stage, the fixed top bar, the small title and search, then the content, scrolling
 * under the top bar and clear of the system's tab bar. Agents inside stop moving while the tab is not on show.
 */
export function TabScreen({
  title,
  actions,
  noSearch,
  find,
  above,
  aboveWithScroll,
  hidePullDoug = false,
  below,
  children,
  refreshControl,
  onScrollBeginDrag,
  scrollEnabled = true,
  large = false,
}: TabScreenProps) {
  const safe = useSafeAreaInsets();
  const focused = useIsFocused();
  const foot = useContext(TabFoot);
  const { y, onScroll } = useTabScroll();
  // Pull to refresh with the Doug (docs/adr/doug-0060-animations.md): he rises in the gap under the top bar.
  const pull = useDougRefresh(refreshControl);
  // A press on the tab already on show takes its list back to the top, as the system's bar did.
  const list = useRef<Animated.ScrollView>(null);
  useScrollToTop(list);
  const route = usePathname();
  const search = find ? observeSearch(find, route) : null;
  // A large page (Conversas) searches from the tab bar's round button on iOS 26 (`noSearch`), else from a field under
  // its title (`SearchUnderTitle`): never from the top bar, which keeps the bell, the face and the name's room.
  const underSearch = large && search && !noSearch ? search : null;
  const headerH = tabHeaderHeight(safe.top);
  const hasSearchTab = searchTabShown(liquidHere, PLACES.length);
  const underBarGlow = tabBarUnderGlowLayout(Platform.OS, Platform.Version, hasSearchTab);
  const headIn = useEntranceStyle(0, focused);
  const bodyIn = useEntranceStyle(1, focused);
  return (
    <View style={styles.screen}>
      <Stage />
      <LivePause paused={!focused}>
        <Animated.ScrollView
          ref={list}
          onScroll={onScroll}
          onScrollBeginDrag={() => {
            onScrollBeginDrag?.();
            if (!pull.refreshing) recordAction("TabScreen", "pull", route);
          }}
          scrollEventThrottle={16}
          scrollEnabled={scrollEnabled}
          refreshControl={pull.refreshControl}
          contentInsetAdjustmentBehavior="never"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingTop: headerH,
            paddingBottom: tabRootEnd(Platform.OS, safe.bottom) + (foot?.height ?? 0),
          }}
        >
          {/* The app opening and a workspace switch bring the page in, its title first, then its content (light
              motion, docs/adr/doug-0147-mobile-stability-first.md, addendum 2026-12-07). */}
          <Animated.View style={headIn}>
            {above}
            {aboveWithScroll?.(y)}
            <TitleRow
              title={title}
              large={large}
              {...(actions ? { actions } : {})}
              {...(search && !large ? { find: search.find } : {})}
              search={!noSearch && !large}
            />
            {underSearch ? <SearchUnderTitle find={underSearch.find} /> : null}
            {below}
          </Animated.View>
          {/* The page's own content, guarded: one of its blocks breaking shows a small "Tentar de novo" in place,
              never the top bar, the tab bar or the other tabs (§0104's addendum). */}
          <Animated.View style={bodyIn}>
            <SectionErrorBoundary component="TabScreenContent" screen={route} onReset={search?.close}>
              {children}
            </SectionErrorBoundary>
          </Animated.View>
        </Animated.ScrollView>
      </LivePause>
      {/* Subtle travelling green line + halo on the screen background strictly behind the floating native bar (iOS 26+
          Liquid Glass / web); omitted on Android and iOS < 26 where the native bar is docked/opaque. */}
      {underBarGlow ? (
        <BottomEdgeGlow
          insetFraction={underBarGlow.insetFraction}
          paused={!focused}
          style={[
            styles.underBarGlow,
            { bottom: underBarGlow.bottom, left: underBarGlow.leftInset, right: underBarGlow.rightInset },
          ]}
        />
      ) : null}
      {/* Silent when it breaks: an ornament failing must never cost the screen its scroll. */}
      {refreshControl && !hidePullDoug ? (
        <SectionErrorBoundary component="PullDoug" screen={route} silent>
          <PullDoug y={y} top={headerH} refreshing={pull.refreshing} done={pull.done} />
        </SectionErrorBoundary>
      ) : null}
      <TabTop y={y} paused={!focused} />
      {foot?.node}
    </View>
  );
}

/**
 * The page's own search (`TabSearch`), recorded as it opens and closes: which screen the person searched on, never
 * what they looked for (`breadcrumbs.ts`).
 */
function observeSearch(find: TabSearch, route: string) {
  return {
    find: {
      ...find,
      onQuery: (query: string) => {
        if (Boolean(query.trim()) !== Boolean(find.query.trim()))
          recordAction("TabSearch", query.trim() ? "search_open" : "search_close", route);
        find.onQuery(query);
      },
    },
    close: () => recordAction("TabSearch", "search_close", route),
  };
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  underBarGlow: { position: "absolute" },
  top: { position: "absolute", left: 0, right: 0, top: 0 },
  statusBannerSlot: { position: "absolute", left: 0, right: 0, overflow: "hidden" },
  hair: { position: "absolute", left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth },
  row: { height: TOP_ROW, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: PAGE_X },
  brand: { flexShrink: 1, fontFamily: DB_FONTES.titulo800, fontSize: 18, lineHeight: 22, letterSpacing: -0.36 },
  switcherPress: { flexShrink: 1, minWidth: 0 },
  switcher: { flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0 },
  initials: { fontFamily: DB_FONTES.titulo700, fontSize: 14 },
  right: { marginLeft: "auto", flexDirection: "row", alignItems: "center", gap: 8 },
  round: { width: ROUND, height: ROUND, borderRadius: ROUND / 2 },
  roundFace: { width: ROUND, height: ROUND, borderRadius: ROUND / 2, alignItems: "center", justifyContent: "center" },
  // The count on the button's top right corner, a little past its edge, as the system draws a bar item's badge.
  badge: { position: "absolute", top: -4, right: -6 },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: PAGE_X,
    paddingTop: 14,
    paddingBottom: 10,
  },
  title: { flexShrink: 1, fontFamily: DB_FONTES.titulo800, fontSize: 22, lineHeight: 28, letterSpacing: -0.66 },
  // Compact large title so the pinned Doug card and list stay comfortably above the fold.
  largeRow: { paddingHorizontal: PAGE_X, paddingTop: 10, paddingBottom: 8 },
  largeTitle: { fontFamily: DB_FONTES.titulo800, fontSize: 23, lineHeight: 28, letterSpacing: -0.55 },
  // The title over the search field, when they don't fit side by side (`useTitleFit`): 8 between them.
  titleStacked: { flexDirection: "column", alignItems: "stretch", gap: 8 },
  // A titleless page's row: the field 8 under the top bar and 8 over what follows.
  titlelessRow: { paddingTop: 8, paddingBottom: 8 },
  // Where the title is measured on one line: far wider than any screen, never seen.
  measure: { position: "absolute", left: 0, top: 0, width: 4000, flexDirection: "row", opacity: 0 },
  action: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  search: {
    marginLeft: "auto",
    width: 148,
    height: 32,
    borderRadius: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 13,
  },
  // Over the row's right end, grown by `SearchInPlace` (its `right` and `width` animated).
  // The row's 14 on top, the 32 well centered on the 32 of the title's line.
  searchOver: { position: "absolute", top: 14, marginLeft: 0 },
  // Stacked: the field in the row's flow under the title, from its start.
  searchUnder: { marginLeft: 0, alignSelf: "flex-start" },
  // The pushed search's pill, stacked: the row's whole width.
  searchStacked: { marginLeft: 0, width: "100%" },
  titleWords: { flex: 1, minWidth: 0, minHeight: 32, flexDirection: "row", alignItems: "center", gap: 10 },
  cancel: { position: "absolute", right: PAGE_X, top: 14, height: 32, justifyContent: "center" },
  // Stacked: beside the field on its own row, the row's 10 from the bottom.
  cancelUnder: { top: undefined, bottom: 10 },
  cancelTitleless: { bottom: 8 },
  cancelText: { fontFamily: DB_FONTES.texto500, fontSize: 14, lineHeight: 20 },
  chips: { paddingBottom: 8 },
  // `minWidth: 0`: a field's own width never squeezes the magnifier beside it out of the pill.
  searchText: { flex: 1, minWidth: 0, fontFamily: DB_FONTES.texto400, fontSize: 12.5 },
  // The field's own look is the pill's: no focus outline of the web's over it.
  searchInput: {
    paddingVertical: 0,
    height: 30,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
});
