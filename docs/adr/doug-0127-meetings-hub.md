# doug-0127: Meetings hub (`Reuniões`)

Status: accepted (2026-12-04), phases 1, 2 and 3 built · This instance's own · Builds on doug-0126 (meeting bot)

## Context

The meeting bot (doug-0126) joins a Google Meet or Teams call when someone pastes its link, and leaves a transcript
and minutes in the Drive. People asked for one place for their calls: what is coming up and whether the Doug will be
there, a way to schedule and invite without leaving TALOS, and the transcripts of past calls in one list. Calendar
data and meeting text come from outside the workspace, and a meeting link (a Teams link carries its passcode) is a
secret: whoever has it walks in.

## Decision

A `Reuniões` page and a set of agent tools, delivered in three phases on top of doug-0126. Project boards stay where
they are (Tarefas and Quadros, docs/adr/doug-0050-boards.md); the hub links to them later but never holds a board.

### Phase 1 (this change)

1. **Agenda.** `meeting_scheduled_events` holds each person's upcoming meetings for 14 days, read from TALOS's own
   calendar (`calendar_events`, always there) and the person's connected calendars: the native Google Workspace
   connection (ADR 0170) with the Calendar scope, theirs or a team one they set up or that they manage connectors for.
   Microsoft Teams (Composio, ADR 0107) and Composio's Google Calendar show as connected but are not read here yet.
   A row is one person's view of an event, so its key is `(org_id, owner_user_id, provider, external_event_id)`: the
   same Google event on two people's calendars is two rows, each with its own auto-join choice. A list older than 10
   minutes is read again before it is shown; events gone from a calendar leave the agenda.
2. **Links sealed.** The call's link is found in the conference data, location or description (`findMeetingUrl`,
   validated by doug-0126's `parseMeetingUrl`) and sealed like a session's (`sealSecret`, AAD
   `meeting-event-url|<org>|<owner>|<provider>|<event>`). Stored descriptions keep only the redacted label, and
   passcodes become dots (`redactMeetingText`). The link is opened only to send the bot in.
3. **Schedule, move, cancel.** From the hub or an agent: on Google Calendar (with `conferenceDataVersion=1`, so Google
   makes the Meet link, and `sendUpdates=all`) or on TALOS's calendar (members invited as attendees, outside emails
   kept on the hub's row, a pasted Meet or Teams link as the location). Every change is in `audit_log` without the link.
4. **Auto-join.** Each person's rule (`meeting_calendar_rules`: `manual` by default, `ask_before`, `auto_external`,
   `auto_all`; skip private events, skip 1:1s, lead minutes, where the card goes) and each event's override
   (`inherit` | `always` | `never`). With a bridge, the meeting bot's poll tick (`autoJoinDueMeetings`) starts the
   session for every meeting whose decision is "join" once its lead time is reached, as the person, with
   `source: "calendar"`; doug-0126's quotas, transparency gate and dedup by link still apply. `ask_before` puts an
   "Entrar agora" first on the page when the call is near; it starts nothing by itself.
5. **Agent tools.** `meeting_list_upcoming` (`calendar:read`) and `meeting_schedule`, `meeting_reschedule`,
   `meeting_cancel` (`calendar:write`, sensitive) for any run a person is behind, with or without the bridge. Scheduling
   without attendees asks nobody; inviting, moving and cancelling tell other people, so they ask first. What a
   calendar says reaches the agent only inside `untrustedBlock`.
6. **The page.** The call in progress with "Sair da reunião"; Próximas (calendars, rule, meetings by day with
   "Doug entra", "Entrar agora", Remarcar, Cancelar, "Nova reunião"); Transcrições & Atas (sessions in the
   conversations the person reads, searched by title, people or what was said, with the transcript and the Drive's
   minutes); Insights (counts and minutes now). It is reached from the rail's "…" beside Calendário and from Ir para.
7. **The bot's camera.** `deploy/meeting-bot/avatar.ts` composites the official icon PNG onto the dark 640×360 1 FPS
   frame and falls back to the drawn badge without it; the Teams pre-join turns the camera on when it starts off.

`meeting_sessions` gains `template_id` (default `executive`) and `summary_json` for phase 2. Both new tables are
erased by a workspace reset (they are read again from the calendars); they are made by `EXTRA_COLUMNS`.

### Phase 2 (built)

`packages/engine/src/meetings-insights.ts`, routes in `apps/server/src/routes/app/meetings.ts`, the web's
`SummaryPanel`, `FollowUpDialog` and `BriefingPanel` in `apps/web/src/meetings/`.

1. **Structured minutes by template.** `executive`, `sales`, `daily`, `one_on_one`
   (`MEETING_SUMMARY_TEMPLATES`), each bringing out its own blocks (sales: Dor/Contexto, Objeções, Próximo passo;
   daily: Concluído, Em andamento, Bloqueios; one-on-one: Destaques, Feedbacks, Alinhamentos; executive: Pontos-chave,
   Riscos), plus the overview, decisions and next steps with the `[#seq]` they came from, topics and talk time.
   Written into `summary_json` with `template_id` when the call ends (best effort: never failing the ending) and
   again on request with another template (`POST …/meetings/{sessionId}/summary`). The workspace's small model writes
   them through the Model Gateway (`MeetingDeps.completeSummary`, kind `summary`) with the title, participants and
   transcript inside `untrustedBlock`; without a model, or when its answer is not the JSON asked for, code writes
   them from the transcript. Talk time is always counted by code, from speech segments only. A retro template is
   left for later.
