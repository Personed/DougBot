# 9006. Embedded SQLite storage and the small-memory image

Status: accepted

## Context

The original architecture made PostgreSQL the one required service (ADR 0005): it held the application data, the outbox, live-update notifications and the leaderless worker coordination. That is a good operational shape for a multi-process service, but it is not viable for the small self-hosted fork this tree targets: the application and a database daemon together do not fit comfortably in a 1 vCPU / 1 GB machine, and the embedded PostgreSQL alternative still carries a large WebAssembly/runtime footprint.

The product already runs as one process in the small installation. Its concurrency comes from asynchronous jobs inside that process, not from several database connections.

## Decision

Application storage is embedded SQLite, opened through `bun:sqlite` as one serialized connection and stored in the installation's unified data directory (`/app/data/dougbot.db` in the container). Platform files use `/app/data/files` when no object store is configured. The compose file mounts `/app/data` as the persistent volume.

Drizzle remains the data-access layer. PostgreSQL-shaped schema and raw SQL are kept where practical so the engine's data logic does not fork; the storage package translates the PostgreSQL constructs the application uses into SQLite and provides the small set of PostgreSQL functions those statements expect. New data-migration replay tied to the old PostgreSQL migration history is outside this storage build.

The outbox remains in the database, but pub/sub, presence and rate limiting are in-process memory adapters. Embedded SQLite is therefore a one-process architecture: `SERVER_ROLE=worker` is not a way to scale this build, and multi-machine active-active serving is explicitly out of scope.

The image runs the server as a compiled Bun executable. JavaScriptCore's JIT is off in the container (`BUN_JSC_useJIT=0`): the small installation is mostly asynchronous I/O, and the JIT worker threads and generated-code cache cost tens of megabytes even before traffic. This trades slower CPU-heavy JavaScript for a large resident-memory saving on the target 1 vCPU instance; an operator who needs the CPU back can override the variable. The freeze-watch worker is a second compiled entrypoint so it remains available in the standalone executable.

## Consequences

- No PostgreSQL server, PostgreSQL container, embedded PostgreSQL runtime, Redis or queue daemon is required for the core application.
- Persistent state survives container replacement through the single `/app/data` volume.
- Boot memory is small enough for the target instance class; the validation target is under 200,000,000 bytes RSS after boot settles with only the API up.
- SQLite write throughput and one-writer semantics are sufficient for one small installation, but not for a horizontally scaled deployment.
- PostgreSQL databases owned by users may still be connected to as external data sources; that optional connector is unrelated to the application's own storage.
- Changes to the storage compatibility layer must be covered by tests, because raw PostgreSQL SQL otherwise fails only at runtime.
