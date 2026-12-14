# 9009. TALOS product identity and compatibility names

Status: accepted

## Context

The fork formerly named DougBot is now TALOS. The rename is product-wide, not only a label on the sign-in page: package metadata, scripts, deployment manifests, documentation, application text, design tokens and generated brand assets all need to agree. Existing small installations, however, already have `.env` files with `DOUGBOT_*` names and a SQLite file named `dougbot.db`; a rename that ignored those files would make an upgrade look like a fresh install or lose the master secret.

## Decision

The product and package scope are `TALOS` / `@talos`. Runtime filenames are `talos.db` for application storage and `whatsapp.db` for the whatsmeow session store.

Configuration uses `TALOS_*` names. When both a TALOS name and its temporary DougBot name are present, the TALOS value wins. During the compatibility period `DOUGBOT_SECRET`, `DOUGBOT_IMAGE` and the Email Worker's `DOUGBOT_URL`/`DOUGBOT_SECRET` remain readable as fallbacks. Compose also reads the operational `DOUGBOT_IMAGE`, `DOUGBOT_MEMORY` and optional DougBot service-image names when their TALOS names are absent, and the installer migrates those names forward when it next runs. The deprecation warning names only the variable and its replacement; it never logs a value, because several of these variables are secrets.

On first open of `/app/data/talos.db` (or the equivalent native path), the storage adapter adopts a sibling `dougbot.db` before SQLite can create an empty database. Its WAL and shared-memory files move with it. Amended by ADR 9012: legacy files under `/var/lib/dougbot` are also recognized; outside the target directory they are copied and left in place rather than moved. This is a one-time compatibility adoption, not a second database format or a runtime migration service.

The visual identity uses the TALOS design tokens: obsidian background, zinc surfaces and borders, forged bronze as the one primary action color, light foreground, muted zinc secondary text, a 6 px base radius, Space Grotesk for display type, Geist for interface text and JetBrains Mono for code, logs and terminals.

## Consequences

- New installs use only TALOS names in documentation, compose files and deployment templates.
- Existing installs keep working while operators rename variables and files on their own schedule.
- Logs can report the compatibility path without exposing credentials.
- The rebrand does not change agent reasoning, prompt structure, tool permissions or messaging behavior. Existing prompt text keeps the same rules and shape; only the product name inside it changes, as it does everywhere else.
- `Doug` remains the name of the built-in right-hand agent persona; it is not the product name.
- Product domains, GitHub organizations, registries, store listings and hosted relays named `talos.app` / `TALOSAPP` / `ghcr.io/talosapp` are part of the target identity. Their public registration and migration are operational work outside this repository; until then they are forward-looking names, while legacy hosted endpoints that are explicit compatibility paths remain readable. In particular, the installer first asks `talos.app` for the compose file and can use the pre-rebrand install host only as a bootstrap mirror while that migration is unfinished.