2. **Send to project.** A next step becomes a task through `createIssue`, made in the meeting's conversation so it
   reaches no further than the meeting, in the project the person picks; its id and number are stamped on the step,
   so sending again answers with the same task and minutes written again keep it. Audited as
   `meeting.action_item_sent`. The hub only links to the task (`#12`): boards stay in Tarefas and Quadros.
3. **Follow-up draft.** An email (with a subject) or a WhatsApp message from the minutes
   (`POST …/follow-up`), written by the model with the minutes in `untrustedBlock`, or by code. It is a draft to copy:
   nothing is sent from the hub.
4. **Briefing before a call.** `GET …/meetings/upcoming/{eventId}/briefing`, for the event's owner only: up to three
   past meetings in conversations the person reads (`userVisibleChannels`) with the same people (attendees' names and
   addresses against participants and speakers, the person's own left out) or the same words in the title (four
   letters or more), their next steps still open (a step whose task is done or canceled is not) and their decisions.
   Kept in `briefing_json`; `refresh` writes it again, and a kept one is read back without the meetings the person no
   longer reads.

Every read checks the meeting's conversation (`requireChannelAccess`).

### Phase 3 (built)

`searchMeetingHistory`, `askMeetingsHistory` and `getMeetingsInsights` in `packages/engine/src/meetings-insights.ts`,
the agent tool `meeting_search_history` in `meetings-hub.ts`, routes `GET …/meetings/search`, `POST …/meetings/ask`
and `GET …/meetings/insights` (registered before `/{sessionId}`), `api.meetings.search|ask|insights`, and the web's
Insights tab (`apps/web/src/meetings/InsightsTab.tsx`).

1. **One gate.** Every search, answer, digest and tool call reads only meetings in the conversations the person reads
   (`userVisibleChannels`, archived ones included), in their workspace. A private conversation's meeting never shows
   up, not even as a count, for someone outside it.
2. **Search.** What was said, who said it, the titles and the minutes (`summary_json`), matched without accents or case
   in plain SQL (`translate(lower(…))`, so PGlite runs it and no extension is needed), each word cut to a short stem
   so plurals and tenses meet, stopwords of both languages left out. Ranked in code: a word in the line weighs most,
   then the speaker, the title and the minutes, then how many of the query's words a line holds and how recent the
   meeting is; at most three lines per meeting. A meeting found by its title or minutes alone answers with the line
   its matching decision or step came from. Filters: platform, speaker, last N days.
3. **"Pergunte às suas reuniões".** The lines found (up to eight, each with the line before and after) and the
   minutes' decisions and steps holding the same words go to the workspace's small model (`completeSummary`, as in
   phase 2), all inside `untrustedBlock`; it answers in Portuguese citing `[#n]`. Without a model, or when it fails,
   code lists the lines found. Nothing found: a fixed sentence, and no model is asked. Every citation carries the
   meeting, the line and its time, and on the page opens Transcrições & Atas at that line (scrolled to and marked;
   one older than the 200 lines loaded shows as a quote above the transcript).
4. **Insights.** For 7, 30 or 90 days: meetings recorded (failed ones left out), hours, Meet and Teams, decisions and
   open next steps counted from the minutes, recurring topics grouped without accents or case, the newest decisions,
   the steps not yet sent to a project (each "Mandar para Projetos →" in one click), and talk time by speaker from
   speech lines only.
5. **The agent's search.** `meeting_search_history` (no scope, like the meeting bot's own tools; a person's run only)
   returns the lines, and each meeting's decisions and next steps, inside `untrustedBlock`.
6. **Send to project under a lock.** The whole send holds the session row (`for update`) from the check to the stamp,
   so two clicks at once on one step make one task, and the second answers with it.

## Consequences

- No new dependency: Google Calendar through the existing native connection, TALOS's calendar through
  `calendar.ts`, the bot through doug-0126.
- Teams calendars are visible but not read until Microsoft's calendar API is connected natively.
- A person's agenda is theirs: other members never read their rows, even for the same event.

## Addendum 2026-12-06: Google Calendar through Composio, and the time's zone

A workspace whose Google Calendar is connected through Composio (ADR 0107, the `google-calendar` preset) showed the
calendar as connected but never read it, so a meeting an agent made there with the connection's own
`create_event` tool reached Google and its guests but never the Meetings page, and "Nova reunião" could only use
TALOS's calendar, where outside guests get no invitation.

1. **The hub reads and writes it.** `composioCalendarClient` in `meetings-hub.ts` opens the connection's session (the
   engine's `connect`, which goes through Composio for a toolkit's address) and uses the preset's own actions:
   `events_list` to sync, `create_event` (Meet link, `send_updates: all` when someone is invited), `patch_event` and
   `delete_event`. The native Google Workspace connection is still preferred when both exist. Without a `connect`
   the calendar is shown as before, not read.
2. **The time keeps its zone.** "Nova reunião" sends the browser's IANA zone and `meeting_schedule` takes
   `time_zone` (the place the person named, e.g. Orlando's). The event is made at that wall-clock time in that zone
   (Google's `timeZone`; Composio's `start_datetime`/`end_datetime` with `timezone`), so the calendar shows it in the
   person's zone instead of UTC. An unknown zone is never sent: the event keeps UTC.
3. **Agents use the hub's tool.** `meeting_schedule`'s description says to use it, not a calendar connection's
   create-event tool, for any meeting, so it lands in the Meetings page at once; one made the other way shows at
   the next sync.
