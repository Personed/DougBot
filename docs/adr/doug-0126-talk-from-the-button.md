# doug-0126: Talk to an agent from the phone's own buttons

Status: accepted. This instance's own. 2026-12-03. Builds on ADR 0035 (the phone app), 0100 (voice messages),
doug-0006 (live voice) and doug-0021 (the lock screen). Android's buttons: doug-0127.

## Context

A person wants to press one button on the iPhone (the Action Button, a lock screen button, a widget, Siri) and be
talking to their agent. A shortcut that only opens the app is the usual disappointment. The button must start the
voice, or say exactly why it can't.

## Decision

### 1. One press, one path

`talos://talk?org=&agent=&mode=voice|dictate` (every part optional) and the system's own intents both become a press
(`features/shortcuts/pending.ts`), answered by one screen, `/talk` (`TalkScreen`): it opens the right account and
workspace, checks what is in the way, and goes to the agent's conversation already talking (`callAgent` with `stay`)
or recording (`dictation-request.ts`, the microphone's hands-free take). With nothing named, the choice in Você ›
Atalhos decides: on or off, voice or dictation, which agent (none: the right hand of the open workspace).

Each obstacle has its own words and its way out: signed out (said at once, the press waits ten minutes for the
sign-in), shortcuts off, workspace or agent gone, no right to talk to it, voice off (dictate, write, or turn it on),
voice messages off, microphone blocked (it goes on by itself on the way back from Settings), no answer, a call that
failed (retry or dictate from its bar).

### 2. A link alone never turns the microphone on

Any site can open `talos://talk`. A press is trusted only when it came from a system intent (which leaves it in the
app's own storage, not in a URL), from a link with a proof this phone made (`k`, checked by `TalkEntry.consume`), or
from a tap inside the app. Any other press shows the agent's name and a button, the microphone off. On iOS the proof
is a random key kept in the app group, read only by the app and its widget, and removed on signing out of every
account. On Android it is used once. Websites (`https://…/talk`) are no press at all.

### 3. The intents live in the app's own target

Apple extracts App Intents' metadata from the app's binary, and a static pod's is left out. So
`plugins/with-talk-shortcuts.js` puts `DougTalkIntent`, `DougDictateIntent` and `DougTalkShortcuts` (Siri, Shortcuts,
Spotlight, Action Button) in the app's target, with or without the widget extension. The module `modules/talk-entry`
(`TalkEntry`) hands the press to JavaScript and tells the intents which agents exist (names and ids only).

### 4. The locked phone

Both intents are `openAppWhenRun` (iOS 16.4 on), `supportedModes = .foreground(.immediate)` (iOS 26) and
`authenticationPolicy = .requiresLocalDeviceAuthentication`: from a locked phone the system asks for Face ID or the
passcode, then the conversation starts by itself. The call goes on if the phone is locked again (the app already has
the `audio` background mode).

Talking without unlocking was looked at and left out, on purpose:

- an agent can read and change a company's work, and whoever holds a locked phone would speak as its owner;
- the session is in the keychain, readable only with the phone unlocked;
- `AudioRecordingIntent` (iOS 18) records in the background only while a Live Activity is up, which needs the widget
  extension; without it iOS stops the recording.

### 5. Behind `TALOS_APPLE_TARGETS`

The widget extension (`targets/live-activity`) gets lock screen and home screen widgets for Talk and Dictate, the same
two as controls (iOS 18), and the call's Live Activity with its microphone and end buttons (iOS 17). It shows who, the
state and the time, never what was said. A widget's tap opens the proved link. The home screen widget also shows in
CarPlay on iOS 26, but a tap there can't open an app that has no CarPlay entitlement. In the car, Siri is the way.

### 6. The conversation's voice bar

A call with an agent has its bar over the composer of that conversation (`CallVoiceBar`): who, speaking or listening,
the latest words, stop, microphone, end, with the turns before as bubbles. The bar at the top stays on every other
screen. "Stop" silences the agent's current words on the phone and tells it to stop. The bubbles are the call's
captions, kept only while it lasts. What the agent was asked to do is in the conversation as before.

## What the owner must create at Apple

1. Identifiers: `app.talos.live` and `app.talos.notice` (App IDs of the app's team), both with App Groups and the
   existing group `group.app.talos`. Then build with `TALOS_APPLE_TARGETS=1`.
2. Nothing for the Action Button, Siri, Shortcuts and Spotlight.
3. An app of our own in CarPlay: request a CarPlay entitlement at developer.apple.com/carplay, in the category Apple
   offers for voice-based conversational apps. Approval is Apple's, and the CarPlay screen is separate work.

## Limits

- Voice on the phone uses GPT-Live. A workspace on the house voice with no GPT-Live key answers
  `live_voice.update_app`: the bar says so and offers to dictate. The house voice's relay is not on the phone yet.
- A person sets the Action Button and the lock screen buttons themselves: iOS lets no app do it.
- The intents stay listed while Atalhos is off. A press then says so and opens Atalhos.
