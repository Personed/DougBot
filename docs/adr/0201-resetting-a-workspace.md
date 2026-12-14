# 0201. Resetting a workspace

- Status: Accepted (built)
- Date: 2026-11-18
- Extends: 0088 (workspace and account deletion: the same proof, the same holds)
- Code: `packages/engine/src/workspace-reset.ts` (`requestReset`, `resetWorkspace`, `enqueueWaitingResets`,
  `RESET_KEEPS`, `RESET_TOMBSTONES`, `RESET_ERASES`, `RESET_KEEPS_JOBS`, `RESET_STORED_FILES`); routes
  `POST /api/app/organizations/{id}/reset` and `…/reset/code` (`apps/server/src/routes/app/account.ts`); web
  `DeleteWorkspace.tsx`, phone `DeleteWorkspaceScreen.tsx`

## Context

An owner who tried the product, or whose team went the wrong way, wants to start over. Deleting the workspace and
making a new one loses what should not go: its plan and billing, its people and their roles, the AI accounts and
computers it set up, its connectors and Vault, and its usage history. Asking people to delete things one by one
leaves half of them behind.

## Decision

### 1. A fresh start, not a deletion

An owner resets the workspace with the proof a deletion takes (ADR 0088 §2: an emailed code bound to this reset, or
the password where the server sends no email), at most 3 times a day per workspace. Only a reset that actually
starts counts toward the 3. The workspace keeps its id, name and plan, and opens again like a new one: a new right
hand, `#general` with every member in it (made by the same person as before), and the onboarding from its "context"
step.

### 2. What stays and what goes

Every tenant table is in exactly one list, and a test checks that each table with `org_id` appears once:

- **Kept** (`RESET_KEEPS`): settings, members, roles, invitations, invite links and join codes, join requests, AI
  accounts (`provider_credentials`, `machine_accounts`), computers and their provisioning, connectors, custom tools,
  OAuth and GitHub App installations, mailboxes, the Vault, databases, webhooks, storage and its migrations, app
  grants, usage, the audit log and the operator's events. The outbox keeps only jobs of kept things
  (`RESET_KEEPS_JOBS`: email, the plan, usage limits, join requests, connectors, the Vault, computers, storage,
  feedback).
- **Tombstoned** (`RESET_TOMBSTONES`): agents, each erased as deleting one does (its work stopped, its secrets and
  sign-ins off its computer, its row kept because usage and the audit name it), and the right hand's seats, marked
  removed so the computer drops their files.
- **Erased** (`RESET_ERASES`): everything made in the workspace: conversations and messages, DMs, threads, files and
  their versions, live files, tasks and boards, routines, memory and search, missions, approvals, dashboards, the
  Wiki, skills, browser profiles, notifications. Stored bytes of erased rows (`RESET_STORED_FILES`) leave their store
  after the commit, and a test fails when an erased table that names bytes isn't listed there.

### 3. Re-runnable

`organizations.reset_requested_at` marks a reset under way until the transaction that erases the workspace clears it.
The agents go first, then the messages in batches (`MESSAGE_BATCH`, per channel), then one transaction erases the
rest, drops the workspace's waiting jobs for erased things and makes the right hand and `#general` again. A crash
anywhere before that commit leaves the mark set: the job retries, and the hourly deletions tick queues any reset left
waiting for over 10 minutes. A hold that keeps a deletion waiting keeps a reset waiting too, checked again before
each message batch with the workspace's row held, which also stops a late second job from taking messages posted
after the first one finished.

### 4. No undo, on purpose

There is no trash and no restore window: the confirm dialog says it happens at once and can't be undone, in every
language. A deletion keeps its contents for 7 days because the person may change their mind about leaving; a reset
is asked for by someone who stays and wants the old contents gone, and holding them would keep conversations and
files that the people in the workspace believe are erased.

### 5. The computer is kept

The workspace's computer and its provisioning row stay, so a provisioner never sees a second request, and billing is
untouched, so the onboarding's plan step (shown only while a workspace waits for its first payment) doesn't appear
again.

## Addendum 2026-11-20: this instance's own tables (TALOS)

