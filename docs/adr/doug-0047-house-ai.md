# doug-0047: The house AI, the last stand-in

Status: accepted. This instance's own. 2026-11-20. Builds on ADR 0007 (keys and the Model Gateway), ADR 0137 §7 (the
right hand never without an AI), doug-0003 (accounts standing in, addendum 2026-11-20, items 7 and 8), doug-0002 (the
WhatsApp agent), doug-0011 (media paid in credits) and doug-0036 (the house voice).

## Context

The owner's rule (doug-0003, addendum 2026-11-20): a person never stays without an AI, and the person's own fallbacks
always come first. The Doug and the WhatsApp agent now go through the agent's own AI, the person's other accounts and
the workspace's API key before giving up. When all of those fail at once (the plans at their limits, the computers
away, no key or a key out of credit), the operation still stops. The owner's idea: "an AI of ours, so the person can
pay per use with credits and not stop their operation".

## Decision

1. **What it is.** DeepSeek Flash (`deepseek-flash`) on this server's own key, `HOUSE_AI_DEEPSEEK_KEY`, paid by the
   workspace in Zim Mídia credits by the token, from the same wallet as images, videos and the house voice. It exists
   only where the server has the key and the wallet (`ZIM_MEDIA_URL`, `ZIM_MEDIA_SECRET`).
2. **Off until turned on.** Each workspace turns it on (`organization_settings.house_ai`, `configure`) and may set a
   monthly limit in credits (`house_ai_monthly_credits`; null: only the wallet). Settings › Usage
   (`HouseAiCard`), and from the Doug's no-AI card itself ("Turn on the reserve AI", `houseWayOut`), for who may change
   it. Changes are in the audit log (`house_ai.changed`).
3. **Last, and only for these two.** The last step of the Doug's chain (`rightHandStandIn`, after the workspace's key;
   also mid-turn through `rightHandKey`) and of the WhatsApp agent's (`thinkOnce`, step (d), before handing the
   conversation to its people). Nowhere else: no other agent thinks with it. It answers only while it is on, the month's
   credits are under the limit and the wallet has credits (`houseAiState`: `ready`); otherwise the chain goes on as
   before (the Doug's no-AI card, WhatsApp's hand-over).
4. **Through the Model Gateway.** The agent thinks as `houseThinker`: the API brain, `deepseek-flash`, and
   `credentialId` `HOUSE_AI_CREDENTIAL`, which only the gateway reads (`resolveKey`, `hasModelCredential`), so budget
   reservation, the person's limit and usage recording are those of any API call. Its usage rows are `billed_to`
   `house` (never `platform`: the platform cap doesn't count them). A run the house AI stood in for keeps it when it
   resumes (`transcript.house`) only while the workspace's own key still can't think: the wallet never pays for what the
   key can.
5. **Charged once, by the call.** After each call `chargeHouseAi` writes `house_ai_uses` (the usage row's id, the
   workspace, the agent) and charges the wallet (`ZimMedia.chargeAi`, `POST /v1/wallets/:org/ai` on the service) with
   that id as its idempotency key, beside the run (the reply never waits on the wallet), tried three times like the
   house voice. The row keeps the call's tokens, so a call the wallet didn't take then (the service down) is charged by
   the workers' `houseAiCharges` sweep (`settleHouseAiCharges`, every 10 minutes, calls older than 5 minutes and newer
   than 30 days), with the same key: a call is never free and never paid twice. The service charges whole credits and keeps the fraction for the next call, so a call never costs more
   than its tokens; the balance never goes below zero. The month's credits for the limit are summed from
   `house_ai_uses`; a reset keeps them, as usage.
6. **Said.** The line under the reply names it in the reader's language (`houseAi.via`: "a IA reserva do TALOS",
   "TALOS's reserve AI"; the line's `house` param, `standInVia`), like any stand-in; `HOUSE_AI_LABEL` is only the
   server's English fallback. The phone has the same card in Uso and the same offer on the no-AI card. Where it is on but can't answer, the Doug's no-AI card says why (no credits, the month's limit) with
   the way to buy credits (the Mídia page).

## Consequences

- An operation can keep running with every AI of its own down, at a price per use the workspace sees and caps.
- The price lives in the Zim Mídia service (credits per million tokens, `AI_CREDITS_PER_MTOK_*`), like every other
  price there; this server knows none.
- The monthly limit sums the credits the wallet took: while the service is down, calls not yet charged don't count,
  so a long outage can pass the limit by what those calls cost once they are charged.
- The service must answer `POST /v1/wallets/:org/ai` before a server with the key turns it on.
