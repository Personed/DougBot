# Agents' mailboxes: the Cloudflare Email Worker

Gives every agent of a TALOS server an address of its own (`vendas@agents.example.com`). Each message that arrives
wakes the agent through its mailbox's routine. Why it works this way: [doug-0134](../../docs/adr/doug-0134-agent-mailbox.md).

```
sender ──SMTP──▶ Cloudflare Email Routing (catch-all) ──▶ this Worker ──signed POST──▶ TALOS /api/webhooks/agent-mail
                                                             │ server down?
                                                             └──▶ R2 bucket, tried again every 5 minutes for 3 days
```

## Install

You need a domain (or subdomain) on Cloudflare, an API token and `node` with `npx`.

```bash
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… \
  ./install.sh --domain agents.example.com --server https://talos.example.com
```

The token needs Workers Scripts, Workers R2 Storage, Email Routing Rules, Email Routing Addresses, Zone Settings and
DNS (edit) on the zone, and Zone (read). The script:

1. finds the zone of the domain,
2. publishes this Worker with `TALOS_URL`, makes its bucket and sets `TALOS_SECRET`,
3. turns Email Routing on (a subdomain gets its own MX and SPF records),
4. points the zone's catch-all at the Worker (it stops if the catch-all already goes somewhere else, unless `--force`),
5. checks that the server answers,

then prints two lines for the server's `.env`:

```
AGENT_MAIL_DOMAIN=agents.example.com
AGENT_MAIL_SECRET=…
```

Restart the server. On an agent's page, under its access, **Caixa de e-mail** creates the address.

## Replies

Agents reply through the server's own email sender (`MILLIONSEND_API_KEY` or `SMTP_URL`), as the agent's address.
That provider must be allowed to send as the domain (SPF and DKIM set there). Without it, agents read their mail but
can't reply, and the card says so.

## What the Worker keeps

Nothing but a message the server couldn't take yet. Every message goes to the server untouched, signed with
HMAC-SHA256 over the time, a delivery id, the recipient and the body's hash. An address no agent has is bounced.
