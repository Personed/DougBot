# doug-0021: The lock screen: a live block's buttons, and an agent's work as a Live Activity

Status: accepted. This instance's own. 2026-11-18. Builds on ADR 0035 (the phone app and its pushes), 0113 (live
blocks), 0152 (the push relay), 0178 (iPhones straight to APNs) and 0084 (agents' status lines).

## Context

The phone's lock screen is where a person sees their day before they open anything. Two things were missing there:

- An agent's card that asks something ("Confirmo a call das 10h com a Aurora?") arrived as a plain notification. To
  answer, the person had to unlock, open the app, find the card and press its button.
- Work sent to an agent ("revisa a Lâmina 21") left no trace once the app was closed: the person couldn't see whether it
  was still going, waiting on them, or done, without opening the conversation.

Agents' cards are live blocks (ADR 0113); their buttons are the block's `actions` part. Another change makes the
morning brief and the per-sector cards live blocks too, with every card's buttons in that same part, so the mapping
below covers them without knowing what they say.

## Decision

### 1. A live block's buttons on the notification

A push about a message (`agent_reply`, `dm`, `mention`, `thread_reply`) whose block has an `actions` part carries the
block's first two buttons that do something without opening a screen (`set`, `draw`, `say`, or a server action `act`
not done yet, docs/adr/doug-0020-doug-sector-cards.md §4), then "Abrir". The mapping from a block to the
notification's buttons is one function, `notificationButtonsOf` (`packages/engine/src/push-actions.ts`): the first
`actions` part, as the block shows now (a button hidden by its `when` is no button), depth first through rows and cards.

- **Ids, not words, in the data.** The push's data gets `blockId` and `blockVersion` (ids, as ADR 0035 §4 asks); each
  button's id is `block:<its key in the block>`, or `act:<its action>` for a button with a server action; "Abrir" is
  `open`.
- **Words beside the data.** The buttons' words come in the push's own `actions` field, under a category named for those
  words (`doug.block.<hash>`): the same words make the same category.
- **iPhone.** An alert with buttons is `mutable-content`: the app's notification service extension
  (`apps/mobile/targets/notification-service`) registers the category from `actions` before the notification shows.
  A block's button asks for the phone unlocked first (`authenticationRequired`) and leaves the app closed; "Abrir"
  opens it. The extension keeps at most 24 block categories; the app's own (a device's buttons) stay.
- **Android.** The push is a data message with `categoryId` and `actions`. A category already registered shows its
  buttons at once; a new one is registered by the app's background task (expo-task-manager), which shows the
  notification again with them when it finds it shown without (never twice).
- **The relay.** The push relay (ADR 0152) passes the category, not the words: through it an iPhone shows the
  notification without the block's buttons. That is on purpose: the relay forwards ids and the visible text only.

### 2. A press runs on the server as a tap would

`POST /api/app/organizations/{orgId}/blocks/{artifactId}/press` with the version and the button's key runs the button
as the block shows it now, as the person, through the calls a tap in the block makes: `setBlockState`, `drawBlock`,
`replyToBlock`. The same checks hold: the person sees the conversation and may post there. A press may reach the app
twice (the response listener, then a later launch), so its `clientId` (`p:<notification>:<key>`) makes the message
once, as any resend.

A button with a server action (`act`) is not pressed there: `…/press` refuses it. Its press calls the action's own
endpoint, `POST /api/app/organizations/{orgId}/blocks/{artifactId}/acts/{act}` (`runBlockAct`, doug-0020 §4), as the
app's tap does: only the person the card is for, who may post where it is, and once (a second press is
`409 block_act.done`, which the phone takes as done). Once done, the button leaves the notifications that follow.

The app sends it with the session it already has, before any screen: `startPushButtons` runs at launch (an iPhone
starts the app in the background for a button that doesn't open it; Android's background task gets the press). A
press that fails (offline, signed out, the block changed) leaves the notification where it was, to press again or open.
A press of a block's button never opens a screen.

### 3. An agent's work as a Live Activity

