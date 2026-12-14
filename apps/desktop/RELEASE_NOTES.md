# TALOS desktop: release notes

What the app shows under "What's new in <version>" (Preferences › Updates) and the GitHub Release's notes. The
Desktop workflow (`.github/workflows/desktop.yml`) reads them when it cuts a release, in this order:

1. The run's `notes` input, if typed (one note per line; in the web form, `\n` between notes).
2. This file's section for the version being released: the lines under `## <version>` until the next heading.
3. The commit subjects since the last release.

Write the section before starting the workflow with `release = current`, in the words a person reads in the app:
one short line per change, starting with `- `. A `min-version: x.y.z` line makes older versions update first
(`apps/server/src/routes/desktop.ts`).

## 0.8.43

- Windows: holding right Alt keeps the green pointer visible while TALOS reads the app underneath. Mark an area before letting go, then use Tab to change agents.
- Shift-drag to mark a first area and drag again to ask about both. The selection stays in TALOS instead of clicking the app behind it.

## 0.8.42

- With TALOS running in the background, hold right Option on Mac or right Alt on Windows to point at another app. You can also press Alt+Shift+Space.
- Mark one or more areas, choose an agent and ask a question without switching windows.

## 0.8.17

- Preferences, the menu bar popover and the first run look like the site: plain sheets, a quieter page.
- About TALOS is a small note at the end of Updates.
- Windows: no more PowerShell or console windows popping up while agents work.
- Mac: the app no longer closes by itself when a window is out of place.
- AI accounts show once each: no more duplicates after connecting one.
- Updates install by themselves at night, for everyone (you can turn it off in Updates).
- Agents can use this computer's internet: a switch in Preferences › This Mac.

## 0.8.18

- Opening the app is smooth: the cover hands over to the workspace's own layout, and nothing jumps into place.
- Agents' faces are alive, like the avatar kit: thinking, working, asking and done show on their face in the chat.
- The notch on a MacBook shows an agent's reply, and you can answer or open the chat right there.
- AI accounts say which account they are (the email you signed in with), and an agent out of AI switches in one click.
- Lighter pages: the first screen loads about 70% less code, with the app's frame while it loads.
- The conversation's background is solid: no more bands or grain behind the messages.
- A smaller unread badge on the faces in the conversation list.
- Motion is quicker and smoother across the app, and respects Reduce Motion.

## 0.8.25

- Faster startup and navigation across login, home, and channels.
- Faster routines and agent replies with parallel context loading and lighter tool lists.
- File previews fall back cleanly to a clickable file row if loading stalls, and group channels always keep their `#` avatar.
- Visual polish fixes for focus rings, icons, Drive folders, and settings layout.

## 0.8.24

- Visual polish: tactile buttons, smoother search bar hover, and animated Drive folders.
- Creative studio blocks in chat: interactive cards for campaigns, carousels, calendars, and video previews.
- Faster agent browsing: pages open sooner and wait for live content before reading prices and answers.
- Workspace governance controls: pause agents or turn on safety guardrails anytime from Settings (all off by default).
- Cleaner updates: self-hosted servers no longer show false update banners, plus reliability fixes across the app.

## 0.8.23

- First screen: use your own server, or install yours for free. Signing in to talos.app is a small link for those who already have an account.

## 0.8.22

- Mac: the offer to move TALOS into Applications reaches the Mac (0.8.21 went out for Windows and Linux only).

## 0.8.21

- Mac: if TALOS runs from outside the Applications folder, where macOS won't let it update itself, it offers to move there and opens again by itself.
- An app from before 0.8.20 is told the version its updater installs, not one it can't reach.

## 0.8.20

- Mac: the downloaded installer opens with no warning from macOS, and its window shows the team.
- Mac: dictating a message asks for permission to use speech recognition, instead of closing the app.
- Mac: the notch alert arrives small and opens only when you click it, never by itself, and it leaves when you read the message.
- Mac: the notch no longer says an agent is using the browser.
- Windows: TALOS shows up as published by "TALOS" in Installed apps, and the download page explains what to do when Smart App Control blocks the installer.
- A conversation's work line is a glass pill, and "See" opens the agent's current task.
- Picking an agent's AI: the model first, the effort below it.
- An agent working on a Mac that lends its internet no longer leaves the server offline when that fails.
- Resuming a large download picks up where it stopped.
- The app stops offering an update to a version it already has.

## 0.8.26

- "Run TALOS on this computer" catches up with talos.app: everything below works on a Mac with no server of your own.
- Agents can have their own email address, with your workspace in it (rosa.acme@…); each message wakes the agent, and the mailbox opens as an E-mail tab beside the conversation.
- Posts and direct messages on X, Instagram and LinkedIn arrive as drafts you can edit before sending; slide to send.
- WhatsApp: an agent can just suggest replies, and you send one with a click.
- Long conversations keep their context, and voice answers simple questions right away.
- Meetings read and write Google Calendar in the event's own time zone.
- Agents on this computer start cleanly after a restart.
