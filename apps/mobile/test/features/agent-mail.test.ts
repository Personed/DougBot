import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resources } from "@talos/i18n";
import {
  addressTail,
  cleanLocal,
  createRefusal,
  MAIL_FOLDERS,
  mailShown,
  personLine,
  suggestedLocal,
} from "../../src/features/agents/agent-mail";

describe("an agent's own mailbox on the phone (docs/adr/doug-0134-agent-mailbox.md)", () => {
  test("only who manages the agent sees it, and only where the server has agent mailboxes", () => {
    expect(mailShown({ available: true }, true)).toBe(true);
    expect(mailShown({ available: true }, false)).toBe(false);
    expect(mailShown({ available: false }, true)).toBe(false);
    expect(mailShown(undefined, true)).toBe(false);
  });

  test("the address is the agent's part, then the workspace's part and the domain, fixed", () => {
    expect(addressTail("acme", "mail.example.com")).toBe(".acme@mail.example.com");
    expect(addressTail(null, "mail.example.com")).toBe("@mail.example.com");
    const tail = addressTail("acme", "mail.example.com");
    expect(suggestedLocal("rosa.acme@mail.example.com", tail)).toBe("rosa");
    expect(suggestedLocal("rosa@other.example.com", tail)).toBe("");
    expect(suggestedLocal(null, tail)).toBe("");
  });

  test("what is typed for the agent's part keeps no spaces, dots or @", () => {
    expect(cleanLocal("ro sa.x@y")).toBe("rosaxy");
    expect(cleanLocal("rosa-2")).toBe("rosa-2");
  });

  test("a refusal reads as taken, invalid or failed, as the web says it", () => {
    expect(createRefusal("agent_mail.address_taken")).toBe("taken");
    expect(createRefusal("agent_mail.invalid_address")).toBe("invalid");
    expect(createRefusal("invalid_request")).toBe("invalid");
    expect(createRefusal("agent_mail.off")).toBe("createFailed");
    expect(createRefusal(undefined)).toBe("createFailed");
  });

  test("a sender reads as its name and address, or the address alone", () => {
    expect(personLine({ name: "Ana", address: "ana@example.com" })).toBe("Ana <ana@example.com>");
    expect(personLine({ address: "ana@example.com" })).toBe("ana@example.com");
  });

  test("every folder has words in both languages", () => {
    for (const lang of ["en", "pt-BR"] as const) {
      const strings = resources[lang].translation as unknown as {
        mail: { inbox: { folder: Record<string, string> } };
      };
      for (const f of MAIL_FOLDERS.filter((f) => f !== "drafts")) {
        expect(strings.mail.inbox.folder[f]).toBeTruthy();
      }
    }
  });

  test("the profile opens it and both screens are routes", () => {
    const root = join(import.meta.dir, "..", "..");
    const layout = readFileSync(join(root, "app", "(app)", "_layout.tsx"), "utf8");
    expect(layout).toContain('name="agent-mail/[id]"');
    expect(layout).toContain('name="agent-mail-message/[id]"');
    const profile = readFileSync(join(root, "src", "features", "agents", "AgentProfileScreen.tsx"), "utf8");
    expect(profile).toContain("openAgentMail(id)");
  });
});