When a person sends work to an agent from the phone (a DM with an agent, or a message that mentions one; not one steered
into work already going, nor a GIF alone), the app asks the server for the run that message started
(`GET …/live-activities/start`) and, when there is one, starts a Live Activity: the agent's face (the identity's bot,
drawn by the app and left in the app group it already shares with its share extension), "ROSA · Lâmina 21" (the agent's
name, then the task's title or the first words of what was asked), a line and a progress bar. Its push token goes to the
server (`PUT …/live-activities`).

The server keeps one row per activity (`live_activities`, made at boot by `EXTRA_COLUMNS` in `packages/db/src/client.ts`, outside the numbered migrations). A worker tick every 5 seconds
(`syncLiveActivities`) reads each open activity's run as `runs.ts` has it and sends only what changed:

- `queued` (or held by its computer or plan): "você está esperando · na fila".
- `running`: "você está esperando · começando / trabalhando nisso / falta pouco", the bar from its model calls (it
  climbs fast, then slowly, and never reaches the end alone).
- `waiting_approval`, or `waiting_input` on the person: "esperando você", the bar amber, sent at priority 10.
- `done`, `failed`, `canceled`: an end push with the last words; it leaves at once after a quick answer (under 30 s),
  else after four minutes.

Updates go at priority 5 with a stale date 15 minutes out; ends and waits on the person at 10. An activity Apple says is
gone, one ended on the phone (the app says so), or one past Apple's eight hours is sent no more. The words are rendered
on the server in the phone's language, as push texts are (ADR 0035).

### 4. Only straight to Apple

Live Activities go only with the server's own APNs key (`APNS_KEY`, ADR 0178), through the same HTTP/2 connection and
provider token as its alerts (`apns-push-type: liveactivity`, topic `<bundle id>.push-type.liveactivity`). Through the
push relay, or with iPhone pushes off, there is no sender: `…/start` answers `available: false`, the app starts none,
and a token is refused (409 `live_activities_off`). Nothing about a run passes through the relay.

### 5. The extensions

Both extensions are added at `expo prebuild` by `@bacons/apple-targets` from `apps/mobile/targets/*`: `DougLive`
(a widget extension with ActivityKit, `<bundle>.live`) and `DougNotice` (a notification service extension,
`<bundle>.notice`). They are signed with the app's team (`ios.appleTeamId` from `APPLE_TEAM_ID`) and listed for EAS's
credentials beside the share extension, named apart from the app (two targets of one name made EAS sign the app with an
extension's profile). The app starts activities through a local Expo module (`apps/mobile/modules/live-activity`); the
activity's attributes are one Swift file kept in both places, and its content state matches the server's `LiveState`
field for field (a test holds both).

## Consequences

- A morning brief or a sector card can be answered from the lock screen, with the same permission checks as in the app.
- Work sent to an agent stays visible while the app is closed, and tells the person when it waits on them.
- A new iOS build is needed for either (the extensions, the module, the Info.plist key); older builds get the same pushes
  as before, with the block's ids they ignore.
- On a server that sends through the push relay, iPhones get neither the block's buttons nor Live Activities.
- An iPhone can't run a button with the app force-quit if the system won't start it in the background; the press then
  waits for the next launch, which sends it once (its `clientId`).

## Addendum 2026-12-04: one activity per workspace, updated by the app, in our own look

The first version followed one run per activity and only the server updated it, through APNs with its own key. No
server of ours has that key, so no activity ever started (`…/start` answered `available: false` and the app stopped
there), and a person sending work to three agents would have had three cards. The owner asked for the lock screen and
the Dynamic Island in the next iPhone build, in a look of our own: one activity that sums up several agents, the app
keeping it up to date itself, and the server's pushes only for while the app is closed.

### What it follows

One activity per person and workspace: their own work there since it started (`since`), every non-background run
their messages started (a run canceled before it started, or done without a reply, is no work to show). The one in
front is what matters most: waiting on the person (an approval, a question, a secret, their help in the browser, a
connection), then at work (also while it waits on a colleague's answer, `ask_agent`), then in line (its computer, its
plan, its AI); the newest of a kind. Once nothing is open, the last to end. The others show as faces, at most three,
and a count. All of it is `liveSummary` in `packages/engine/src/live-activities.ts`; the app never words it.

### What it shows

Only what the server has: the agent's name and role; its own line (`set_status`, when that run wrote it) or what was
asked; the steps of its plan when its computer brain keeps one (`run-plan.ts`: "3 de 4 · legendas", segments and the
island's ring), never an estimate, so a run without a plan shows its time instead; the question it asked
(`ask_user`, in the language's quotes) with its choices as buttons when they fit one row (at most three, short); the
approval's title (an approval is never decided from the lock screen: a tap opens it); and, once done, what it delivered
(`runProof`'s labels, three and "+N"). The words come in the phone's language (`liveWorking`… in the push strings),
including what it says once out of date (`stale`).

The look is the app's: dark glass (light glass in the light theme) with the green glow under it that the app's bars
have, the agent's face drawn by the app from the avatar kit in the kit's own state for the moment (working, asking,
done), "TALOS · <workspace>" in small mono capitals, the line in green at work, amber waiting on the person, ✓ when
done, the time in mono counting by itself. The Dynamic Island: the face (stacked faces with several) and, on the right,
the plan's ring, the time, the count with several, or how it ended; expanded, the card with its bar. The call's
activity takes the same look: the face, "Falando…" in green, the time, a green wave of the state and its two buttons.
Faces are files in the app group, `<agentId>-<look>-<dark|light>.png`, drawn once a launch (and again when a look
changes), the ones no activity used for a month removed.

### Who updates it

- **The app, always.** It starts the activity whether or not the server pushes, and keeps it up to date itself
  (`apps/mobile/src/features/live-activity/follow.ts`) from `GET …/live-activities/state?since=`: on every change its
  socket tells (debounced), every 10 seconds while it is open, and every 3 seconds for the 25 seconds iOS lends it once
  it goes to the background (a background task). An update the app makes goes out of date 5 minutes later where nothing
  else will update it (15 where the server pushes): the card then says to open the app instead of showing a state that
  may be old. When the app comes back, it reads every activity again, ends the ones whose work is over and answers what
  was pressed meanwhile.
- **The server, while the app is closed** (only with its own APNs key, §4). The app registers each activity's token
  with its `since`, and says whether it shows the activity itself (`POST /push/live-activities/presence`): true on
  registering and every minute while open (it lapses after two minutes, so an app killed in the foreground doesn't
  silence the server), false when it goes to the background. The server pushes nothing but the end
  while the app shows it; its first push afterwards repeats the whole state at priority 5. A tick every 5 seconds sends
  at most one update per activity, only what changed, and the unchanged state again every 10 minutes so its stale date
  moves on. Priority 10, which Apple budgets, only for a new wait on the person and the end.
- **The end.** Nothing open: the end with the last state, staying an hour (the proof of what was done), at once when it
  was over in half a minute or the person stopped it. Apple's eight hours end it too.

### Answering from the lock screen

A question's buttons are `DougAnswerIntent` (a `LiveActivityIntent`, iOS 17), compiled into the app too
(`plugins/with-talk-shortcuts.js`), so the system runs it in the app's process: it queues the press in the app group's
defaults, tells the app's module, and waits up to 25 seconds for the JavaScript to answer the question with the session
it has (`POST …/questions/{id}/answer`, the card's own call) and say so. The intent asks for the phone's owner first
(`requiresAuthentication`, Face ID on the lock screen, the app stays closed), as a notification's buttons do (§1): the
session is readable only with the phone unlocked, and whoever holds a locked phone must not answer as its owner.

### What it still needs

- The widget extension ships only with `TALOS_APPLE_TARGETS=1` on the build (Xcode Cloud's environment, the iOS
  workflow's or EAS's), with `app.talos.live` and `app.talos.notice` on the Apple team (doug-0126 §5).
- Updates with the app closed need `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_APP_IDS` on the server (and
  `PUSH_SENDER` `auto` or `direct`). Without them every activity still starts, follows the work while the app runs and
  for its half minute in the background, and then says it is out of date until the app opens again.
- No build ever shipped the first version's widget, so its content state was replaced, not extended.
