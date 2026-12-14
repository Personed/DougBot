# 0278. Private persistent workspaces for agents without a computer

Agents whose `agents.machine_id` is null can use `file_write`, `file_read`,
`file_list` and `file_delete` in a private directory at
`AGENT_WORKSPACES_DIR/{orgId}/{agentId}`. Both identifiers must be UUIDs. The
directory is created lazily with mode `0700`; parent directories are created
for writes. The files persist between conversations and are private to that
agent. An agent with a connected computer keeps the computer's existing file
tools instead.

The tools are built-ins and need no scope grant: they can reach only this
agent's root. Paths must be relative, may not contain `..`, NUL or backslashes,
and are resolved beneath the root. Every existing component is checked with
`lstat`; symlinks are refused, and writes use `O_NOFOLLOW`. A single UTF-8
write is limited to 1 MiB; the per-agent quota is `AGENT_WORKSPACE_MAX_MB`
(50 MiB by default). Reads return capped UTF-8 text and report a binary file's
size without returning its bytes. Listings recurse no deeper than six levels
and return at most 500 entries. Deleting the root is refused; only empty
directories may be deleted.

When an agent is deleted, its directory is removed on a best-effort basis.
When a workspace is purged, its organization directory is removed the same
way; cleanup failures are logged and do not undo the deletion. The directory
defaults to `/app/data/workspaces`, beside a configured `FILES_DIR` where the
server or desktop sets one. The Docker image creates the default directory
owned by `bun`, and the server runs as `USER bun`.
