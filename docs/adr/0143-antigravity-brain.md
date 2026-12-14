# 0143. The Antigravity brain: agents think with a person's Gemini plan through Google's Antigravity CLI

- Status: Accepted (2026-11-04; built: runner, engine, server, the shared client, the web and the phone app). The flags, events and files in §2–§5 are read from antigravity.google's docs and changelog (CLI 1.4.12), not yet run against a signed-in plan: the probes in §8 come before it ships. Amended 2026-11-11: §4 (one Gemini sign-in for all of its owner's agents where each is its own OS user, runner protocol 58).
- Date: 2026-11-04
- Extends: ADR 0032 (computer brains), ADR 0041 (accounts per agent), ADR 0053 §3 (permission profiles), ADR 0059 (AI accounts belong to people), ADR 0142 (the Grok brain, whose shape this mirrors), ADR 0137 §4 (the team's right hand on a plan)
- Amends: ADR 0142 ("Not done": Gemini through Antigravity is built)

## Context

Google's Antigravity CLI (`agy`) replaced the hosted Gemini CLI for personal accounts in 2026. It signs in with a personal Google account (Free, Google AI Pro, Ultra: `oauth-personal`) or a Gemini Enterprise seat (`oauth-business`), runs headless (`agy -p`), and its `--output-format stream-json` is its own NDJSON: one `init` (`conversation_id`, every tool's name, the permission mode), `step_update`s (`agent_response` text deltas with per-step usage, `tool` steps with `tool_info`'s call and output, `subagent_info`), one `result` (`status`, `response`, usage counted over the whole conversation, `finished_reason`).

Google's FAQ says: "Wrapping `agy` inside third-party coding agents or applications, or automating account rotation, is not supported under consumer plans" and "can result in suspension or termination of your account"; it recommends a Gemini Enterprise or AI Studio API key. ADR 0142 left it unbuilt for that. The owner decided (2026-11-04) to support personal plans like the other providers' with a plain warning, next to the API key (the model brain, already built) and Gemini Enterprise.

What the CLI does, read in antigravity.google/docs (cli/headless, cli/reference, install, ide/extensions/acp, mcp, permissions, subagents, cli/troubleshooting, plans, models, faq) and the changelog up to CLI 1.4.12 (2026-11-04):

- Settings in `~/.gemini/antigravity-cli/settings.json` (`toolPermission`, `enableTerminalSandbox`, `allowNonWorkspaceAccess`, `useG1Credits`, `disableSlashCommands`, `permissions.allow/ask/deny` as `action(target)`, `mcp(server/*)`); MCP servers in `~/.gemini/config/mcp_config.json` (and a workspace's `.agents/mcp_config.json`); global agents, rules, skills, hooks and plugins under `~/.gemini/config/`. No config-folder variable is documented.
- Sign-in: the OS keyring, or "the CLI's private secrets file"; on Linux it "bypasses the keyring when no D-Bus session bus is present" (1.2.x). `agy acp --login` signs in with Google "by pasting a code, then exit. Works over SSH". ACP's methods name `oauth-personal` and `oauth-business`, kept as `auth.type` in `settings.json`. `/logout` clears it. No status command.
- Headless flags: `--output-format stream-json`, `--model` (slugs such as `gemini-4-argon-high`, a model at one thinking level, as `agy models` lists them), `--effort` (low, medium, high), `--agent`, `--continue`/`-c`, `--conversation <id>`, `--mode accept-edits|plan`, `--sandbox`, `--dangerously-skip-permissions`, `--print-timeout`, `--disable-slash-commands`. A tool needing an approval in headless mode is soft-denied. An unknown `--conversation` only warns (1.2.x).
- Errors: a failed run exits non-zero; a model or agent failure exits 3 with `AGY_ERROR: {…}` on stderr (canonical status, HTTP or gRPC code, retryability, error id). `/usage` (quotas per model group, five-hour and weekly) is answered by the CLI itself in print mode.
- Plans: Google AI Pro (Gemini 4 Argon on paid plans, Gemini 3.8 Flash, Claude 5.5 models on non-trial), Ultra (the highest quota, refreshed every five hours, third-party models), Enterprise (also the older Flash and 3.1 Pro). AI credits past the quota only with `useG1Credits`.

## Decision

1. **A seventh computer brain** (`BrainKind` and `AccountKind` `antigravity`, `BRAIN_NAMES` "Antigravity CLI", `BRAIN_PLAN_NAMES` "Gemini", plan choice `gemini` with Gemini's mark), the same `brain.turn` as Grok's (`AntigravityBrain`, `ANTIGRAVITY_CLI`). Runner protocol 44 (`ANTIGRAVITY_PROTOCOL`): `brain.turn` `kind: "antigravity"`, `account` `kind: "antigravity"` (with `provider: "enterprise"`, `GEMINI_ENTERPRISE_PROVIDER`, for an Enterprise seat), `hello.executors.antigravity` (the version line and `agy models`), `access.tools.antigravity` (absent: follows Codex's). Missing CLI: `antigravity_missing`. No live steering. Usage is the person's plan (tokens recorded, cost zero).
2. **One `agy -p` per turn** (`brain-antigravity.ts`): `--output-format stream-json --sandbox --disable-slash-commands`; `work` adds `--mode accept-edits`, `plan` doesn't (an edit's approval never comes headless); `--model`, `--effort` (`xhigh`, `max` as high; none beside a slug that names its level), `--conversation` for a chat it knows. Our session → conversation per account in `antigravity-chats.json`; a new chat leads its prompt with the engine's context; a resume that comes back as another conversation is killed at `init` and started again with the context. Text from `agent_response` deltas, the CLI's tool steps as `tool_call` with their output (ours skipped), usage from the turn's `agent_response` steps (`result.usage` is the conversation's). `AGY_ERROR`'s `RESOURCE_EXHAUSTED`/429 or quota words are `plan_limit` with the reset the words give, `UNAUTHENTICATED`/401 or "authentication required" `not_logged_in`.
3. **Always an account, on Linux.** The account's folder is the CLI's whole `HOME` (and `XDG_*` under it, `XDG_RUNTIME_DIR` included so no session bus is found at `$XDG_RUNTIME_DIR/bus`), with no D-Bus session and no `DISPLAY` (X11's bus autolaunch), so the sign-in lands in its own secrets file there. Before every turn the runner removes what a turn could plant for a later one (`AGY_PLANTED`: global agents, skills, rules, plugins, hooks, project settings, `config.json`, the `GEMINI.md`/`AGENTS.md` rules) and writes `settings.json` (the sign-in type and an Enterprise seat's `gcp` kept; `proceed-in-sandbox`, sandbox on, nothing outside the workspace, `mcp(agenteschat_agentes/*)` allowed, no AI credits; slash commands stay on there, since turns pass `--disable-slash-commands` and `/usage` and `/logout` must reach the CLI rather than the model), `mcp_config.json` with our server alone (stdio `agentes-runner mcp`; the run and its token only in the env the server inherits, never in the shared file) and Lodi's agent. On macOS and Windows the CLI keeps every sign-in in the user's one keychain, so two accounts would be one: sign-ins and turns are refused there for now. `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_GEMINI_BASE_URL`, `GOOGLE_GENAI_*`, `GOOGLE_CLOUD_*`, `CLOUDSDK_*` and every `AGY_*` of the runner's env or the agent's secrets never reach it (only `AGY_QUIET_ENV`: no self-update, no logo). `GEMINI_`, `AGY_`, `GOOGLE_API_KEY`, `GOOGLE_GEMINI_*` and `GOOGLE_GENAI_*` are reserved secret names; Google Cloud's own (`GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_*`, `CLOUDSDK_*`) are not, and still reach agents on the other CLIs, which deploy with them.
4. **Accounts** (ADR 0041, 0059): `agy acp --login` in a new folder, its `accounts.google.com` link opened in the person's browser and the code Google shows pasted back, sealed to the computer's key like Claude's (`parseAgyLoginUrl`, `code`). `auth.type` is written before it: `oauth-personal`, or `oauth-business` when the person chose Gemini Enterprise under the sign-in. Status from `agy models` (models listed, no sign-in words) with the provider and the seat (`plan: "enterprise"`) from the settings; `agy -p /logout` before the folder goes. Plan usage by `agy -p /usage` (`antigravityUsage`: the first model group's five-hour and weekly windows, another group's as `other`). One login per agent; never made for all agents where each is its own OS user.

   *Amended 2026-12-10:* the groups are separate pools. The plan's windows are the Gemini group's, so a Claude or GPT model (`ownPoolModel` in `packages/ui/src/plan-state.ts`) is held back only by its own group's windows: before a turn (`usageForModel` behind `planLimitOf`/`computerBrainUnavailable`), in the plan limits this process saw (a refusal of that pool is kept apart from the account's), in long work's pause (`planBinding`), in out of office, and in which agents the account's alert names. A reading with Gemini's group full and another group with room wakes the runs waiting on a model of that group (`wakeOnRoom`). The same holds for accounts standing in for each other (ADR doug-0003): an account hands over by the windows of the model its agent runs (`handsOver` with the model, through `brainAccountFor`, `standInAccount` and `chainStandIn`), so Gemini's week used up never moves a Claude agent off its own account; the agent's AI state reads it the same way. The meter names the plan's windows "Only Gemini", never "All models".

   *Amended 2026-11-11:* where each agent is its own OS user, a Gemini sign-in is made once for all of its owner's agents there, as Claude's and ChatGPT's are (ADR 0059 §2), from runner protocol 58 on (`SHARED_GEMINI_PROTOCOL`, `SHARED_SIGN_INS.antigravity`). What made it safe to share, read off the pinned CLI 1.5.0's binary: with no keyring to reach, the CLI keeps its Google sign-in in one plain JSON file, `.gemini/antigravity-cli/antigravity-oauth-token` (its access and refresh tokens and the plan's tier), written whole (600) and refreshed in place, tied to neither the OS user nor the computer, and `/logout` only deletes it. Google's refresh answers carry no new refresh token, so copies never sign each other out, unlike ChatGPT's rotating ones. So root signs in with `agy acp --login` in the account's folder, as before, keeps it (`<id>.shared`, never lent), and runs its status look and `/usage` there itself. Before the sign-in counts, root tries a copy: the file and the settings' sign-in type and seat in an empty home (`.check`), where `agy models` must list models (`agyCopyFails`); a copy the CLI says isn't signed in, or no file at all, ends the sign-in `failed` with `not_kept`, why in its error and the CLI's own words in `message`. The apps say why with the way out, a Gemini API key, and offer no Try again, which would end the same way (`geminiNotShared`). Signing in again that ends so leaves the account signed out for every agent, since its folder now holds that sign-in. A try that says nothing for sure (no answer in time, a copy that couldn't be written, any other error, such as no network) ends it `status_unknown` instead: the apps offer Try again, and nothing is signed out. Each turn's request carries a copy (`agy_auth` grant: the file's JSON, the type, an Enterprise seat's `gcp`), read between root's own CLI runs in that folder (`cliOps`), which refresh the file in place. The agent's worker writes it into the agent's own folder for the account and removes it once its last turn there ends (`holdAgySignIn`), and a worker starting removes any copy a killed one left (`dropAgySignIns`): the agent's user holds the sign-in only while its turns run, or, after its worker is killed mid-turn, until that agent's next worker starts, even if the account is removed meanwhile. No copy comes back to root. A turn the provider refuses marks the sign-in refused for every agent, as with any other sign-in for all agents. Older runners still lend a one-agent sign-in per turn; a one-agent login signed in again on a new runner starts over as one for all agents.
5. **The team's right hand** (ADR 0137 §4) on a Gemini plan: `--agent agenteschat-chat`, a global agent in the account's home with `tools: []`, `commandExecutionPolicy: off`, `subagent: false`, in an empty folder of its own (its `.agents/`, `.gemini/` removed) with none of the agent's secrets, sandbox on, no `--dangerously-skip-permissions`. The guard (`antigravityChatBreach`) kills the process on an `init` without a tool list or with any tool but our server's (`isOurAgyTool`), on anything before `init`, on a tool step that isn't ours and on any subagent: the turn ends `tools_not_locked`. Google's OAuth access and refresh tokens (`ya29.…`, `1//…`), API keys (`AIza…`) and client secrets (`GOCSPX-…`) join `scrubSignIns`.
6. **Apps.** Plan choice `gemini` (`PLAN_BRAIN` → `antigravity`, after Grok), Gemini's official mark, the paste-code steps on the web and the phone with "Usar o Gemini Enterprise" / "Usar uma conta pessoal do Google" under the sign-in, the phone's "Seu plano" listing Gemini, its models in "Quem pensa" (what `agy models` listed, else `ANTIGRAVITY_MODELS`: Gemini 4 Argon and 3.8 Flash at their levels, each with its catalog model), the tool switch in Ferramentas. The desktop app adds no Gemini accounts yet.
7. **The warning, said plainly** (a note, not an ⓘ) wherever a personal Gemini plan is connected or chosen: in Connect AI's sign-in steps and over an existing personal account there, and in the agent's AI section (the web's Quem pensa dialog and the phone's agent AI screen), in all 14 languages: "O Google diz que usar um plano pessoal do Gemini dentro de outros apps pode suspender a conta. Para não correr esse risco, use uma chave de API ou o Gemini Enterprise." (`connectAi.plan.gemini.warning`, `geminiPersonal`). An Enterprise sign-in shows only the usual "Atende outras pessoas" note, in a seat's words.
8. **Before it ships**, on a Linux computer with a Google AI Pro account and an Enterprise seat: that `agy acp --login` prints its link and takes the code on a pipe (else the runner drives it in a terminal, like `claude setup-token`) and honors `auth.type` from the settings for an Enterprise sign-in (its license picker), that the sign-in lands in the account's home with no D-Bus, that `agy models` and `agy -p /usage` answer as parsed, that the stdio MCP server inherits `AGENTES_MCP_RUN` and `AGENTES_MCP_TOKEN`, what `init` lists under `--agent agenteschat-chat` (MCP tool names, any lazy-MCP meta-tool, which the guard stops until it is known), the `AGY_ERROR` fields and a quota's words, whether `--mode accept-edits` with `proceed-in-sandbox` edits in the workspace without approvals, and that `agy -p /usage` and `agy -p /logout` are answered by the CLI (never sent to the model) with the account's settings.
9. **Install**: the core installs no coding CLI. Self-hosters run Google's installer (SELF_HOSTING.md); the Cloud image pins a release binary as `/usr/local/bin/agy` with `AGY_CLI_DISABLE_AUTO_UPDATE`, with a runner of protocol 44.

## Not done

- ~~Gemini plans on macOS and Windows computers (the keychain is per user)~~: done from runner protocol 69, addendum 2026-11-27. The computer's own sign-in: done from runner protocol 81 on macOS and Linux, addendum 2026-12-07. Still not done: the computer's own sign-in on Windows, and a Gemini route (`brain.route`) off Linux.
- A `plan` turn's sandboxed commands can still write in the workspace: the CLI has no per-run flag for a read-only sandbox, and the settings are shared by every turn on the account.
- The CLI's own telemetry has no settings key or flag outside ACP (`--disable-telemetry`): it stays as the account set it.
- The agent's shell sees the account's folder as its `HOME`, so a work turn's commands have no `~/.gitconfig` or SSH keys of the computer's user (the sandbox keeps them out anyway).
- Gemini through `agy` with an API key: the model brain already thinks with a Gemini key.

## Consequences

- A Gemini plan thinks for its owner's agents on a Linux computer whose runner is 44 or newer with the Antigravity CLI installed, and for Lodi locked to our server's tools, with Google's warning in plain sight wherever a personal plan is in play.
- Everything Antigravity-specific is behind runner protocol 44 and `kind: "antigravity"`: older runners and servers never see it.

## Addendum 2026-11-17: the look at installed CLIs never updates agy

The runner's look at which CLIs are installed (`detectExecutors`: `agy --version`, `agy models`, every few minutes)
launched `agy` without `AGY_CLI_DISABLE_AUTO_UPDATE`, so it updated itself on the computer (1.5.9 to 1.5.10 on
2026-11-17) though turns pass the switch. Every launch of it in that look now goes with `AGY_NO_UPDATE_ENV`
(`probeEnv`), the switch `AGY_QUIET_ENV` also carries. A locked (`chat`) turn on 1.5.9 and 1.5.10 lists all of the CLI's
own tools, so the right hand doesn't stand in on it (ADR doug-0003, addendum 2026-11-17).

## Addendum 2026-11-17: the sandbox has no network, and the model is told so

Commands run in the CLI's terminal sandbox, which has no network (ADR 0053 §3), and nothing told the model. A
`git clone` or a `curl` failed there, the model asked to run it outside (`BypassSandbox`), headless mode refused that
without asking, and the turn ended with no answer: 10 of the Antigravity turns that stopped before finishing in 30
days. On six tasks run twice on this computer (Gemini 4 Hydrogen medium), 8 of 12 finished as turns ran then, the four
that needed the network all refused; with the note below, 12 of 12, none needing the second chance.

- Every new chat (not the right hand's, which runs no commands) reads `AGY_SANDBOX_NOTE` before the engine's context:
  no network in the sandbox, never `BypassSandbox`, the network through our server's `run_code` when the agent has it,
  and otherwise do the rest and say what needed the network.
- A turn the CLI still ends at a refused action with nothing said goes on once in the same conversation, reading
  `agyDeniedNudge` (what was refused, not to ask again, `run_code` for a command that needs the network). Refused
  again, it fails as before (`agyDenied`).

## Addendum 2026-11-17: network commands outside the sandbox for a work turn

Beside the note above, which reaches only new chats and leans on `run_code`, which not every agent has: the CLI's
`sandboxAllowNetwork` is the IDE's setting and is not read from its `settings.json` (1.5.10), but an allow rule
`command(<program>)` there is, and runs that command outside the sandbox without asking (tried on `curl …` and
`cd /tmp && curl …`). A `work` turn's settings allow `AGY_NETWORK_COMMANDS` (`curl`, `wget`, `git`, `gh`, `yt-dlp`):
programs that fetch and send over the network, never a shell or an interpreter, which would lift the sandbox for
anything. A `plan` or `chat` turn gets none. A work turn's `agyDeniedNudge` names them, for a model without
`run_code`. Seen before it: an agent in an old conversation uploading media with `curl` to a signed address, refused
again and again. Since the settings are the account's, a `plan` turn starting at the same moment as a `work` one on
the same account may start with either list, as with every other shared setting.

## Addendum 2026-11-18: turns over ACP, so a person's messages reach them; our tools loaded up front

A Gemini agent on `agy -p` took nothing mid-turn: a message sent while it worked waited out the whole turn (one on
2026-11-18 waited over four minutes behind a video render it had picked up again), and the talker answered "when this
round of work ends". The CLI's ACP server (`agy acp`, 1.5.10) takes a new prompt while one runs, at the turn's next
step. Every turn but the right hand's now runs over it (`brain-antigravity-acp.ts`, through `acp.ts` as OpenCode's
do), with all the `-p` turn sets up (the account's home and settings, our server, the sandbox note, the env):

- `brain.steer` sends the messages as a prompt; the earlier one answers `end_turn` and the new one carries the turn.
  They are read (`steer_read`) once the prompts before them answered.
- A command the model sends to the background outlives the prompt over ACP (`agy -p` waits for it): the turn ends only
  once no prompt is open, no tool runs, and the CLI's wake after a command that ended has ended (a model call's
  `usage_update` and nothing after it, or no wake within a minute).
- Over ACP the settings' allow rules aren't read and the CLI asks: our server's tools are allowed, a `work` turn's
  `BypassSandbox` command only as `AGY_NETWORK_COMMANDS` allow it, each part joined by `&&` one of them or `cd`, with no
  other chaining or nesting (`agyNetworkCommand`); anything else is refused and counts for the nudge as `-p`'s denials
  do.
- Model, thinking level and mode are the session's (`session/set_model`, the `thought_level` option, `accept-edits` for
  work, `default` for plan, where an edit asks and is refused).
