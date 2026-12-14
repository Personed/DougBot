import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { en } from "@talos/i18n";

/*
 * AI governance's words (docs/adr/doug-0152-auditable-ai-governance.md, part 2) are typed loosely in `en` (any
 * `aiGov.…` key is a string, `packages/i18n/src/ai-gov.ts`), so the type checker no longer catches a key that
 * doesn't exist. This does: every `aiGov.…` key the screens name, and every member of each family they build a key from.
 */

const SRC = join(import.meta.dir, "../src");
const FILES = [
  ...readdirSync(join(SRC, "components/governance"))
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => join(SRC, "components/governance", f)),
  join(SRC, "components/ApprovalsLevelDialog.tsx"),
  join(import.meta.dir, "../../../packages/client/src/lib/errors.ts"),
];

const lookup = (key: string): unknown =>
  key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);

const FAMILIES: Record<string, readonly string[]> = {
  "aiGov.classes": [
    "email",
    "files",
    "calendar",
    "finance",
    "customer_data",
    "code",
    "web",
    "messaging",
    "analytics",
    "tasks",
    "credentials",
    "database",
    "other",
  ],
  "aiGov.tier": ["low", "medium", "high", "unassessed"],
  "aiGov.credential": ["own_key", "platform", "plan", "computer_sign_in"],
  "aiGov.brain": ["api", "computer", "plan"],
  "aiGov.questions": [
    "external_contact",
    "personal_data",
    "sensitive_data",
    "moves_money",
    "decides_about_people",
    "acts_unattended",
    "changes_production",
    "publishes_publicly",
    "no_human_review",
  ],
  "aiGov.reviews.every": ["manual", "monthly", "quarterly", "halfYearly", "yearly"],
  "aiGov.reviews.status": ["open", "done", "cancelled"],
  "aiGov.reviews.decision": ["keep", "cut"],
  "aiGov.reviews.level": ["read", "write", "admin", "tool"],
  "aiGov.reviews.scopes": [
    "all",
    "connector_all",
    "context_read",
    "memory_write",
    "drive_read",
    "drive_write",
    "issues_read",
    "issues_write",
    "calendar_read",
    "calendar_write",
    "skills_read",
    "wiki_read",
    "wiki_write",
    "schedule_write",
    "sandbox_run",
    "browser_use",
    "desktop_use",
    "setup_write",
    "vault_read",
    "vault_write",
    "mail_read",
    "mail_write",
    "database_read",
    "database_write",
  ],
  "aiGov.incidents.severity": ["low", "medium", "high", "critical"],
  "aiGov.incidents.status": ["open", "mitigated", "closed"],
};

test("every aiGov key the screens name is in English", () => {
  const missing: string[] = [];
  for (const file of FILES) {
    const text = readFileSync(file, "utf8");
    // In the errors' map the server's codes (`"aiGov.cutElsewhere": …`) are no keys: only the words they lead to.
    const keys = file.endsWith("errors.ts") ? /:\s*"(aiGov\.[\w.]+)"/g : /["`](aiGov\.[\w.]+)["`]/g;
    for (const [, key] of text.matchAll(keys)) {
      if (key && typeof lookup(key) !== "string") missing.push(`${file.split("/").pop()}: ${key}`);
    }
  }
  expect(missing).toEqual([]);
});

test("every key a screen builds from a family is in English", () => {
  const missing = Object.entries(FAMILIES).flatMap(([prefix, members]) =>
    members.map((m) => `${prefix}.${m}`).filter((key) => typeof lookup(key) !== "string"),
  );
  expect(missing).toEqual([]);
});
