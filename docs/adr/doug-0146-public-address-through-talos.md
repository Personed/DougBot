# doug-0146: A public address through TALOS, without Tailscale

Status: proposed (2026-12-07) · This instance's own · Builds on ADR 0066 §7 (the server here and its reach), doug-0121
(the setup joins Tailscale), doug-0061 (Google sign-in through TALOS's site) and doug-0135 §5 (an installation's
identity at TALOS's relay)

## Context

A server that runs on a person's own computer (the desktop app's "Run TALOS on this PC", ADR 0066 §7) or on a machine
with no domain (the one-command install, ADR 0060) has no address the rest of the team can open. Today the only way to
give it one is the person's own Tailscale: `tailscale serve` shares the server on their tailnet at
`https://<device>.<tailnet>.ts.net`. Every person who wants to open it, phones included, must install Tailscale, sign in
to the same tailnet and keep it connected.

That is where people stop. A colleague invited to the workspace can't open the invitation's link without joining the
owner's tailnet first; the owner has to invite them there too, in another product; a phone with Tailscale off gets a page
that never loads. And when the tailnet's own pieces fail (its DNS off, its HTTPS certificate not yet issued, the tool
out of its usual folder), the desktop app's cover could only say "Connect Tailscale" (fixed to say what it knows in
#391, but the person is still stuck).

