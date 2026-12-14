# doug-0070: The phone's chrome is the system's

Status: accepted. This instance's own. 2026-11-26. Changes doug-0057 (the glass redesign on the phone), rules 1 and 3,
and doug-0060 (animations), item 6's tab pill. Everything else in both stays.

## Context

The owner finds the phone app beautiful but neither light nor native. Their examples: the tab bar is ours
(`FloatingTabBar`, a blurred glass bar with a pill that slides on a spring), not Apple's, and the conversation's top
bar is ours (`HeaderPill`, a glass pill that measures its words, springs its width, rolls its lines and breathes while
an agent works). The lab's phone app, praised as light, practical and truly native, runs the same Expo SDK and
libraries and leaves all of its chrome to the system: tab and navigation bars, back buttons, bar buttons and their
menus. The owner accepts losing some of the custom design for speed and a native feel, as long as the identity stays:
the colors, the faces and the Doug. The comparison is in `docs/mobile-lab-vs-prod.md`.

## Decision

1. **Tabs are the system's.** The five places (Conversas, Portal, Decisões, Revisão, Ferramentas, in that order and
   with the same routes) are `NativeTabs` (`app/(app)/(tabs)/_layout.tsx`): UITabBarController on iOS, which brings
   Liquid Glass and minimize-on-scroll on iOS 26, and Material bottom navigation on Android. iOS shows SF Symbols
   (`PLACES[].sf`, the selected one its `.fill`); Android our own glyphs (`tabGlyphs.ts`, drawn once with Skia by
   `tabIcons.ts`), so no native module is added. The selected tab is the brand's lime. What waits is a count badge
   (the system's convention) instead of doug-0057's dot; Portal never shows one where the workspace has no portal. The
   old `you` tab stays reachable by address, hidden from the bar. `FloatingTabBar`, `TabPill`, `tabPillX` and the
   fade over the bar are gone.
2. **Tab roots keep their own top, and the system's bottom.** `TabScreen` still draws the workspace switcher, "+", the
   person's face, the small title and search: that is product content and the identity. Its list ends clear of the
   system's bar: on iOS each tab has its own safe area that counts the bar (`tabRootEnd`), on Android the tab already
   ends above it. Its top bar no longer blurs what passes under it: a solid bar in the stage's tone fades in as the
   list scrolls under it (one opacity on the UI thread), where an `expo-blur` view redrew on every frame.
3. **A conversation's bar is the system's.** The bar a conversation scrolls under (`PushedHeader glass`, also the
   portal's card) is drawn by the system: nothing of ours on iOS 26 (Liquid Glass buttons and the scroll edge
   effect), the system's material blur before it (`headerBlurEffect`), and the stage's color, solid, on Android. Our
   `TopBarGlass` (an `expo-blur` view behind the bar) and the second glass layer with its fade inside the conversation
   are gone. Its buttons are native bar buttons from one list (`barActions`: the thread's task, the pencil for a new
   session, "···"), UIBarButtonItems with SF Symbols on iOS and our icon buttons on Android, instead of `ChatTopPill`.
   The back button is the system's.
4. **A still title.** In the bar's title slot, `ChatTitle` shows the face, the name in Manrope and one quiet line in
   green, and keeps clear of the bar's buttons (`chatTitleWidth`: iOS centers it). It does not measure its words,
   spring its width, roll its lines, close to a circle reading up the conversation, or breathe: while an agent works
   the line says so with three still dots and the face keeps its lime ring. A tap and a hold do what the pill's did
   (who or where it is, the conversation switcher). `HeaderPill` is gone; the computer screen's top uses `ChatTitle`.
5. **Flat bubbles, a list that knows its size.** A bubble (a conversation's, WhatsApp's, a voice message's) is its
   solid fill and its rim, without the gradient sheen that was a second native layer on every message (`BubbleSheen`
   is gone). The conversation's list takes a row for 110 points until it has measured one of its kind (`rowType`),
   not 72, and is given the window's size before its first layout (`estimatedListSize`), as the lab's list is, so
   opening a long conversation corrects fewer places.
6. **Bar buttons are native.** A pushed screen's buttons go through `PushedHeader actions` (UIBarButtonItems with SF
   Symbols on iOS), not React views in the bar: the mission's and the routine's "···" now do too. The task's and the
   portal card's keep their own views for now (a word button and a menu that holds its own state).

## Consequences

- iOS 26's tab bar behaviors come back (Liquid Glass, minimize on scroll, the tab's own pop-to-root and scroll to top).
- On iOS 26 a message under the bar reads through the system's scroll edge effect, as in the system's own apps,
  instead of behind our frosted layer (doug-0057 rule 3's "never as words").
- The title is centered on iOS (the system's place for it), not from the left as the redesign drew it.
- The bar no longer looks the same on every platform: it is each platform's.
- Nothing here changes the native build: the tab bar was the system's before doug-0057, and its modules are linked.
- The look is not checked on a device here (no simulator or emulator on the build server): the pull request lists the
  device pass.

## Addendum 2026-11-26: the lab's shape on the phone

The web took the lab's shape (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26), and the phone follows it, under
the same rule (`labShape`: a team's workspace without Modo Dev; Modo Dev and a personal workspace keep what was).

1. **Conversas is one list, as a chat app's** (`features/chats/lab-list.ts`, `lab-menus.tsx`). The Doug first, then
   what the person pinned (their pins, `SidebarView.pins`, the web's), then every conversation by its last message,
   newest on top, agents without one yet at the end by name. Sections only for the person's own categories
   (`SidebarView.folders`, the web's rules in `@talos/client/lib/lab-list`): a row's long press pins it, moves it
   into a category or a new one, or takes it out; a category's "⋯" renames or deletes it; "Nova categoria" ends the
   list. The home widgets and the separate Fixado leave this list.
2. **The conversation's sessions in its header** (docs/adr/doug-0056-conversation-sessions.md, the web's session
   tabs): the title's second line names the session on show, its title or "Nova sessão" for one just started, once
   the conversation has more than one (what an agent does now goes first); "+" in the native bar starts a new session
   in one tap; "···" lists the earlier ones (`SessionsSheet`), each reopened on a tap (`headerSession` in
   `features/chat/sessions-logic.ts`).
3. **Decisions in the conversation, fewer pages.** Decisões' place in the bar is Notificações (the bell,
   `placeLook`): the history, what waits on the person first, and an approval's or a proposal's notice opens its
   conversation at the card (`notificationHref`'s `inConversation`); the decision cards, "Pronto para agendar" and
   the team's ideas leave the page. Ferramentas leaves out Propostas, Quadros and Wiki (`LAB_OUT`) and gains Memória,
   one page of notes (`/notes`, `features/memory/MemoryNotesScreen.tsx`): the wiki's pages and one note per agent with
   what it learned, one search over both, "Nova nota" where the person writes the wiki. Every address still opens.
4. **The web's first run** (docs/adr/doug-0042-onboarding-curto.md, addendum 2026-11-26) replaces the phone's
   onboarding in `OnboardingFlow`: Pessoal or Profissional in one tap (Pessoal makes the workspace at once), the
   company (its name, what it does, its site; no files), an optional ready-made team (`firstRunChoices`: the
   business's first as "Recomendado", else the Doug team whole; "Pular" keeps the Doug alone), the plan where the
   workspace waits for one, "Conecte seu plano." ("Conectar" opens connecting an AI once it lands, "Conectar depois"
   goes on) and, for a company, the people's addresses. It reads the rail with its funnel, as the web, so a workspace
   left on any screen here or there resumes on the same one, and it lands in the conversation with the Doug for
   everyone. The time zone is the phone's, changed in Settings.
5. **Flat surfaces with a silver edge.** The redesign's "static glass" (a gradient fill and a rim of four colors on
   every card, chip, row and control) becomes one light, solid surface and one subtle silver edge
   (`glass-look.ts`'s `solid`, `flat`): white and near white in light, a step over the stage in dark, the lime kept
   for the main action and the pale green for my bubble. `GlassCard` is a single view, and every gradient drawn from a
   look's fill (buttons, filters, segmented controls, grouped lists, the composer, voice, WhatsApp, the portal, the
   computer's dock, calls) is a plain `GlassFill`. The identity stays: the stage, the lime, the Doug and the faces.

## Addendum 2026-12-07: the system's controls inside the screen too

The bar and the tabs were already the system's; what a person touches most inside a conversation was still drawn by
us over the screen: the composer's field, the "+" sheet of attachments, "···", the switches and the segmented
controls. On iOS each of those becomes the system's own control, where one exists, so it scrolls, selects, opens and
closes as every other app on the phone, at the system's speed and with its accessibility.

1. **The composer's field** is SwiftUI's `TextField` (`@expo/ui/swift-ui`, vertical, one to six lines) on iPhones with
   Liquid Glass: `apps/mobile/src/ui/NativeField.ios.tsx` behind the `NativeFieldHandle` the composer already used
   (`set`, `select`, `focus`, `blur`), so mentions, formatting, drafts and dictation keep working. The field's own
   echo of a change the app made is told apart (`onChange(text, echo)`), so typing indicators fire only for the
   person's keys. Older iPhones and Android keep React Native's `TextInput`.
2. **One system glass, the composer's.** Under that field the composer's background is `GlassView` (expo-glass-effect,
   the system's Liquid Glass) instead of our solid surface. docs/adr/doug-0147-mobile-stability-first.md keeps every
   glass of our own solid; this one view is the system's own material on the one surface that always shows, never
   animated by us, and it only appears where `isLiquidGlassAvailable()`. If the suspend watchdog comes back, it is the
   first thing to turn off (`NATIVE_FIELD`).
3. **Menus are the system's** (`apps/mobile/src/ui/SystemMenu.ios.tsx` on `@expo/ui/community/menu`): the composer's
   "+", the attachment strip's "+" and the conversation's "···" (a `HeaderAction.menu`, `headerMenuOf`) open UIMenu
   with SF Symbols (`MENU_SF`), one inline section per group (`menuActions`). What was picked runs once the menu is
   gone (`MENU_GONE_MS`), since a picker presented while it still animated out was taken away with it. A person's DM
   and a thread keep their sheet, which shows more than a list. Android keeps the app's menus.
4. **Switches are `Switch`** on both platforms (the lime when on); **segmented controls** that span the width and
   hold words alone are SwiftUI's segmented `Picker` on iOS (`SegmentedNative.ios.tsx`); one with a count or an icon
   keeps ours.
5. **Android never loads @expo/ui.** Only `*.ios.tsx` files import it (a shared file borrows its types alone), each
   with an Android file of the same name, and `expo.autolinking.android.exclude` leaves the module out of Android's
   build. `apps/mobile/test/features/native-ios.test.ts` holds all of it.
