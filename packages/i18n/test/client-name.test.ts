import { afterEach, describe, expect, test } from "bun:test";
import { BRAND_NAME, brandName, brandText, brandTree, setClientProductName } from "../src";

/**
 * A server deployed for one client signs its name (ADR doug-0032): `setClientProductName` renames every string that
 * goes through `brandText`/`brandTree` from then on, and addresses and this build's legal names stay as they are.
 */
describe("a client's name over this build's", () => {
  afterEach(() => setClientProductName(null));

  test("the build's own name until a client gives one", () => {
    expect(brandName()).toBe(BRAND_NAME);
    expect(brandText("Welcome to agentes.chat")).toBe("Welcome to TALOS");
  });

  test("both the upstream name and the build's own read as the client's", () => {
    setClientProductName("Padaria Aurora");
    expect(brandName()).toBe("Padaria Aurora");
    expect(brandText("Welcome to agentes.chat")).toBe("Welcome to Padaria Aurora");
    expect(brandText("Open TALOS. TALOS is ready.")).toBe("Open Padaria Aurora. Padaria Aurora is ready.");
    // Addresses keep their words, as they do for this build's own name.
    for (const address of ["https://talos.app/install", "ping@talos.app", "talos.app", "/Applications/TALOS.app"]) {
      const text = `Open ${address}`;
      expect(brandText(text)).toBe(text);
    }
  });

  test("a name equal to this build's or blank clears it", () => {
    setClientProductName(BRAND_NAME);
    expect(brandName()).toBe(BRAND_NAME);
    setClientProductName("  ");
    expect(brandName()).toBe(BRAND_NAME);
  });

  test("the trees an app builds after it read the client come under its name too", () => {
    setClientProductName("Café Sol");
    expect(brandTree({ a: "agentes.chat", b: ["TALOS's servers"] })).toEqual({
      a: "Café Sol",
      b: ["Café Sol's servers"],
    });
  });

  test("the vendor's own phrases keep their name: the Cloud it runs and the plan it sells", () => {
    setClientProductName("Padaria Aurora");
    for (const [written, stays] of [
      ["TALOS Cloud", "TALOS Cloud"],
      ["Continue on TALOS Cloud", "Continue on TALOS Cloud"],
      ["Your TALOS plan is active.", "Your TALOS plan is active."],
      ["A TALOS plan", "A TALOS plan"],
      ["DoughBot plan", "DoughBot plan"],
    ] as const) {
      expect(brandText(written)).toBe(stays);
    }
    // The Portuguese and Spanish put the noun first, and the article between them stays with the phrase.
    expect(brandText("Seu plano do TALOS está ativo.")).toBe("Seu plano do TALOS está ativo.");
    expect(brandText("Um plano do TALOS")).toBe("Um plano do TALOS");
    expect(brandText("Respondo assim que o workspace tiver um plano do TALOS.")).toBe(
      "Respondo assim que o workspace tiver um plano do TALOS.",
    );
    // The name that isn't the vendor's phrase, in the same sentence, still reads as the client's.
    expect(brandText("TALOS plan · Welcome to agentes.chat")).toBe("TALOS plan · Welcome to Padaria Aurora");
  });

  test("the vendor's key names stay as written for a client's tree too", () => {
    setClientProductName("Café Sol");
    expect(
      brandTree({
        hosting: { cloud: { name: "TALOS" } },
        onboarding: { import: { agenteschatName: "TALOS" } },
        app: { name: "TALOS" },
      }),
    ).toEqual({
      hosting: { cloud: { name: "TALOS" } },
      onboarding: { import: { agenteschatName: "TALOS" } },
      app: { name: "Café Sol" },
    });
    // agentes.chat's own steps, on its card, name that product with or without a client.
    const steps = { onboarding: { import: { where: { "agentes-chat": "In agentes.chat: Settings" } } } };
    expect(brandTree(steps)).toEqual(steps);
    setClientProductName(null);
    expect(brandTree(steps)).toEqual(steps);
    // Without a client the tree is the product's own everywhere, as written.
    setClientProductName(null);
    expect(brandTree({ hosting: { cloud: { name: "TALOS" } } })).toEqual({ hosting: { cloud: { name: "TALOS" } } });
  });

  test("a name with a `$` in it reaches the screen as typed: it is not read as a replacement pattern", () => {
    setClientProductName("Doces R$1 & Cia $&");
    expect(brandText("Welcome to agentes.chat")).toBe("Welcome to Doces R$1 & Cia $&");
    expect(brandText("Open TALOS.")).toBe("Open Doces R$1 & Cia $&.");
    // `$&` would stand for the whole match and `$1` for the captured character: neither does.
    expect(brandText("agentes.chat")).toBe("Doces R$1 & Cia $&");
  });

  test("branding twice reads the same, also for a name that holds the build's own", () => {
    setClientProductName("TALOS Padaria");
    const once = brandText("Welcome to agentes.chat · TALOS is ready");
    expect(once).toBe("Welcome to TALOS Padaria · TALOS Padaria is ready");
    expect(brandText(once)).toBe(once);
    expect(brandTree(brandTree({ a: "agentes.chat" }))).toEqual({ a: "TALOS Padaria" });
  });

  test("with no client, branding twice reads the same too", () => {
    const once = brandText("Welcome to agentes.chat");
    expect(once).toBe("Welcome to TALOS");
    expect(brandText(once)).toBe(once);
  });
});
