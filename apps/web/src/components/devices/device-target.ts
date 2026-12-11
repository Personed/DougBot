import type { AppNotification } from "@talos/client";
import { deviceNoticeOf } from "@talos/client/lib/devices";

/** Where a device notice opens: the phone's or computer's page, or the list for a computer asking to join. */
export function deviceTarget(n: AppNotification): string | null {
  const d = deviceNoticeOf(n);
  if (!d) return null;
  if (d.phoneId) return `phones/${d.phoneId}`;
  if (d.machineId && d.kind !== "device.join_request") return d.machineId;
  return "";
}
