# 0277. Ephemeral remote sandbox for agents without a computer

- Status: Proposed
- Date: 2026-12-12
- Amends: ADR 0021 (sandbox tools can run in a remote, short-lived environment when the agent has no computer)

## Context

An agent with no connected computer cannot run its sandbox tools. Running scripts in the TALOS server process or container would give agent code the server's environment and is not an acceptable fallback. A remote sandbox provides an isolated place for one call without making a computer permanent.

## Decision

1. `REMOTE_SANDBOX=off|e2b` is off by default. E2B mode requires the server-only `E2B_API_KEY`; `E2B_TEMPLATE` defaults to `base`, and `E2B_SANDBOX_TIMEOUT_SECONDS` defaults to 120 (30–900).
2. `withSandbox` keeps mission, explicitly named and assigned connected computers first. Only its final no-computer fallback may open E2B. A fresh sandbox is opened for that tool call, passed to the existing sandbox-tool callback, and deleted in `finally`; E2B's own timeout is the final backstop.
3. TALOS uses native `fetch`, not the E2B SDK. It follows the E2B JS SDK's Connect process envelopes and envd filesystem endpoints. The API key is used only by TALOS for create/delete; the sandbox access token stays in the server-side adapter and is never placed in the sandbox environment or returned to the agent.
4. The existing `sandbox:run` Tool Gateway scope, command refusal checks, approvals, and audit path apply unchanged. Ephemeral calls are audited as `sandbox.exec`. Vault keys, computer secrets, and machine file-transfer operations are unavailable in E2B.
5. Process output is capped by the shared sandbox limits; file reads and writes are bounded. The provider rejects paths outside the sandbox's workspace and bounds command time by the configured E2B lifetime.
6. Tools describe that each call starts fresh and files do not persist. Agents should save durable results to Drive with `create_artifact`.
7. The existing agent computer endpoint reports whether E2B is configured. The Work screen lets an admin grant or revoke `sandbox:run` for an agent without a computer; the backend still checks the scope on every tool call.


## Addendum 2026-12-13

Strict hosted multi-tenant mode (`docs/adr/9014-strict-multi-tenant-isolation.md`) intentionally narrows the fallback
order above: with strict `REMOTE_SANDBOX=e2b`, script and terminal execution never uses a mission, assigned or
person-named connected computer, even when one exists. E2B is then the sole server-side executor. The non-strict
behavior described here is unchanged for self-hosted installations.

## Consequences

- Agents without a computer can run short code and use sandbox file tools without executing code in the TALOS process or container.
- Files and processes disappear when the call ends; a later tool call starts from a clean E2B environment.
- Connected-computer behavior remains unchanged. An explicit computer or a mission computer never silently falls back to E2B.
- E2B is an optional external service and its API key is never exposed to agents or clients.
