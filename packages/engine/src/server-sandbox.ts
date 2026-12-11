import type { SandboxLauncher } from "@talos/adapters";
import type { Database } from "@talos/db";
import { issueManagedMachine, listMachineRequests } from "./machine-provisioning";

/**
 * A workspace's computer that this server starts itself (`MACHINE_PROVISIONING=server`,
 * docs/adr/doug-0068-agent-as-cli-session.md, addendum 2026-11-27), so the CLI engine works for a workspace with no
 * computer of its own. The same requests as `external` (every active workspace without a ready computer, oldest
 * first): for each, the workspace's managed computer and a single-use code (`issueManagedMachine`), and a runner
 * started on this host with it (`SandboxLauncher`). Its first hello makes the computer ready
 * (`onManagedMachineHello`), as for any provisioned computer. A runner already started and still running is left
 * alone; one that failed to pair, or exited, is started again on the next tick with a new code.
 */
export async function provisionServerSandboxes(
  deps: { db: Database; launcher: SandboxLauncher; now?: () => Date },
  limit = 20,
): Promise<{ started: string[] }> {
  const page = await listMachineRequests(deps.db, "server", { limit });
  const started: string[] = [];
  for (const request of page.requests) {
    if (deps.launcher.running(request.orgId)) continue;
    const issued = await issueManagedMachine(
      { db: deps.db, ...(deps.now ? { now: deps.now } : {}) },
      request.orgId,
    ).catch(() => null);
    if (!issued) continue;
    await deps.launcher.launch({ orgId: request.orgId, enrollCode: issued.enrollCode });
    started.push(request.orgId);
  }
  return { started };
}