- A tool of the CLI's own says its step as it starts (`tool_started`), not only once it ended.
- Setup that fails (an older CLI with no `acp`, a session it can't open) runs the turn as `agy -p`, which answers
  `brain.steer` with `unsupported` as before. The right hand stays on `-p`, whose `init` the chat guard reads.

The CLI loads an MCP server's tools on demand: the model reached ours through `call_mcp_tool` after listing and reading
a schema file per tool, six to eight steps of a turn on 2026-11-18. A server's tools marked `eager` in
`mcp_config.json` are loaded up front and called by name in one step (`tools: { <name>: { eager: true } }`; a `*`
isn't read). Every turn's config marks the run's tools so (`BrainTurnRequest.mcp.tools`, at most 300).

## Addendum 2026-11-15: the next account at a limit (official)

- *2026-11-15:* a run at its plan's limit goes on with the next account of the workspace's order (ADR 0041 §6), never
  with a Gemini account by itself: that is the account rotation Google's FAQ forbids (see Context). Only a person's own
  order of their accounts names one (ADR doug-0003, addendum 2026-11-20), as their choice.

## Addendum 2026-11-27: Gemini plans on macOS and Windows

- *2026-11-27:* §3 refused Gemini sign-ins and turns off Linux, since there the CLI keeps its sign-in in the user's
  one keychain (macOS) or Credential Manager (Windows), and every account would be one. The CLI has an undocumented
  switch, `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` (read off the 1.5.16 binary: `codeassistclient.forceFileFromEnv`,
  `cliFileTokenStorage`), that keeps its sign-in in its file even where a keyring answers.
- **What was seen.** On this Linux machine, agy 1.5.16 with a temporary `HOME` and the switch logs
  `composite_token_storage.go:207] Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set`;
  without it, the existing path, "because no D-Bus session bus detected". On GitHub's `windows-latest` and
  `macos-latest` with agy 1.5.18 (Google's own builds), a probe gave: the token file is
  `<home>/.gemini/antigravity-cli/antigravity-oauth-token` on all three systems
  (`{"token":{access_token,token_type,refresh_token,expiry,expires_in},"auth_method",…,"id_token_email"}`). On
  Windows, with `USERPROFILE`=`HOME`=the account's folder, `APPDATA`/`LOCALAPPDATA` under it and
  `HOMEDRIVE`/`HOMEPATH` split from it, the CLI put all its state under `<acct>\.gemini\` and nothing elsewhere; with
  the switch it logged the line above, loaded the token from that file and tried to refresh it with Google; `cmdkey
  /list` showed no Antigravity entry after. Without the switch it also read the file while Credential Manager was
  empty, but its writes (sign-in, refresh) would go to Credential Manager: the switch is what keeps writes in the file.
  macOS with `HOME`=the account's folder: the same line, the token loaded from the file, a refresh tried. A real Google
  sign-in writing a valid token on Windows or macOS was not tried (it needs a person's account): hence the checks below,
  which fail closed.
- **Decision.** Every Antigravity CLI process of an account (sign-in `agy acp --login`, `agy models`, `-p /usage`,
  `-p /logout`, turns over `-p` and ACP, the copy check) runs with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true`
  (`AGY_FILE_TOKEN_ENV`, `accountEnv`), on Linux too as belt and braces. On Windows the account's folder is also
  `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `HOMEDRIVE` and `HOMEPATH` (any other spelling of those names removed first,
  since Windows reads them case-blind); on macOS `HOME` already is the whole home (`~/Library/Application Support`
  included). The runner then lifts its Linux-only refusals:
  - a sign-in off Linux starts only with a CLI of `AGY_FILE_TOKEN_VERSION` (1.5.16) or newer (`agy --version`),
    else `unsupported` with the way out (update the CLI);
  - once it says it signed in, the account's own file must be there and changed (a sign-in again compares it with
    before), and the CLI's log in that home (`.gemini/antigravity-cli/log/cli*.log`) must hold the switch's line
    (`agyTookFileToken`). Otherwise the CLI kept it somewhere else: the runner runs `/logout` with the same env (which
    ends it wherever that CLI put it), fails the sign-in `not_kept` and removes the folder. Never a keychain sign-in
    shared by two accounts;
  - a status look or a turn off Linux on a folder with no sign-in file of its own is signed out, whatever the CLI
    would find in the keychain.
- Runner protocol 69 (`GEMINI_ANY_OS_PROTOCOL`): the server reads an older macOS or Windows runner as too old for
  Gemini (`runner_old` in the brain options, `runner_outdated` for a turn, `account.runner_old` for a sign-in) instead
  of "doesn't run on this system", and `brainRunsOn` lets Gemini on `darwin` and `windows`.
- The sign-in drives `agy acp --login` in `Bun.Terminal`, ConPTY on Windows (Bun 1.4); its link is printed on a
  2000-column screen so it never wraps. `--sandbox` stays on every turn: where the CLI has no terminal sandbox it asks
  before each command, which headless mode refuses (`agyDenied` says so), never running one unsandboxed.
- **Still to try on a real computer:** a Google sign-in end to end on Windows and macOS (the code pasted through
  ConPTY, the file written, `agy models` listing), a turn's sandbox on each, and `/usage`. The Gemini route stays Linux
  only.

## Addendum 2026-12-07: the computer's own sign-in thinks, through a copy

- *2026-12-07:* a person who already uses the Antigravity CLI on their computer had to sign in to Google again for
  TALOS, and on macOS that second sign-in failed `not_kept`: `agy` 1.5.23 kept it in the keychain, not in the account's
  file, so the runner signed it out (§ addendum 2026-11-27). Meanwhile the computer's own sign-in, which `agy models`
  already used to list models every few minutes, never thought for anyone: a turn with no account was refused. Codex's
  own sign-in did think, but the apps listed it only after a turn had read its usage.
- **What was seen.** On macOS the CLI keeps the terminal's sign-in in the login keychain, service `gemini`, account
  `antigravity`, as `go-keyring-base64:` and the same JSON its sign-in file holds (`token`, `auth_method`,
  `id_token_email`). With any other `HOME` (a fresh one, or one linking every entry of the person's `~/.gemini`) the CLI
  didn't look there and said "not logged into Antigravity". That JSON written as `antigravity-oauth-token` in a fresh
  home, with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`, listed the models. On Linux the terminal's sign-in already is that file.
- **Decision.**
  - A turn with no account never runs in the person's own `~/.gemini`: each turn writes its settings and our MCP
    server there, which would overwrite theirs. It runs in `<runner home>/own/antigravity` (`ownAgyHome`), where the
    runner places a copy of the computer's own sign-in before the turn (`agy-own.ts`: the keychain item read with
    `/usr/bin/security` on macOS, the file on Linux). The copy is replaced when the computer's is newer or another
    Google account, and kept when its own CLI refreshed it later. Google's refresh answers carry no new refresh token, so
    the copy and the person's sign-in both keep working.
  - Only a personal account (`auth_method` `consumer`): an Enterprise seat also needs its Google Cloud project, which
    the keychain doesn't hold, so it stays an account of its own. Windows' Credential Manager is not read.
  - Never in an agent's worker (system mode, `noOwnSignIn`): that is the agent's own OS user, and the computer's own
    sign-in thinks only for whoever connected the computer (ADR 0059 §3), as Claude Code's and Codex's do.
  - The runner says whether each own sign-in thinks: `hello.executors.antigravity.loggedIn` (it listed models, macOS
    and Linux) and `hello.executors.codex.loggedIn` (`codex login status`). The server reads them in
    `ownSignInProven`, and "Conta deste computador" (`own` of `GET …/ai-accounts`) lists Codex and Gemini as soon as
    they say so, a signed-out answer winning over a usage read from before, as for Claude Code.
- Runner protocol 81 (`OWN_SIGN_INS_PROTOCOL`). An older runner never says `loggedIn` for Codex or Gemini, so the
  server reads it as before, and refuses a Gemini turn with no account as before.
- **Still to do:** Grok's own sign-in (its CLI keeps none in `~/.grok` on macOS); Windows.

## Addendum 2026-12-08: sign-in file checks, ACP model/error handling and concurrent right-hand turns

- **Sign-in log check off Linux (`agy-home.ts`)**: `agy acp --login` writes its logs to `.gemini/antigravity-cli/log/acp-login-*.log` and `agy acp` to `acp-server-*.log`, not `cli*.log`. `agyTookFileToken` now checks `cli*.log` and `acp-*.log` so macOS and Windows logins are recognized when `AGY_CLI_FORCE_FILE_TOKEN_STORAGE` took effect.
- **Sign-in browser & account picker (`accounts.ts`)**: `agy acp --login` runs with `SSH_CONNECTION=127.0.0.1 0 127.0.0.1 0` so it prints the OAuth URL without opening a host browser, and `parseAgyLoginUrl` adds `prompt=select_account` so multi-account Google users always get an account chooser. Refused Antigravity accounts keep their `email` from `agyIdentity` in `look()`.
- **Concurrent turns and right-hand tool lock (`agy-home.ts`, `brain-antigravity.ts`)**: `prepareAgyHome` uses unique temporary filenames and cleans `.gemini/config/agents` without removing `agenteschat-chat/agent.md` underneath concurrent turns. `antigravityChatBreach` and step reporting recognize `call_mcp_tool` calls targeting `agenteschat_agentes` (`isOurAgyCall`), matching the ACP guard.
- **ACP model discovery & CLI error answers (`brain-antigravity-acp.ts`, `brain-antigravity.ts`)**:
  - `session/new` inspects `models.availableModels` / `models.currentModelId`, retries `session/new` once if `availableModels` comes back empty, and falls back to an offered Gemini model when `session/set_model` is refused or `currentModelId` is blank (`plan model not specified`).
  - Known CLI error answers streamed as message chunks (`⚠ failed to construct executor: ...`, `⚠ Usage Limit Reached`, `⚠ Verification required...`, `⚠ Agent execution terminated due to error.`, `Agent connection was lost...`) are held until disambiguated and turned into typed errors instead of assistant replies, extracting verification URLs (`agyVerificationLink`) and executor log details (`agyLogExecutorError`) from `.gemini/antigravity-cli/log/*.log`.
  - Transient network/DNS errors during ACP setup (`token validation failed due to network error` / `-32000`) emit `antigravity_failed` directly instead of falling back to `agy -p` or marking a healthy account `signed_out`.
- **Usage & panel visibility (`plan-usage.ts`, `accounts.ts`, `right-hand.ts`)**: `probeOne` prefers `agy usage --json` before falling back to `-p /usage`, and the right-hand "Como pensa" summary flags signed-out accounts (`signedOut`).
