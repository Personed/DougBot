# doug-0155: Dictation from the iPhone's Action Button, at once

Status: accepted, 2026-12-08. This instance's own. Builds on doug-0126 (talk from the phone's buttons), ADR 0100
(voice messages) and doug-0147 (the phone app keeps still and solid).

## Context

doug-0126 put "Dictate to Agent" on the Action Button, Siri, the Lock Screen and the widgets. Used every day, the
dictation path had gaps that made the button feel slow or broken:

- The press screen (`TalkScreen`) waited for live voice's settings even to dictate, and gave up silently when no call
  was available, though a voice message needs neither.
- Every press asked the server to open the agent's DM (`POST …/dms`) before anything else, even when the phone
  already had that conversation.
- A person past their voice allowance for now (`voice.allowed`) found out only inside the conversation, as a toast.
- Pressing the button again while it recorded did nothing: the conversation was already recording, so the second
  request was dropped.
- On iOS 18 the controls were fixed to the choice in Atalhos, the main app's App Group entitlement came only from
  another plugin, and the store builds (EAS `preview` and `production`) left the widget extension out.
- A default "Talk" press in a workspace with voice calls off stopped at "voice is off" when it could have dictated.
- The waiting screen said "Calling {{name}}" while it was about to dictate, and the in-app steps named only the
  Shortcut path, in words that no longer matched what iOS lists.

## Decision

### 1. Dictation waits for what dictation needs, and nothing else

`talkReady` (`apps/mobile/src/features/shortcuts/logic.ts`) makes a dictation press wait only for the agents, the
workspace's voice messages and the person's allowance. A voice press also waits for live voice. `talkPlan` decides the
mode and the first obstacle in one place:

- a voice press where the call can't start (voice off in the workspace, or no call on this phone) dictates instead
  when voice messages are on. The stored default stays "voice": the fallback is the press's, never a changed choice;
- an allowance used up is its own stop (`dictate-limit`) on the press screen, before the conversation opens. The query
  is shared with the conversation's microphone (`useVoiceAllowed`), so the conversation finds it answered.

### 2. The DM the phone already has opens at once

`cachedDm` reads the cached DM list (`keys.dms`) for the agent's conversation. Only a phone without it asks the server.

### 3. The same button pressed again sends

A take recording hands free registers itself (`holdDictation` in `features/voice/dictation-request.ts`) with a way to
send it. `TalkInbox` asks `pressWhileDictating` for every press before opening the press screen:

- a trusted dictation press with nothing named, or naming the same agent, sends the take (`send`), with a success
  haptic that is felt with the phone in a pocket and differs from the light tap of a send on screen;
- one naming another agent sends this take, waits for it to be queued, then starts in that conversation
  (`send-then-start`);
- a voice press, or a link nobody vouches for, leaves the take alone.

The take is sent as a call taking the microphone would end it: whatever holds it, locked or held.

### 4. A cold start shows the dictation, not the splash

With a press waiting, the launch splash leaves as soon as the app is ready, in a 120 ms fade (`curtainExit`,
`CURTAIN.hurryExitMs`), with no minimum time on screen. It adds no animation: the fade is the one doug-0147 already
lets the splash run.

### 5. iOS 18 controls set up per agent

`DougTalkControl` and `DougDictateControl` are `AppIntentControlConfiguration`s over `DougControlAgentIntent`, an
optional agent. Left empty, a control follows the choice in Atalhos; set, it talks or dictates to that agent from
Control Center, the Lock Screen or the Action Button's Controls. They are listed as "Talk to TALOS" and "Dictate to
TALOS" (`control.*` in `DougTalk.xcstrings`), the same names the App Shortcuts now carry, so both Action Button paths
say the same thing. `TalkEntry.configure` reloads the controls (`ControlCenter.shared.reloadAllControls()`) with the
widgets, so a control shows the chosen agent's name.

`plugins/with-talk-shortcuts.js` adds `group.<bundle id>` to the app's own entitlements (`withAppGroup`), which the
intents read and write. `eas.json` sets `TALOS_APPLE_TARGETS=1` for iOS in `preview` and `production`, so TestFlight
and App Store builds carry the controls and widgets. That needs the App IDs doug-0126 lists (`app.talos.live`,
`app.talos.notice`) on the Apple team, as the iOS workflow's default already assumes.

### 6. Words

The press screen says "Dictating to {{name}}" and "Dictate to {{name}}?" for a dictation press, never "Calling". Atalhos
lists the Action Button twice, the control first (iOS 18: Settings, Action Button, Controls, Dictate to TALOS; press
again to send) and then the shortcut (Shortcut, Dictate to TALOS or Talk to TALOS), and Siri's dictation phrase
beside the talk one, in every language the app is in.

## Limits

- A take is sent when the app goes to the background (ADR 0100), so a second press after leaving the app starts a new
  take instead of sending the first.
- A press that arrives while the recorder is still starting goes the usual way: the conversation, already recording,
  keeps that take.
- iOS lets no app bind the Action Button itself: the person picks the control or the shortcut in Settings.
