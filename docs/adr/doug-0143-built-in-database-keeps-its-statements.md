# ADR doug-0143: The built-in database keeps its statements

- Status: Accepted
- Date: 2026-12-06

## Context

The built-in database (ADR 0060 §2) and the tests' (ADR 0003) are PGlite: Postgres compiled to WebAssembly, in the
server's own process and thread. PGlite sends every query as Postgres's unnamed statement (Parse, Describe, Bind,
Describe, Execute, Sync, each a call into the engine), so Postgres parses, analyzes and plans each call again. In
WebAssembly, planning the server's larger statements costs more than running them: measured on a busy workspace, a
person's message insert took about 17 ms on PGlite, of which about 12 ms was its plan; a chat's latest page 16 ms
(0.5 ms once its plan was kept); an outbox claim 2.3 ms (0.5 ms); a member's permissions 4.7 ms (1 ms). All of it runs
on the event loop's thread, so every timer and socket of the server waits for it.

A Postgres server plans in its own processes, off the event loop; this decision leaves it as it is (Drizzle's
statements stay unnamed there, `createDatabase`).

## Decision

1. `StatementCachePGlite` (`packages/db/src/pglite-statements.ts`) is the PGlite both the built-in database
   (`openPglite`'s `FolderPGlite`) and the tests' (`createTestDatabase`) run on. A data statement (select, insert,
   update, delete, with, values; leading comments and a union's parentheses allowed) is prepared once under a name
   (`talos_statement_<n>`) and later calls only bind and run it, in one call into the engine. Postgres then plans it
   for its first five calls and keeps one generic plan when that plan costs no more than theirs (`plan_cache_mode`
   auto), as for any client's prepared statements.
2. Everything a caller sees stays PGlite's own: the same rows and fields, read by the same parsers (the query's own
   before the database's, looked up through a prototype instead of a copy of every type's parser on each call), the
   same counts and command, the same errors with PGlite's `query`, `params` and `queryOptions` on them, the same
   locks (the transactions' turn, then the queries'), and the same sync to the filesystem outside a transaction. A call
   whose values don't match its statement's parameters runs PGlite's own unnamed steps, so its error names the
   unnamed statement as before. Statements before PGlite is ready, with a file (`/dev/blob`) or with explicit
   parameter types run PGlite's own way.
3. A statement that may change a table (anything but a data statement or one that changes none: begin, commit,
   rollback, savepoint, release, set, reset, show, listen, unlisten, notify, lock, analyze, vacuum), through `query`,
   `exec` or a transaction's, marks the kept statements stale, and they are all closed before the next one runs: a
   kept statement never returns other columns than its table has. One closed or changed behind its back
   (`prepared statement does not exist`, `cached plan must not change result type`) is prepared again outside a
   transaction; inside one, the error is the transaction's, as any error is.
4. At most `KEPT_STATEMENTS` (400) are kept; past it, the least recently used is closed for the next.

## Consequences

- The built-in database plans the server's frequent statements once instead of on every call, and the tests run on
  the same engine as the built-in database.
- A generic plan is chosen by Postgres's own costs, which on PGlite come from no statistics until a table is analyzed:
  a statement whose generic plan would cost more keeps its custom plans, as on any Postgres.
- Postgres holds the kept plans in the engine's memory, bounded by the 400 statements.
- A Postgres server is unchanged.
