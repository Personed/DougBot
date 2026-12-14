# doug-0125: The server offers its own source

Status: accepted, on by default where the image carries the archive. 2026-12-03.

## Context

AGPL-3.0 section 13 asks whoever runs a modified version for users over a network to offer them its source. `SOURCE_URL`
names the official repository, which is by invitation (doug-0044): someone outside it follows the link and gets nothing.
The owner decided: the source is downloaded from the server itself; the repository stays private.

## Decision

1. The image carries `talos-source-<commit>.tar.gz`, the source of the commit it was built from, with its SHA-256.
2. `SOURCE_ARCHIVE` is `on` by default (`off` turns it off). The server then serves `/source/<name>` and
   `/source/<name>.sha256`, without an account, and `sourceUrl` in `GET /api/instance` points at it. `SOURCE_URL` keeps
   its other uses (update notes). Off, or without an archive of exactly `DOUG_COMMIT`, everything is as before and
   `/source/*` is a 404. A build with no archive at all is ordinary and logs no error; a broken or mismatched one does.
   Nothing here ever stops the server from starting.
3. The content comes from git, not from the build's context. The context has no `.git` (`.dockerignore`), lacks most of
   `docs/` and `deploy/`, and holds whatever sits untracked in a checkout. So `git archive --format=tar HEAD` goes into
   `.source-offer/commit.tar` before the build, and a stage of the Dockerfile (`scripts/source-offer.ts`) checks that it
   names `DOUG_COMMIT`, filters it and packs it. Every path that builds the image makes the export:
   `deploy/publish-image.sh`, `deploy/deploy.sh` and the CI's two image builds, each only for the commit it builds.
   Putting `.git` in the context was refused: gigabytes of history, one careless `COPY` from the published image.
4. What goes in is a list of top-level entries; CI's notes, coding agents' notes, design boards, env files, keys,
   certificates, caches, build outputs, `node_modules`, source maps and other customers' `clients/` folders stay out.
   A new top-level entry must join a list. `.github` stays out: the image is built by the `Dockerfile` and
   `deploy/publish-image.sh`, both in the archive, so rebuilding and installing need nothing from the workflows, which
   describe this repository's own runners, tokens and release channels.
5. The packer refuses (and so fails the build) on a key in a maker's format, unless it is a made-up test key listed by
   its hash; on a text of the house team (doug-0063); and on a name of a client, person or company the repository may
   not carry, in a file or in a path, kept only as SHA-256 hashes in `scripts/leak-names.ts`, the list the repository's
   own guard reads. Findings name the file and a hash, never the value. Tests run the same search over the repository.
6. Only the two addresses fixed at boot are served; a request's path is compared, never joined to a folder. The file is
   streamed from disk. A whole download counts: 10 an hour per address (an IPv6 one by its /64) and 120 an hour for
   everybody, then `429` with `Retry-After`. `HEAD`, the SHA-256 and a copy already current (`304`) count nothing.
7. Whoever uses the server over a network is offered the source where they are: `sourceDownload` in
   `GET /api/app/auth-config` (null when not offered) puts one quiet "Source code" link on sign-in and in the browser
   extension's options, and shows About (web and phone) on TALOS's own servers too, which otherwise hide it; the
   client's page (`/p/<token>`) gets the same link from its own data. About's source line reads `sourceUrl`.

## Consequences

An image built with the export grows by about the archive's size, on or off. A commit that carries a key, a house text
or a protected name no longer builds an image from any of these paths. A build that makes no export (a platform that
builds the repository by itself) ships no archive and keeps `SOURCE_URL`. Open for legal review: a server running a
private `clients/` folder (doug-0032) does not offer that folder; the phone and desktop apps are not offered by this
route; the exclusions of point 4 and the download limit.
