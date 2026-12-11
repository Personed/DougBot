# 9010. Vertra unified service

Status: accepted

## Context

ADR 9008 first modeled the Vertra deployment as two applications because the Docker production compose has two containers. Vertra does not implement that compose topology: every application receives its own persistent `/app`, and there is no documented shared volume between independent applications. The operational requirement for the small WhatsApp installation is stronger: `talos.db`, `whatsapp.db` and user files must be on the same persistent data directory and the core and gateway must speak over loopback inside one service boundary.

## Decision

The Vertra deployment is one service named `talos` in `vertracloud.template.yaml`. It is a native Bun code service whose installed artifacts live in the persistent application directory:

- `/app/talos-server`: the compiled TALOS server, with web assets under `/app/apps/web/dist`;
- `/app/whatsmeow-gateway`: the statically linked Go gateway from ADR 9007.

`TALOS_PREBUILT_URL` selects how the build obtains them. The generated Vertra branch sets it to a verified tarball built in GitHub Actions, so the service only downloads, verifies and installs the artifacts. When the variable is unset, `scripts/vertra-build.sh` keeps the local-compile fallback for manual Vertra-like builds, development and forks.

Only the TALOS server is published. It starts on Vertra's required web port with `PORT=80 ./talos-server` and, because `WHATSAPP_GATEWAY_EXECUTABLE` is set, starts the gateway as a supervised child process. The gateway binds only `127.0.0.1:8080`; it is never a second public Vertra application. The core reaches it through `WHATSAPP_GATEWAY_URL=http://127.0.0.1:8080`, and the gateway posts events back to the published server through loopback with `WHATSAPP_HOOK_URL=http://127.0.0.1:80`.

Both processes share `/app/data` because they run in the same service filesystem. The core database is `/app/data/talos.db`, the WhatsApp session database is `/app/data/whatsapp.db`, and files are under `/app/data/files`. `/app/data` is not a Vertra manifest property: it is a directory below `/app`, the disk Vertra documents as persistent across restarts, deploys and snapshots. The server and gateway each create the directory as uid 1000 when it is absent.

The supervisor is intentionally narrow. It passes the gateway only the environment it needs (`DATA_DIR`, `WHATSAPP_DB`, `WHATSAPP_MEDIA_ROOT`, `WHATSAPP_GATEWAY_KEY`, `LISTEN_ADDR`, memory limits and a minimal `HOME`/`PATH`), waits for `/health`, restarts it with bounded backoff after a crash and terminates it with the server. It requires a high loopback port so a deployment cannot accidentally bind the embedded gateway to all interfaces. `WHATSAPP_GATEWAY_EXECUTABLE` is optional: without it, the server still supports the separately deployed gateway used by Docker compose and development.

The template does not declare `PORT`, `HOST` or `NODE_ENV` in `env`, because Vertra reserves those names. `TALOS_SECRET` and `WHATSAPP_GATEWAY_KEY` remain generated template secrets; no literal secret is committed. `rollback.with_data` is required so a rollback restores the same persistent data with the code that uses it.

Because `source.path` is `.`, Vertra packages the repository root as the service archive and applies its size ceiling to the archive's uncompressed content. The deployment therefore owns a root `.vertraignore`; Vertra uses it instead of the `.dockerignore` fallback when it exists. It repeats the dependency, secret and build-output exclusions, then leaves CI-only surfaces out of the service archive: mobile, desktop and browser-extension applications, tests and evaluation fixtures, the retained PostgreSQL migration history, i18n translation-source snapshots, and documentation other than the legal Markdown imported by the web build. Those files remain in git and in CI; the ignore file is the declarative packaging boundary for the Vertra service.

The GitHub-linked import is not trusted to apply that boundary early enough: after the ignore-only version, the operational import still failed with `ARCHIVE_TOO_LARGE`, consistent with the branch tarball being measured before ignore processing. The deployment therefore treats `deploy/vertra` as a generated artifact branch. `.github/workflows/vertra-deploy.yml` runs on every push to `main`; `scripts/sync-vertra-deploy-branch.sh` copies exactly the `.vertraignore` boundary into that branch, validates required and forbidden paths, keeps the uncompressed content under the same conservative budget and pushes without force. The first artifact commit starts its own history because the Actions checkout is shallow; later artifact commits build on the branch's previous artifact commit. The manifest has no branch field: choosing `deploy/vertra` is a one-time setting of the template's GitHub linkage in Vertra, while the YAML in that branch remains the versioned manifest.

The same workflow also owns the build-memory boundary. Vertra Starter instances with 2 GB of RAM were killed while running the Vite build, `bun build --compile` and the Go linker. The workflow therefore compiles `talos-server`, `whatsmeow-gateway` and `apps/web/dist` on the GitHub runner, packs them as `talos-vertra-prebuilt-<commit>-linux-x64.tar.gz`, writes `<asset>.sha256` and publishes both as commit-pinned assets on the `vertra-latest` release. It verifies the public download before the branch sync starts, so a failed upload cannot produce a deploy branch that points at missing binaries. Because each asset carries a roughly 100 MB compressed Bun runtime, the workflow retains only the current pair and four previous rollback candidates and prunes older pairs. While copying the template, the sync writes the commit-specific asset URL into `TALOS_PREBUILT_URL` and generates `scripts/vertra-build-prebuilt.sh`, a small wrapper that exports the same URL before delegating to the build script, because Vertra documents service env as container-startup configuration rather than a build-time contract; each generated deployment commit is therefore tied to binaries built from the same source commit rather than to a mutable latest artifact.

In Vertra, `scripts/vertra-build.sh` downloads the tarball and its `<url>.sha256` companion, requires a 64-character hex digest, compares it with the tarball, rejects absolute or parent-directory tar entries, links and special files, installs the two executables at their configured destinations, replaces `apps/web/dist` and exits before any local compilation. The memory reservation no longer needs a temporary 3584 MB build envelope: the template recommends 1024 MB within the Starter 2 limit, with 512 MB still available as the post-observation runtime minimum.

## Consequences

- One Vertra deployment is one web application, not an independently scalable multi-service stack.
- Core and gateway share one `/app/data` and communicate only over loopback inside the service, matching the persistence and network requirement.
- The gateway is no longer publicly exposed on Vertra, reducing the unauthenticated attack surface to the published TALOS server.
- Build memory is spent on GitHub Actions rather than in the Vertra instance. The service can run in the Starter 2 memory envelope from the first deploy, while the no-`TALOS_PREBUILT_URL` local compile path remains available outside Vertra.
- The supervisor is deployment glue around the gateway contract from ADR 9007. It does not change the agent's reasoning, prompts or core message logic.
- At adoption, the tracked tree was about 298 MiB uncompressed while the `.vertraignore`/`deploy/vertra` package boundary was about 80 MiB of file content (about 83 MiB as an uncompressed tar stream and 26 MiB as tar.gz); `deploy/vertra-template.test.ts` keeps the package below 95,000,000 uncompressed bytes, a conservative guard because Vertra documents a 100 MB zip per service and `ARCHIVE_TOO_LARGE` names uncompressed content without publishing a separate numeric uncompressed threshold.
- The generated branch is a deployment artifact, not a second source tree: product and CI changes still land only on `main`, and the workflow regenerates the artifact after each push. Template versions remain explicitly controlled by the manifest's `version` field.
- The prebuilt artifacts are linux-x64 only. An arm64 Vertra runtime would need a corresponding artifact and URL selection; the local compile fallback is architecturally retained but is not a viable escape hatch on a 2 GB Starter instance.
