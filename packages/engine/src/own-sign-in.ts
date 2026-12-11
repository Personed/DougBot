import { OWN_SIGN_IN_SALT } from "@talos/adapters";
import type { schema } from "@talos/db";
import { sha256 } from "./crypto";

/*
 * The computer's own Claude sign-in and the accounts added on that computer, as one account where they are the same
 * Claude account (docs/adr/doug-0009-own-sign-in-falls-to-an-account.md, addendum 2026-11-27). The runner reports
 * the own sign-in's email and organization only as fingerprints (`RunnerExecutorInfo.account`); the same fingerprint
 * of an account's email (and organization, where both are known) says it is that sign-in.
 */

/** The runner's `ownSignInPrint`, computed here: the first 32 hex characters of a salted SHA-256. */
export const ownSignInPrint = (value: string) => sha256(`${OWN_SIGN_IN_SALT}:${value}`).slice(0, 32);

type AccountRow = Pick<
  typeof schema.machineAccounts.$inferSelect,
  "id" | "machineId" | "kind" | "provider" | "email" | "providerOrgId" | "createdBy" | "status" | "createdAt"
>;

/**
 * The account the computer's own Claude sign-in is: one its pairer added there (their own sign-in is theirs), of
 * Claude Code with no coding plan, listed (active or signed out), with the email the runner fingerprinted and, where
 * both say one, the same Claude organization. The oldest when several logins match. Null when the runner didn't say
 * (an older one, signed out) or none matches: then it is a sign-in of its own.
 */
export function ownSignInAccount<T extends AccountRow>(
  machine: { id: string; pairer: string | null; executors: schema.MachineExecutors | null | undefined },
  accounts: Iterable<T>,
): T | null {
  const own = machine.executors?.claude;
  if (!own?.account || !machine.pairer) return null;
  const found = [...accounts]
    .filter(
      (a) =>
        a.machineId === machine.id &&
        a.kind === "claude_code" &&
        !a.provider &&
        a.createdBy === machine.pairer &&
        (a.status === "active" || a.status === "signed_out") &&
        a.email &&
        ownSignInPrint(a.email.trim().toLowerCase()) === own.account &&
        (!own.accountOrg || !a.providerOrgId || ownSignInPrint(a.providerOrgId) === own.accountOrg),
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  return found[0] ?? null;
}