Brought to TALOS from the original project's PR #882 (its migration `0307_workspace_reset` is two `EXTRA_COLUMNS`
lines in `packages/db/src/client.ts`). The original project knows only its own tables; this instance has many more, most
made by `EXTRA_COLUMNS` outside the numbered migrations. The test that reads every table with `org_id` from the test
database (which runs both) now checks four lists, each table in exactly one: a new table fails it until someone decides.
The rule is §2's: what was made in the workspace goes (work, conversations, agents, files, tasks); its people, roles,
AI accounts, credentials, connections and billing stay.

| Table | Decision | Why |
| --- | --- | --- |
| `whatsapp_accounts` | kept, partly (`RESET_PARTIAL`) | The number stays connected at the gateway with its settings and AI; `agent_id` goes to null and `agent_on` to false, since its agent is a tombstone now. |
| `whatsapp_chats`, `whatsapp_messages` | erased | The conversations: a contact who writes again opens a new one. |
| `review_whatsapp` | erased | A person's choice of an erased WhatsApp conversation for review notices. |
| `portal_clients`, `portal_client_links`, `portal_client_settings`, `portal_labels` | kept | The agency's clients are people outside the team, like the Vault's contacts: their address (`/p/<token>`) keeps working, and the team's labels and per-client approval setting are configuration. |
| `portal_posts`, `portal_post_files`, `portal_post_notes`, `portal_cards`, `portal_lists`, `portal_jobs`, `portal_notices`, `portal_uploads` | erased | The work sent to clients, the board and schedule, and its files; the bytes of `portal_post_files` and `portal_uploads` leave the store (`RESET_STORED_FILES`). A portal behind a bridge (`APPROVAL_PORTAL_URL`) is another service and keeps its own posts, as a connector does. |
| `video_reviews`, `video_review_versions`, `video_review_notes`, `video_review_rounds` | erased | Reviews of what agents made. |
| `drive_folders`, `live_docs`, `live_doc_updates`, `live_assets` | erased | The Drive's folders and live files, with the original's lists (`live_assets` bytes collected). |
| `live_voice_keys` | kept | The workspace's OpenAI key: a credential. |
| `live_voice_sessions` | kept | Usage: the month's house-voice credits are summed from them (`live_voice_monthly_credits`), so a reset must not refill them; they hold no words. |
| `live_voice_rooms` | erased | A call's room and its lines. |
| `phone_lines` | kept (no `org_id`) | A person's own line, keyed by person. |
| `phone_calls` | erased | Calls and their transcripts; Zim Mídia charged them already. |
| `media_generations` | erased | The prompts and their Drive files; the credits live in Zim Mídia's wallet, untouched. A generation still running at Zim Mídia is charged there and its file never lands (its `media.poll` job goes with the other waiting jobs). |
| `agents` (twins, ADR doug-0013) | tombstoned | Before each agent goes it leaves its twin group (`unlinkTwin`): copies in other workspaces keep their instructions, memory, skills and access untouched, nothing syncs from a tombstone, and a group left with one copy is dissolved, as leaving one does. `agent_twins` has no `org_id`. |
| `organization_settings` | kept, partly (`RESET_PARTIAL`) | Its `doug_team` goes to null, so the onboarding offers the Doug team again (docs/adr/doug-0030-time-doug.md) and `brandPending` reads false; `separate_operation`, `kept_names`, the voice and phone engines, `portal_notice_number` and the rest are workspace policy and stay. |
| `block_actions`, `live_activities`, `connection_requests` | erased | A sector card's buttons (their blocks are erased), an iPhone's Live Activity of a run, and an agent's request to connect a service. The ronda is a routine and goes with `routines`. |
| `issue_assignees` | erased | With the tasks (the original's list). |
| `kanban_boards`, `kanban_lists`, `kanban_cards` | erased | The boards (docs/adr/doug-0050-boards.md) are work, as the tasks and the wiki are. |
| `connector_connections` (personal ones included), `connector_sign_ins` | kept | Connections and sign-ins, the original's rule. |
| `agents.editor_*`, `machines.disconnects` | columns | An agent's editors go with its tombstone; a computer's last disconnects stay with the computer. |

What the deletion's purge does outside the database (`purgeWorkspace`: GitHub and Composio grants revoked, AI accounts
signed out of computers) does not apply: a reset keeps connectors and AI accounts. What each agent had outside (its
secrets and sign-ins on its computer, its desktop) goes through `eraseAgent`, as in the original. `RESET_KEEPS_JOBS`
lists only job kinds this server runs (`machine.wake_overdue` is not one here). `RateLimiter.release` came with it, so a
reset that fails to start gives its take of the day back.
