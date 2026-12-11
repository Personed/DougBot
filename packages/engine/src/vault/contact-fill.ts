/**
 * A Vault contact for a `fill_contact` step of a plan on a web page (ADR 0144 §12): the agent's browser, the person's
 * own, and the Doug's `web_task`. The same rule as every use of the Vault: "See the Vault" for the agent, and the
 * contact usable by this run (`vaultPersonOfRun` and `runAccess`), read again at the step that fills it. Its use is
 * recorded on the item and in the audit log once something was written, with the page's origin, never a value.
 */
import { grantedScopeKeys, isAllowed, toolAccess, VAULT_LIST_TOOL, VAULT_READ_SCOPE } from "../tools/scopes";
import type { ToolContext } from "../tools/types";
import { vaultContactForRun } from "./agents";
import { VaultRefusal } from "./refusals";
import type { VaultContactFields, VaultDeps, VaultRun } from "./service";
import { recordVaultUse } from "./uses";

/** A contact ready to fill with, for one step. */
export interface PlanContact {
  fields: VaultContactFields;
  /** Something of it was written on the page at `url`. */
  used(url: string | null): Promise<void>;
}

/** Why a contact can't be used here, when the agent may not use the Vault at all. */
const NOT_GRANTED =
  'You may not use the Vault ("See the Vault" is off for you). Ask for it with request_permission, or ask the person for the details the form needs.';
/** A contact the run can't use: the same words whether it exists or not (ADR 0144). */
const NO_SUCH_CONTACT =
  'No Vault contact like that is shared with you for this request. Look with vault_list(kind: "contact"), or ask the person for the details the form needs.';

/** Whether the agent holds "See the Vault", which reading and filling a contact need. */
export async function maySeeVault(ctx: Pick<ToolContext, "db" | "orgId" | "agentId">) {
  const granted = await grantedScopeKeys(ctx.db, ctx.orgId, ctx.agentId);
  return isAllowed(toolAccess(granted, { name: VAULT_LIST_TOOL, scope: VAULT_READ_SCOPE }));
}

/** The contact a step names, checked for this run now; or why it can't be filled (the agent reads it). */
export async function contactForPlan(
  vault: VaultDeps | undefined,
  ctx: ToolContext,
  id: string,
): Promise<PlanContact | string> {
  if (!vault) return "The Vault isn't available on this server: ask the person for the details the form needs.";
  if (!(await maySeeVault(ctx))) return NOT_GRANTED;
  const run: VaultRun = { orgId: ctx.orgId, agentId: ctx.agentId, runId: ctx.runId };
  try {
    const fields = await vaultContactForRun(vault, run, id);
    return {
      fields,
      used: (url) => recordVaultUse(vault, run, id, { action: "fill", ...(url ? { origin: url } : {}) }),
    };
  } catch (error) {
    if (!(error instanceof VaultRefusal)) throw error;
    return error.code === "not_found" || error.code === "not_shared" ? NO_SUCH_CONTACT : error.message;
  }
}
