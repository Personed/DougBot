# doug-0064: Report a bug, and an agent starts fixing it

Status: accepted (2026-11-23) · This instance's own · Builds on ADR 0160 (feedback from the apps), ADR 0033 and 0156
(the GitHub App), ADR 0025 and 0059 (computers and their AI accounts), ADR 0173 (approvals) and doug-0061 (Google
sign-in through TALOS's site)

## Context

The feedback form (ADR 0160) sends an email. Someone then has to read it, reproduce the bug, fix it and open a pull
request. We want the person who saw the bug to hand it straight to an agent that starts at once: they write what
happened, add screenshots or a recording of their screen, and watch the agent work, the way a coding harness shows its
steps. A person still decides what gets merged.

Everything this needs already exists: Google sign-in, DMs with an agent that answer every message and show the run's
steps, uploads up to 2 GB, agents that see a video's frames, Claude Code on a connected computer, the GitHub App that
opens pull requests, and approvals for sensitive actions such as a merge. What is missing is a door from outside a
workspace.

## Decision

**`/reportabug` is a door into one workspace the operator sets aside for bug reports, and to one agent there.**

- `BUG_REPORTS_ORG_ID` and `BUG_REPORTS_AGENT_ID` (both, or the page says reports aren't open) name the workspace
  and the agent (`bugReportDesk` in `packages/engine/src/bug-reports.ts`).
- The page (`apps/web/src/pages/ReportBugPage.tsx`, route `routes/reportabug.tsx`) asks a signed-out person to sign in
  first. The sign-in page offers Google (doug-0061) and comes back here. It writes in the kit's `Composer`, as a chat
  does, and takes:
  - pictures and videos picked, pasted, or dropped anywhere on the page (a listener on the window, with one outline
    over the whole page while files are dragged; what the box itself took isn't added twice);
  - a recording of the screen made in the browser (`getDisplayMedia` + `MediaRecorder`: WebM, MP4 on Safari; the
    browser's own "Stop sharing" ends it too), only where the browser can record one;
  - a voice message, recorded and sent as in a chat with the composer's recorder (pause, listen back): its Send
    sends the report. It goes as a voice message (ADR 0100): the words typed beside it and the files ride in the same
    message, and the server makes out what was said before the message is posted, so the agent reads the
    words and the recording stays playable in the DM. The microphone shows only where `GET /api/app/bug-reports`
    says `voice` (the server has a speech engine and the workspace takes voice messages, `voiceOn`). The person's
    fair use of voice is the same as anywhere (`voiceAllowed`).
- Sending calls `POST /api/app/bug-reports` (`apps/server/src/routes/app/bug-reports.ts`, at most 20 an hour per
  person). `openBugReport` makes the person a plain member of the workspace through `joinOrganization`, so a full or
  closed workspace refuses as any join does and someone already in keeps their role. It then opens their DM with the
  agent through `openDm`, so the agent's audience still decides who may talk to it. The page uploads the files to that
  DM with the existing upload route, posts the words with them as attachments (or sends the voice message with
  both), and opens the DM. The agent is already at work there.
- `GET /api/app/bug-reports` tells the page who answers, in which workspace, and whether a voice recording can go
  (404 without a desk).

**Each report is a DM, never a shared channel.** Reports can carry screenshots of someone's own workspace, so nobody
reads another person's reports. Owners and administrators do not read DMs either (ADR 0151). The agent's work shows
in that DM as in any other conversation: its steps, what it delivered (doug-0040), and the pull request's link.

**Merging stays a person's decision.** The page and the route don't touch the repository. What the agent may do is the
agent's own setting, and the operator keeps merging behind a person: Approvals on "Ask" (never "Never ask", and no
"Always approve" for a merge, ADR 0173), and a GitHub App installation that can push branches and open pull requests,
with the default branch protected.

## Setting it up (talos.app)

1. Make a workspace only for this. Its members' base role (`everyone`) reads nothing it shouldn't: no public channels
   but the ones meant for reporters, and no creating channels or inviting.
2. Make the agent: Claude Code on a computer of its own (ADR 0025), signed in to the team's AI account. Give it a
   checkout of the repository, the GitHub App's repository (ADR 0156), "Run code", and an audience of every member.
   Its instructions: reproduce from the report and its files, fix on a new branch, run the tests the project names,
   open a pull request that links back to the report, answer in the DM with what changed, and never merge.
3. Set `BUG_REPORTS_ORG_ID` and `BUG_REPORTS_AGENT_ID` and restart.

That computer receives instructions from strangers. It holds no secret beyond what the agent's work needs: no
production `.env`, no vault, no keys of other services. The GitHub App's grant is the only way the agent reaches the
repository.

## Consequences

- Anyone who can sign in to the server can become a member of that workspace by sending a report. That is the point,
  and also why the workspace must be one set aside for this, with a base role that shows nothing else.
- The model calls are the agent's, paid by its account or key and capped by its budget. A personal subscription
  (Claude Pro or Max) is meant for its holder's own use. A desk open to the public runs on an API key of the
  organization's.
- Several reports from one person go to the same DM, one after another, as in any conversation with an agent.

## Addendum 2026-11-23: the page is the whole of it

Whoever reports never sees the workspace. After a report the page stays: the conversation with the agent shows under
the title (`ReportConversation`, read every 2.5 s with `chat.messages` and `working.list`), with a line while the
agent works, and the composer goes on in the same DM. Coming back finds it there (`GET /api/app/bug-reports` answers
the DM's `channelId`). `GET /me` leaves the desk's workspace out for a plain member (`hidesBugDesk`): its owner and
whoever manages agents keep it, to follow every report there.

## Addendum 2026-11-23: sessions, as a coding session's

Each problem is a session of its own, as in a coding agent's harness: the page lists the conversation's sessions
beside it once there is more than one (`ReportSessionList`, from `GET …/sessions`), "Nova sessão" starts a fresh one
(the conversation's own sessions, docs/adr/doug-0056-conversation-sessions.md: the agent reads only what came after
it), an earlier one reads as it was and "Continuar esta sessão" reopens it. The pull requests the agent linked in a
session show above it as "PR #N" (`pullRequestsIn`), so the person sees which one fixed what they reported. The agent's
instructions ask it to name the reporter in the pull request, which is how the reviewer knows who reported what.

Pictures and videos reach the agent through `read_artifact`, a video as frames spread over it and its sound in words.
A browser's screen recording (MediaRecorder's WebM) says no length up front, which left one frame at its first
second; the glance now reads the file through once, copied and never decoded, to find the length
(`reachedOf` in `packages/adapters/src/video-glance.ts`), and a longer video gets more frames (`framesFor`, one per
five seconds, from four to eight).

## Addendum 2026-11-23: a harness

The page is laid out as a coding agent's harness (the layout of T3 Code, MIT, redrawn with this design system's own
pieces, none of its code): the sessions down the side with "Nova sessão" and who is signed in, the session's title,
the repository and its pull requests on top, the timeline in the middle and the composer at the bottom. On a phone
the side opens over the page.

While the agent works, the timeline shows its work log live through the conversation's socket (`RealtimeProvider` and
`useChannelRealtime` around `ReportTimeline`, `apps/web/src/pages/report-bug/`): its plan (`agent.plan`), each step of
its computer brain kept in order (`agent.step`, which the live store keeps only the latest of: `useStepTrail`), the
commands it ran with what they printed (`agent.tool`, `agent.tool.output`), and its answer as it is written
(`agent.draft`). A saved answer says how long it worked and in how many steps (`meta.work`). Commands show without the
computer's own folders (`tidyCommand`); the server already masks credentials in them.

## Addendum 2026-11-23: the reporter signs

The pull request carries the name of whoever reported: opening a report sets the DM's topic to `Bug report by: Name
<address>` (`reporterTopic`, git's own form, the name and the address the person signed in with, kept in step with
the account), and a DM's topic now reaches the agent with the conversation ("A direct conversation (topic: …)" in
`context.ts`). The agent's instructions make that person the author of its commits (`git commit --author`) and name
them at the top of the pull request; the committer stays the account that pushes. The address goes into the
repository's history, so the person's own GitHub profile shows the commit when that address is one of theirs.

## Addendum 2026-11-23: the harness's look

The page now looks like T3 Code's harness (github.com/pingdotgg/t3code), not like the app's own screens: the reporter
should feel they are in a coding session. Threads down the side grouped Working (with the agent's time) and Settled
(with how long ago), a breadcrumb `TALOSAPP/talos / <session>` on top, the timeline in a 46rem column (the
person's turns in a bubble, the agent's answer plain, its work log in muted rows), a floating composer with the text
on top and its controls under it (attach, record the screen, the agent, voice, a round send), and the source-control
card on the right (repository, the agent, the session's pull requests, who reported). Narrower than 1100px the card
opens over the timeline from the header; on a phone the threads slide in from the side.

Only the look is taken: T3 Code's components run on Tailwind, Base UI and its own stores, so the page keeps the app's
composer (voice, files, paste) and draws the rest in `report-bug.css`, with the harness's colors (true black and
zinc, its blue) scoped to the page under `.t3`. This is an exception to the rule of the app's design system, for this
one page, because the person asked for that harness's look.

T3 Code is under the MIT license, whose notice goes with what is taken from it:

```
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Addendum 2026-11-23: my pull requests, and which reached production

The card on the right lists every pull request the agent linked in the person's conversation, every session of it,
newest first: `GET /api/app/bug-reports/pulls` (`bugReportPulls` in `packages/engine/src/bug-reports.ts`) reads the
agent's messages in the DM for links to `TALOSAPP/talos`, asks GitHub's public API for each (the repository is
public; two minutes of cache, since GitHub takes 60 calls an hour from one address) and says where it is: open, merged
and waiting for the deploy, in production, or closed. In production means the commit this server runs
(`DOUG_COMMIT`) holds the pull request's merge commit (GitHub's compare says it is ahead of it or the same); a server
that doesn't know its commit doesn't say. A link a person pasted is not the agent's work and isn't listed.

