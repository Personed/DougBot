# ADR doug-0113: The desktop app is released from zimcontent/talos, with one updater key

- Status: accepted
- Date: 2026-12-03

## Context

Production (`talos.app`, `DESKTOP_RELEASES_REPO=zimcontent/talos`) serves the desktop builds that the Desktop
workflow of `zimcontent/talos` publishes. That repository holds the Apple secrets (Developer ID, App Store Connect
key) and the updater's private key. Releases 0.8.4 to 0.8.19 are all signed with it, and every installed app trusts
its public key (minisign id `7A0F2B5B27AB4282`).

Commit 3753747034 (0.8.14) had put another public key (`3DC4EBB760FB3A17`) in `tauri.conf.json`, believing the
private one was lost. It was not: it was in that repository's secrets. A build made from a tree with the second
key would be refused by every installed app, which installs an update only if its signature matches the key built
into the app.

## Decision

- `plugins.updater.pubkey` in `apps/desktop/src-tauri/tauri.conf.json` is the key of `7A0F2B5B27AB4282`. It changes
  only together with a plan for every installed app (an update signed by the old key that carries the new one), never
  as a side effect of a sync. `apps/desktop/test/updater-key.test.ts` holds it.
- The Desktop workflow releases from `zimcontent/talos` `main`, with `release = current` (below). It has no
  `RELEASE_DEPLOY_KEY` secret, so `fix`, `feature` and `major`, which push a version commit, stop at the first step
  with an error that says so.
- The `.dmg` is notarized and stapled as a file of its own (the `.app` inside already was): Gatekeeper checks a
  downloaded `.dmg` and rejects it without a ticket. The workflow fails the macOS job when the stapled `.dmg` does
  not pass `spctl`.
- The Windows installer is signed with Authenticode only when `WINDOWS_CERTIFICATE` (a base64 `.pfx`) and
  `WINDOWS_CERTIFICATE_PASSWORD` are set (osslsigncode, which runs on the Linux runner that builds it); without them
  it ships unsigned, as before. Our two sidecars are not re-signed. The publisher in Installed apps is "TALOS"
  (`bundle.publisher`); the registry key that remembers the install folder stays `Software\talos`
  (`installer.nsi` `MANUKEY`), so an upgrade still finds it.
- The macOS bundle asks for speech recognition in the Mac's own words (`NSSpeechRecognitionUsageDescription`, in every
  language), because the site's dictation falls back to the browser's recognition, which ends a WebKit app without it.
  There is no camera key: nothing in the app opens a camera.
- The update endpoint answers 204 when the app's `current` version is the newest or past it, and the download route
  passes `Range` through (`Accept-Ranges: bytes`, 206, 416).

## How a release is made (0.8.20 as the example)

1. Our change reaches `TALOSAPP/talos` `main` by pull request.
2. It reaches `zimcontent/talos` `main`. The daily "Acompanhar o oficial" workflow does it, but its token cannot write
   `.github/workflows/`, so when the change touches the Desktop workflow a person does it:

   ```sh
   git fetch origin && git fetch zim --tags
   git switch -c sync/oficial-<sha7> zim/main
   git merge origin/main        # the versions and the key are the same on both sides: nothing to resolve there
   git push zim sync/oficial-<sha7>
   gh pr create -R zimcontent/talos --base main --head sync/oficial-<sha7> --title "Atualização do oficial (TALOSAPP/main <sha7>)"
   ```

   Merge it (the gate runs on the pull request).
3. The version commit, as for 0.8.19 (pull request #310): a branch `release/desktop-0.8.20` from the new `main` that
   changes the `version` line in `apps/desktop/package.json`, `apps/desktop/src-tauri/Cargo.toml` and
   `apps/desktop/src-tauri/tauri.conf.json` to `0.8.20`, titled `chore(desktop): 0.8.20`, merged by pull request.
   `bun.lock` is not touched: it keeps an old workspace version and `bun install --frozen-lockfile` accepts it.
4. The notes are the `## 0.8.20` section of `apps/desktop/RELEASE_NOTES.md`, read by the workflow. Write it first.
5. Dispatch it, on `main`, for every system:

   ```sh
   gh workflow run desktop.yml -R zimcontent/talos --ref main -f release=current -f platforms=all
   ```

   The `version` job tags `talos-desktop-v0.8.20` on that commit with the notes as the tag's message (with its own
   token, no deploy key), the `server`, `macos`, `windows` (x64, arm64) and `linux` (x64, arm64) jobs build, and
   `publish` makes the release. The macOS job takes about 35 minutes (two notarizations).
6. The server reads the release within five minutes (`/api/desktop/latest`); installed apps update at their next check.
   Check `GET https://talos.app/api/desktop/update?target=darwin&arch=aarch64&current=0.8.19` answers with 0.8.20,
   and with `current=0.8.20` answers 204.

A run whose builds failed leaves its tag with no release; the next `current` run takes it over. A release that is
already published cannot be run again: bump the version.

## Consequences

- A version bump is a pull request on `zimcontent/talos`, not a button. Adding a `RELEASE_DEPLOY_KEY` there would
  bring back `release = fix`.
- The `.dmg`'s window is drawn by `apps/desktop/scripts/dmg-art.ts` (720×500, the team's bots in `apps/desktop/art/dmg`).
  Its layout was checked on Linux only; the first release shows it on a Mac.

## Addendum 2026-12-09: downloads from the public mirror

A person downloading the app from the site waited on this server passing a 400 MB `.dmg` on from the private release.
Every release is also mirrored to the public `TALOSAPP/talos` Releases, so `GET /api/desktop/download/...` now
answers a whole download with a redirect to GitHub's own address for the file there (`DESKTOP_DOWNLOADS_REPO`,
`createDownloadMirror` in `apps/server/src/routes/desktop.ts`), when the mirror has the file with the private release's
size. A file the mirror lacks (older builds, a mirror that hasn't run yet), a ranged request and a mirror that doesn't
answer keep being streamed from here; `DESKTOP_DOWNLOADS_REPO=off` streams everything. The links the site and the apps
hold don't change, and the checksums still come from the private release. The Electron updater's feed
(`/api/desktop/electron-update/...`) is unchanged.
