# TALOS

Every coding agent (Codex, Gemini, OpenCode, Claude, any other) follows `CLAUDE.md` in this folder: read it whole before the first edit.

First of all, its section "Start on the current version": run `git fetch origin && git rev-list --count HEAD..origin/main`. If it does not print 0, do not build on this checkout: start a worktree from `origin/main`.