The page also lets the person sign out (Sair, beside their name: the session ends and the page asks for a sign-in
again, coming back here), and wears the Doug where the harness wore its own: the Doug's mark in the thread rows and
the breadcrumb, and the send button in the Doug's green (`--db-verde-botao`).

## Addendum 2026-11-23: by invitation, with proof

The page was open to anyone who signed in: the first report made them a member. It is now for partner developers the
operator invites, one by one:

- **Invitations.** `bug_report_invites` (made at boot by `EXTRA_COLUMNS`): one row per link, only the SHA-256 of its
  token kept, so a link is shown once, when made. The first signed-in person to open `/reportabug?convite=<token>`
  joins the desk's workspace as a member for good (`claimBugInvite`, one transaction: two people at once, one gets in,
  the other reads `bug_report.invite_used`); someone already in keeps the link unspent. `openBugReport` no longer joins
  anyone: whoever isn't a member reads `bug_report.invite_only`, and the page says the access is by invitation, with
  Sair to change account. Revoking one ends its link and takes whoever came in through it out of the workspace
  (`removeMember`, by the workspace's owner; their conversation stays). The table is kept by a workspace's reset, as
  its invitations are.
- **The operator's panel.** `GET`/`POST /api/operator/v1/bug-invites` and `POST …/{id}/revoke`: make links (each
  answered once, with its address), list them as pending, accepted, producing (the agent opened at least one pull
  request for that person) or revoked, with the person, their last visit (`touchBugReporter`, at most once a
  minute) and their pull requests opened, merged and in production. The label is the operator's own words, the only
  text of the table a read returns (the canary's `KEPT`). The same from the image: `main.ts bug-invites <n> [--revoke]`.
- **Proof.** The partner has no access to the repository: they know a fix is right by what the agent shows. The
  conversation shows the files on each message whole (a screenshot as a picture that opens full size, a recording with
  its player, anything else as a link), and the agent's instructions ask for before-and-after screenshots of every
  visual fix, sent with `upload_file`, and proof of any other fix (the tests that passed, the screen that now works).
- **What runs where.** The card's foot says the site's version and commit, the newest Mac and Windows apps (the
  download page's answer) and when the Android APK was last published (its `Last-Modified`, since the APK carries no
  version the server can read without downloading it).
- **First visit.** A five-step tour (`ReportTour`): what the agent does, how to tell it a bug (words, a voice message,
  screenshots pasted or dropped, a screen recording), the proof it sends back, the pull requests and what runs where,
  and the sessions. Seen once per browser (a per-viewer convenience); the header's "?" opens it again.
- **Sign-up opens with the link.** Where sign-up is closed, someone new following a link could not make the account
  it would be spent on. The link's token now rides into sign-up as an early-access token does (`x-early-access`, the
  OAuth state, the Google relay's state): `signupAdmission` reads an unspent, unrevoked invitation as `bug_invite`, for
  any address, and the login and sign-up pages take it from their `redirect` (`bugInviteAccess`). Spent or revoked, it
  opens nothing.

## Addendum 2026-11-23: who else is on

The page's sidebar says which other partners have it open now ("No time agora"), by first name, each with their
current session's title (`currentSessionTitle`: its first line, or what a reopened one carries) and whether the agent
is at work on it, so two people don't chase the same bug. `GET /api/app/bug-reports/now` (members only) answers it and
counts as a visit: the page asks every 30 s, last seen is written once a minute, and seen in the last three minutes
(`ON_NOW_MS`) is on now. Only the title leaves a person's conversation, never the conversation itself.

## Addendum 2026-11-23: open to anyone

The owner opened the desk to anyone who signs in, in TALOS or not; invitations still work and revoking still shuts
someone out. `enterBugDesk` makes whoever isn't a member one, with a row of their own among the invitations (no label,
already used), so the operator's panel lists, follows and revokes them as any partner; someone whose rows are all
revoked reads `bug_report.invite_only`. The page calls it (`POST /api/app/bug-reports/enter`) when the person is outside
and has no invitation, or one that is spent or unknown, and `openBugReport` calls it too. Sign-up, closed on the
server, opens for it: a sign-in on its way to `/reportabug` carries `reportabug` (`BUG_DESK_ACCESS`, the login and
sign-up pages' `bugInviteAccess`) the way an early-access token rides, and `signupAdmission` admits it as `bug_desk`
while the server keeps a desk (`SignupPolicy.bugDesk`, read on each sign-up). The account it makes is an ordinary one.

## Addendum 2026-11-23: the owner's pull requests

The operator's panel lists every pull request the agent opened, for anyone, with whom it was for: `GET
/api/operator/v1/bug-pulls` (`listDeskPulls`: each member's `bugReportPulls`, without the title, which the panel reads
from GitHub itself). Merging, closing and sending production its update are the panel's own, with its own GitHub
token and the host's updater; this server only says what is there.

## Addendum 2026-11-24: going back to a session is writing in it

As a harness's threads: an earlier session opened from the list has the composer, and the first message sent there
reopens it (doug-0056) before it posts, with no "Continue this session" step. A session someone went on with is listed
once, as the later session alone (`latestOfChains`), so going back never shows a second chat for the same problem.

## Addendum 2026-11-25: a private repository needs a read token

The repository went private, and GitHub answers a private repository's pull requests only with a key: every pull
request read `unknown` on the page, and merged ones never read as in production, in `/bug-pulls` either, so the
operator's panel counted them as merged and not live. `BUG_REPORTS_GITHUB_TOKEN`, a token that reads pull requests and
contents, goes on every call the desk makes to GitHub (`BugReportDesk.githubToken`), which also lifts the 60 calls an
hour GitHub allows an address without a key. Unset, the desk calls without a key, as before.
