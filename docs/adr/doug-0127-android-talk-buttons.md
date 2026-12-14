# ADR doug-0127: Talking to an agent from Android's own buttons

- Status: accepted
- Date: 2026-12-03

The Android side of "Falar com o agente" (doug-0126 has the link, the talk screen and the choices, shared with iPhone).

## Context

People asked to start a voice call or a dictation from the phone itself: a shortcut, a tile, a widget, a side key. The
app's link (`talos://talk`) can be opened by any website or app, and on Android an activity the side key can open can
be opened by any app too. Neither may turn the microphone on.

## Decision

`apps/mobile/modules/talk-entry/android` with the config plugin `plugins/with-talk-entry.js`. No new permission.

**Two kinds of door.**

- The app's own: the shortcuts (Talk, Dictate), the Quick Settings tile and the widget. They open `TalkActivity`, which
  is not exported. It makes a one-use code (128 random bits, a minute, kept only in memory) and opens
  `talos://talk?mode=…&k=<code>`. The app's JS spends the code (`TalkEntry.consume`) and only then starts by itself.
- The ones any app can open: a second entry in the app list (Samsung's side key opens an app, not a shortcut) and the
  phone's assistant (`ASSIST`, `VOICE_COMMAND`). They open the talk screen with no code, and it waits for a tap. Android
  gives no reliable way to know which app asked. Both are off until the person turns them on in Shortcuts, so nobody
  gets a second icon or an assistant chooser they didn't ask for.

The second entry has a negative priority, so it never becomes the app's own entry for notifications
(`getLaunchIntentForPackage`).

**Locked phone.** The phone is unlocked first. Only a screen saying "Unlock to talk" may show over the lock screen
(`setShowWhenLocked` on the door, never on the app's window). Talking while locked was refused: a spoken answer can read
out mail and messages to whoever holds the phone. A press left waiting over 30 seconds is dropped, so a later unlock
never starts the microphone.

**Assistant.** A full `VoiceInteractionService` would prove who pressed the key, but needs a speech recognizer offered
to the whole system. The activity needs nothing more and asks for no Play declaration we don't already make.

**Nothing is stored.** The buttons show no agent's name and the link carries no workspace or agent: the choice in
Shortcuts decides when the button is pressed. Signed out, no microphone, voice off and agent gone are the shared talk
screen's (doug-0126).

## Consequences

On Samsung's side key and as assistant, one extra tap. "Modes and Routines" and launchers that start app shortcuts go
through the first kind of door and start by themselves.
