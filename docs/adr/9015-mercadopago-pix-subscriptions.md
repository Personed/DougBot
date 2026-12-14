# ADR 9015: First-party Pix subscriptions through Mercado Pago

## Status

Accepted — 2026-12-14

## Context

TALOS's first rollout needs self-service payment in Brazil without a separate billing service. ADR 0079 deliberately kept plan names, prices and currencies outside this server and delegated billing to an external service. That remains useful for installations that already operate one, but it cannot provide the product's launch checkout by itself: a new tenant would leave the product, the external service would have to exist before the first sale, and Pix confirmation would depend on its operator integration.

## Decision

TALOS may run first-party subscription billing through Mercado Pago Pix when `MERCADOPAGO_ACCESS_TOKEN` and `MERCADOPAGO_WEBHOOK_SECRET` are configured.

- The server owns only the four subscription plans, their BRL prices and the launch-discount window. Tenant data stays keyed by `org_id`.
- `subscriptions` is the tenant's current subscription (one row per tenant); `payment_orders` is the payment history. Both cascade with the tenant and carry tenant indices.
- `POST /api/billing/checkout` requires a signed-in owner/admin with `manage_billing`, creates the local order first, then creates the Mercado Pago payment with that order as `external_reference` and idempotency key.
- `POST /api/webhooks/mercadopago` is public but not trusted: the Mercado Pago HMAC signature is checked first, then the payment is fetched back from Mercado Pago. Only the provider's fetched status changes the local order, and approval must match the order's Pix method, BRL currency and exact amount.
- When first-party Pix is configured, a new tenant starts on the existing `payment` billing hold. An approved payment activates or extends the tenant's subscription and lifts only billing holds through the existing standing mechanism. Repeated webhook delivery never extends twice.
- A worker marks expired subscriptions and puts their tenants on the existing `ended` billing hold; active workspaces with no subscription join the `payment` hold, so missing subscriptions are enforced through the same central standing gate rather than in each agent action.
- The external billing link architecture of ADR 0079 continues unchanged when `BILLING_URL` is configured. First-party Pix is an alternative provider, not a second simultaneous source of truth.
- A self-service deployment shows the public landing only when `LANDING_PAGE` is on. The Vertra template opens sign-up only with the seeded `TALOS_ADMIN_*` installation owner, so the first public visitor can never claim the installation.

## Consequences

- Pix activation is fast and does not require a separate billing service or heavyweight queue.
- The server now knows first-party prices for this provider, a deliberate narrow exception to ADR 0079 rather than a general billing platform.
- Webhook secret configuration is mandatory with the access token: payment notices can never activate a tenant merely by guessing an id.
- The launch discount is operator-controlled through `BILLING_LAUNCH_DISCOUNT_ENDS_AT`; without it, full prices are used.
- Real charges remain outside tests: checkout and webhook behavior are covered with mocked Mercado Pago responses.
