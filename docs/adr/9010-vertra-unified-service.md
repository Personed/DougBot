# 9010. Vertra unified service

Status: accepted

## Context

ADR 9008 first modeled the Vertra deployment as two applications because the Docker production compose has two containers. Vertra does not implement that compose topology: every application receives its own persistent `/app`, and there is no documented shared volume between independent applications. The operational requirement for the small WhatsApp installation is stronger: `talos.db`, `whatsapp.db` and user files must be on the same persistent data directory and the core and gateway must speak over loopback inside one service boundary.

## Decision

The Vertra deployment is one service named `talos` in `vertracloud.template.yaml`. It is a native Bun code service whose build compiles both artifacts into the persistent application directory:

- `/app/talos-server`: the compiled TALOS server, with web assets under `/app/apps/web/dist`;
- `/app/whatsmeow-gateway`: the statically linked Go gateway from ADR 9007.

Only the TALOS server is published. It starts on Vertra's required web port with `PORT=80 ./talos-server` and, because `WHATSAPP_GATEWAY_EXECUTABLE` is set, starts the gateway as a supervised child process. The gateway binds only `127.0.0.1:8080`; it is never a second public Vertra application. The core reaches it through `WHATSAPP_GATEWAY_URL=http://127.0.0.1:8080`, and the gateway posts events back to the published server through loopback with `WHATSAPP_HOOK_URL=http://127.0.0.1:80`.

Both processes share `/app/data` because they run in the same service filesystem. The core database is `/app/data/talos.db`, the WhatsApp session database is `/app/data/whatsapp.db`, and files are under `/app/data/files`. `/app/data` is not a Vertra manifest property: it is a directory below `/app`, the disk Vertra documents as persistent across restarts, deploys and snapshots. The server and gateway each create the directory as uid 1000 when it is absent.

The supervisor is intentionally narrow. It passes the gateway only the environment it needs (`DATA_DIR`, `WHATSAPP_DB`, `WHATSAPP_MEDIA_ROOT`, `WHATSAPP_GATEWAY_KEY`, `LISTEN_ADDR`, memory limits and a minimal `HOME`/`PATH`), waits for `/health`, restarts it with bounded backoff after a crash and terminates it with the server. It requires a high loopback port so a deployment cannot accidentally bind the embedded gateway to all interfaces. `WHATSAPP_GATEWAY_EXECUTABLE` is optional: without it, the server still supports the separately deployed gateway used by Docker compose and development.

The template does not declare `PORT`, `HOST` or `NODE_ENV` in `env`, because Vertra reserves those names. `TALOS_SECRET` and `WHATSAPP_GATEWAY_KEY` remain generated template secrets; no literal secret is committed. `rollback.with_data` is required so a rollback restores the same persistent data with the code that uses it.

Because `source.path` is `.`, Vertra packages the repository root as the service archive and applies its size ceiling to the archive's uncompressed content. The deployment therefore owns a root `.vertraignore`; Vertra uses it instead of the `.dockerignore` fallback when it exists. It repeats the dependency, secret and build-output exclusions, then leaves CI-only surfaces out of the service archive: mobile, desktop and browser-extension applications, tests and evaluation fixtures, the retained PostgreSQL migration history, i18n translation-source snapshots, and documentation other than the legal Markdown imported by the web build. Those files remain in git and in CI; the ignore file is only a packaging boundary for the Vertra service.

## Consequences

- One Vertra deployment is one web application, not an independently scalable multi-service stack.
- Core and gateway share one `/app/data` and communicate only over loopback inside the service, matching the persistence and network requirement.
- The gateway is no longer publicly exposed on Vertra, reducing the unauthenticated attack surface to the published TALOS server.
- The single service must reserve enough memory for the initial front-end build even though normal runtime memory is much smaller; the operator lowers the reservation after the first successful build as documented in `docs/deploy-vertra-cloud.md`.
- The supervisor is deployment glue around the gateway contract from ADR 9007. It does not change the agent's reasoning, prompts or core message logic.
- At adoption, the tracked tree was about 298 MiB uncompressed while the `.vertraignore` package boundary was about 80 MiB; `deploy/vertra-template.test.ts` keeps the package below 95,000,000 uncompressed bytes, a conservative guard because Vertra documents a 100 MB zip per service and `ARCHIVE_TOO_LARGE` names uncompressed content without publishing a separate numeric uncompressed threshold.
