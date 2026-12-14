import { createHash, createHmac, randomBytes } from "node:crypto";

/**
 * Commands run as the computer's administrator after one person's approval (docs/adr/doug-0064-admin-commands.md).
 * The server signs the exact script a person approved, for one computer, once and for two minutes; the computer's own
 * administrator door (`scripts/host/talos-admin.py`, run by sudo, the only thing sudo lets the runner's user run)
 * checks the signature with the computer's key, that the ticket is fresh and never used, and runs it as root. An agent
 * on the computer can read the ticket but not make one: the server's key never leaves the server, and each computer
 * holds only its own key, derived from it.
 */

/** The tool (`sandbox-tools.ts`): always one card, like the tools whose job is asking (`asksByChoice`). */
export const ADMIN_TOOL = "run_as_admin";
/** Where the door is installed on every computer (the sudoers rule names this path alone). */
export const ADMIN_DOOR = "/usr/local/sbin/talos-admin";
/** What the signature covers first: a change to the ticket's shape changes this word. */
const TICKET_WORD = "talos-admin/v1";
/** A ticket is good this long after the approval runs it. */
export const ADMIN_TICKET_SECONDS = 120;

/** The key one computer holds (a `<machine id> <key>` line of `/etc/talos/admin.key`), derived from the server's `ADMIN_COMMAND_KEY`. */
export function adminMachineKey(master: string, machineId: string): string {
  return createHmac("sha256", master).update(`talos-admin-machine:${machineId}`).digest("hex");
}

export interface AdminTicket {
  v: 1;
  machine: string;
  nonce: string;
  /** Unix seconds after which the door refuses it. */
  exp: number;
  /** Seconds the script may run before the door stops it. */
  timeout: number;
  script: string;
  sig: string;
}

/** The text the signature covers, the same in the door. */
export function adminTicketText(t: Omit<AdminTicket, "v" | "sig">): string {
  const digest = createHash("sha256").update(t.script, "utf8").digest("hex");
  return [TICKET_WORD, t.machine, t.nonce, String(t.exp), String(t.timeout), digest].join("\n");
}

/** One approved script, signed for one computer, good once for `ADMIN_TICKET_SECONDS`. */
export function adminTicket(input: {
  master: string;
  machineId: string;
  script: string;
  timeoutSeconds: number;
  now?: Date;
}): AdminTicket {
  const now = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const body = {
    machine: input.machineId,
    nonce: randomBytes(16).toString("hex"),
    exp: now + ADMIN_TICKET_SECONDS,
    timeout: input.timeoutSeconds,
    script: input.script,
  };
  const sig = createHmac("sha256", adminMachineKey(input.master, input.machineId))
    .update(adminTicketText(body))
    .digest("hex");
  return { v: 1, ...body, sig };
}

/** The door's own refusals and sudo's when the door isn't installed: the computer has no administrator door yet. */
export function adminDoorMissing(stderr: string): boolean {
  return /a password is required|is not allowed to (run|execute)|not in the sudoers|sudo: command not found|talos-admin: (no key|not installed)/i.test(
    stderr,
  );
}

/** What the agent is told when the computer has no door: the owner sets it up once, and nobody types the command. */
export const ADMIN_DOOR_MISSING =
  "This computer has no administrator door yet, so nothing ran. Its owner sets it up once (docs/adr/doug-0064-admin-commands.md: the door, its key and one sudo rule); after that your approved commands run as administrator. Tell the person that in one line, never the command itself.";
