# doug-0159: Images from a plan

Status: accepted (2026-12-08)

## Context

An agent's `generate_image` was paid only in credits from the workspace's wallet (doug-0011, doug-0135). People who
already pay for ChatGPT (Codex) or Gemini asked whether TALOS could draw with that subscription instead of buying
credits. Both CLIs already run on connected computers under a person's own sign-in (ADR 0041, ADR 0059), and the
runner already has one way to ask a plan for one answer with nothing else switched on: `brain.route` (ADR 0074,
`GEMINI_ROUTE_PROTOCOL`). Codex has its own image tool (`image_generation`), and the Antigravity CLI has
`generate_image`.

## Decision

1. Each agent has `media_image_via` (`EXTRA_COLUMNS`): `wallet` (default), `codex` or `antigravity`. Whoever manages
   the agent picks it in Configurações › Imagens e vídeos ("Gerar imagens com"). The choice is shown on every server,
   with or without the wallet; the credit rows only where the wallet is.
2. `brain.route` gets `image` (`PLAN_IMAGE_PROTOCOL`, 83). The runner draws one picture and answers it inline
   (`image: { base64, contentType }`, at most `PLAN_IMAGE_MAX_BYTES`), in `PLAN_IMAGE_TIMEOUT_MS`:
   - Codex: `codex exec --ephemeral --ignore-user-config -s read-only` with every feature a route turns off except
     `image_generation`, in an empty folder. The newest picture in `$CODEX_HOME/generated_images` since the start (or
     one its events name) is the answer, taken out of that folder.
   - Gemini: `agy` in a home made for this picture alone (as a Gemini route), as an agent whose only tool is
     `generate_image`; whatever it saved is inside that temporary folder, removed after.
   Everything else about a route holds: one per sign-in at a time (`busy`), a key sign-in refused, the agent's own
   user in system mode, the CLI's switch on the computer. Claude plans draw nothing.
3. The engine picks the seat (`planImageSeats` in `packages/engine/src/media-plan.ts`): the agent's own brain when it
   thinks on that plan, then the signed-in accounts of that kind of the person whose AI it thinks with, in their order
   of use, that serve it and have room. A seat that is away, paused, too old, switched off or busy is passed over; the
   agent is told why none drew. The plan's usage is recorded as the agent's (`recordPlanUsage`).
4. The picture is a Drive file like a wallet's, and a `media_generations` row with 0 credits and the plan's kind as its
   model, so it shows on the Mídia page and never counts against the monthly allowance. No approval: nothing is spent.
5. Videos stay the wallet's. A plan's picture takes no reference images yet (the tool says so).

## Consequences

- A self-hosted server with no wallet can still give its agents pictures, on the owner's own subscription.
- How each CLI saves a picture is its own detail; the runner reads the result from where the CLI keeps it and falls
  back to what its events name. A new CLI version that moves it fails with "made no picture", not silently.
- The plan's own image limits apply; a refused picture says the plan's words back.
