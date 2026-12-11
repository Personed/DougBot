# 9008. Vertra Cloud template for the small installation

Status: superseded by [ADR 9010](9010-vertra-unified-service.md)

This record remains for the platform constraints it identified. Its two-service networking decision is obsolete: the Vertra template now uses one service so the core and gateway share `/app/data` and communicate over loopback.

## Context

ADR 9006 made the core a single embedded-SQLite process and ADR 9007 made WhatsApp a small Go service. The Docker production compose can put both processes on one named volume because one Docker host owns both containers. Vertra Cloud has a different sandbox: each application is uid 1000, has no root, listens for web traffic on port 80, treats `/app` as its only persistent disk, and reaches another application through that application's public URL. It also does not execute a Docker Compose file as a stack.

## Decision

The Vertra deployment is a native template in `vertracloud.template.yaml`, with two code services:

- `talos`: the repository built with Bun, the web assets built first and the server compiled to `/app/talos-server`; it starts on port 80, stores the database in `/app/data/talos.db` and files in `/app/data/files`.
- `whatsmeow`: `gateway/whatsmeow` built as one Go binary; it listens on port 80 and stores the WhatsApp session in `/app/data/whatsapp.db` with media under `/app/data/files`.

There is no PostgreSQL, Redis, Evolution API, queue daemon or additional worker service. The two Vertra applications have separate `/app` disks; this is intentional. Media sent by the core is uploaded to the gateway as multipart bytes, so a shared filesystem is not required. The gateway's media root only bounds media it writes or serves within its own disk.

The services connect through their public URLs because that is Vertra's documented app-to-app path. `WHATSAPP_GATEWAY_KEY` is generated once as a template secret and injected into both services; the core uses it as a client and the gateway requires it on session and send routes. `/health` remains unauthenticated for the platform healthcheck. `TALOS_SECRET` is also generated once. No literal secret is committed to the manifest. Because Vertra Web Analytics shows request paths, WhatsApp credentials must not be path segments: core-to-gateway instance routes name the SHA-256 digest of the instance token while the token stays in `apikey`, and the gateway posts events to a fixed webhook path with a credential derived from the shared key in `Authorization` plus the instance token inside the event envelope.

The template does not declare `PORT`, `HOST` or `NODE_ENV` in `env`, because Vertra reserves those names. The core's start command binds it to port 80 (`PORT=80 ./talos-server`); the gateway listens on `:80` through its own `LISTEN_ADDR`. `/app/data` is not a manifest property or Dockerfile volume on Vertra: it is simply a directory under the persistent `/app` disk.

Both services reserve at least 512 MB because Vertra requires that minimum for web-published applications. This reservation is not the measured runtime footprint; the local production compose validation remains the small-memory measurement. The first deploy temporarily gives the core 3584 MB because Vertra runs the web build inside the application's memory limit; that is the template's recommended reservation so even a deploy accepted with the panel defaults can finish compiling. The same build writes the computer runner and installer beside the web assets because the server serves those downloads from `WEB_DIR`. That build uses Vite's `vertra` mode, which confines the React Compiler's Babel pass to TSX modules for this memory-limited build; the normal build is unchanged. After the build and first boot the operator lowers the core to 512 MB; updates that do not change code do not rerun the build, and a later code deploy must raise it again for that build.

## Consequences

- A Vertra deploy creates one stack with two web applications and no managed database.
- WhatsApp pairing and application history survive restarts and redeploys on their respective `/app` disks, but they are not in one shared volume as they are in the single-host compose file.
- The public gateway URL is protected by the shared key; exposing it is required by the platform's networking model and is not equivalent to opening unauthenticated WhatsApp control routes.
- The template is deployment-specific glue: changes to the gateway API still belong with ADR 9007 and the core adapter, not only in the Vertra manifest.