agentes.chat never had this problem because its server is in the cloud and a person's computer only dials out to it
(ADR 0025). A self-hosted server is the other way round: the people dial in to it. TALOS stays self-hosted (the
server and its data stay on the person's machine; TALOS is not a SaaS), so the server can't move to the cloud. What
can move is the direction of the connection: the server dials out, as a runner does, and TALOS's side carries the
people's requests back through that connection.

The owner's decisions (2026-12-07): the easiest way for a team to join wins; the addresses live on a domain of their
own, never under `talos.app`; any installation may have one, held by limits rather than by approval.

## Decision

### 1. What a person sees

- **Desktop app.** The reach switch (Setting it up and Preferences › Servers) offers two ways: **From anywhere**
  (default when reach is turned on) and **Only on my Tailscale network** (today's behaviour, kept). From anywhere
  needs nothing installed and no account: within seconds the server answers at `https://<name>.<TUNNEL_DOMAIN>`, and
  the card shows that address with its QR code.
- **Invitations.** Every invitation link and the workspace link are on that address, so the team's way in is: open
  the link (or scan the QR code), **Continue with Google** (doug-0061's relay already accepts any `https://` origin),
  and they are in the workspace. On a phone, the link opens the app with this server chosen
  (`agenteschat://connect?server=…`, ADR 0066), or the site.
- **One-command install.** The setup asks "How will people open it?" with From anywhere first, then a domain of one's
  own, then Tailscale (doug-0121), so a VPS without a domain is reachable at once.
- The name is the server's own (`ana`, from the owner's name or the workspace's, made unique by TALOS's side), and
  can be changed once a week in Preferences.

### 2. The address: Cloudflare Tunnel on a domain of its own

- TALOS's account at Cloudflare holds a separate domain for these addresses, `TUNNEL_DOMAIN`, never `talos.app` or
  a subdomain of it: a server anyone may modify must not be able to set cookies on TALOS's own site or borrow its
  name for phishing. Candidates free on 2026-12-07: `talos.link`, `talos.run`, `talos.host` (the owner buys one).
- Each installation gets one remotely managed Cloudflare Tunnel and one proxied DNS record
  `<name>.<TUNNEL_DOMAIN>` → `<tunnel id>.cfargotunnel.com`, its ingress `http://127.0.0.1:<the server's port>`.
  Cloudflare's universal certificate covers the first-level names; nothing on the server handles TLS.
- The server runs `cloudflared tunnel run --token <token>` as a child process of its own (the shape of Firecrawl Local,
  `startFirecrawlLocal`: a clean environment, restarted when it ends, its process group ended on close), in the image
  and in the desktop app's bundled server alike. The binary is pinned by version and checksum: the image installs it;
  the desktop app downloads it on first use into its data folder.
- While the tunnel runs, `PUBLIC_URL` is that address: the same move the desktop app already does for Tailscale
  (`moveAddress`, the window signing in again), the server list entry following it.
- Cookies: a sibling name under `TUNNEL_DOMAIN` could set a cookie on the whole domain. The domain goes on the Public
  Suffix List once it qualifies; until then (and after) a server reached on it names its session cookies with the
  `__Host-` prefix, which no sibling can set or overwrite.

### 3. TALOS's tunnel relay (`TUNNEL_RELAY_SERVE=on`, only on TALOS's site)

`apps/server/src/routes/tunnel-relay/`, mounted at `/api/tunnel-relay/v1`, server to server. It holds the Cloudflare
API token (`CLOUDFLARE_TUNNEL_API_TOKEN`, permissions: Cloudflare Tunnel edit on the account, DNS edit on
`TUNNEL_DOMAIN` alone) and `CLOUDFLARE_ACCOUNT_ID`; no installation ever sees it.

- **Identity** as doug-0135 §5: `POST instances` registers an installation (limited per address and in total), every
  other call carries `Authorization: Bearer <id>.<secret>`; a separate registration from the wallet's, so one can be cut
  off without the other.
- `PUT tunnel { name? }` makes or returns the installation's tunnel: creates it at Cloudflare, sets its ingress, adds
  the DNS record, and answers `{ url, token }`. One tunnel per installation; a name taken, reserved (`www`, `api`,
  `admin`, `login`, TALOS's product names…) or offensive is refused with a suggestion. `DELETE tunnel` removes the
  record and the tunnel.
- The installation keeps the token sealed (`instance_tunnel`, as the wallet relay's credentials), never in `.env`.
- A tunnel unused for 30 days (no connection from its `cloudflared`, read from Cloudflare's connections API by an
  hourly tick) is deleted; the installation makes a new one the next time it starts it, with the same name when free.

### 4. Limits and abuse

- One tunnel per installation; registrations limited per address and per day.
- The operator API lists tunnels with their installation and can suspend one (the DNS record removed, the
  installation told `suspended`), the way `blocked_at` cuts off the wallet relay. A suspended tunnel shows the owner why
  in Preferences, and Tailscale stays available.
- The tunnel serves the TALOS server only: its ingress is the server's port and nothing else, set by the relay (a
  remotely managed tunnel's routes are the relay's, not the installation's).
- Cloudflare's own limits (tunnels per account, DNS records per zone on its plan) are read before launch and watched
  by the relay; past them the relay answers `capacity` and the app offers Tailscale, never a broken address.

### 5. Privacy

The people's traffic to a server on this address passes through Cloudflare, which terminates TLS. That is said where
the person chooses: From anywhere says the connection goes through Cloudflare, Only on my Tailscale network says it
stays between the person's devices. TALOS's relay never sees the traffic, only that a tunnel exists, its name and its
installation.

### 6. Configuration

- On an installation: `PUBLIC_TUNNEL` (`off` default in the image, `on` when the setup or the desktop app chose From
  anywhere), `TUNNEL_RELAY_URL` (default `https://talos.app`).
- On TALOS's site: `TUNNEL_RELAY_SERVE`, `TUNNEL_DOMAIN`, `CLOUDFLARE_TUNNEL_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
- All in `packages/config/src/schema.ts`, then `bun run docs:env`.

## Consequences

- A team joins a self-hosted TALOS with a link and a Google account: no Tailscale, no other product, phones
  included. Tailscale stays for those who want the traffic only between their own devices.
- The server stays on the person's machine with its data; TALOS only holds the name and the tunnel.
- TALOS owns a second domain and its name's reputation: abuse is handled by suspending tunnels.
- The desktop app downloads one more pinned binary (`cloudflared`) on first use of From anywhere; the image carries it.

## Follow-ups

1. The owner buys `TUNNEL_DOMAIN` in TALOS's Cloudflare account and makes the API token with the two permissions
   above.
2. The relay (§3) and its operator routes; then the server's `cloudflared` child and `PUBLIC_TUNNEL`; then the
   desktop app's switch with the QR code; then the setup's question.
3. The Public Suffix List request once the domain qualifies.
