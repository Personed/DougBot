import { afterEach, describe, expect, test } from "bun:test";
import type { MachineRequest } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { MachineRequestError } from "@talos/engine";
import { inspectElementExpression, parseInspectReply } from "../runner/browser-inspect";
import { browser, createTestServer, joinByInvitation, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer | undefined;

afterEach(async () => {
  await t?.close();
  t = undefined;
});

async function seeded() {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const org = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${org.orgId}${path}`, init);
  const machine = await pairComputer(t, api, { os: "linux", arch: "x64", hostname: "box", version: "0.3.0" });
  await t.db.update(schema.agents).set({ machineId: machine.machineId }).where(eq(schema.agents.id, org.agentId));
  return { t, owner, org, api, machine };
}

describe("browser-inspect expression & parser", () => {
  test("inspectElementExpression clamps coordinates and embeds redaction guards", () => {
    const expr = inspectElementExpression(240.5, 118.2);
    expect(expr).toContain("document.elementFromPoint(x, y)");
    expect(expr).toContain("isSensitive");
    expect(expr).toContain("[redacted]");
    expect(expr).toContain("__reactFiber$");
    expect(expr).toContain("__vueParentComponent");
    expect(expr).toContain("__svelte_meta");
    expect(expr).toEndWith("(240.5, 118.2)");
    expect(inspectElementExpression(-50, 999_999)).toEndWith("(0, 100000)");
  });

  test("parseInspectReply normalizes found elements and drops invalid payloads", () => {
    expect(parseInspectReply(null)).toEqual({ found: false });
    expect(parseInspectReply({ found: true, element: { selector: "" } })).toEqual({ found: false });

    const parsed = parseInspectReply({
      found: true,
      url: "https://shop.example.com/pricing",
      title: "  Pricing  ",
      viewport: { width: 1280, height: 720, dpr: 2 },
      element: {
        tag: "BUTTON",
        id: "cta-buy",
        classes: ["btn", "btn-primary"],
        role: "button",
        accessibleName: "Buy now",
        dataTestId: "pricing-buy",
        selector: "#cta-buy",
        ancestorChain: ["body", "main"],
        text: "Buy now",
        outerHtmlSnippet: '<button id="cta-buy">Buy now</button>',
        rect: { x: 100.24, y: 200.89, width: 140, height: 44 },
        styles: { color: "rgb(255, 255, 255)" },
        framework: {
          kind: "react",
          component: "PricingButton",
          ancestors: ["PricingCard", "App"],
          source: { file: "src/PricingCard.tsx", line: 88, col: 4 },
        },
      },
    });
    expect(parsed.found).toBe(true);
    expect(parsed.title).toBe("Pricing");
    expect(parsed.viewport).toEqual({ width: 1280, height: 720, dpr: 2 });
    expect(parsed.element?.tag).toBe("button");
    expect(parsed.element?.rect).toEqual({ x: 100.2, y: 200.9, width: 140, height: 44 });
    expect(parsed.element?.framework?.component).toBe("PricingButton");
    expect(parsed.element?.framework?.source).toEqual({ file: "src/PricingCard.tsx", line: 88, col: 4 });
  });
});

describe("POST /api/app/organizations/{orgId}/agents/{agentId}/browser/inspect", () => {
  test("enforces auth, forwards browser.inspect to runner hub, and refuses when another person is in control", async () => {
    const { t: srv, owner, org, api } = await seeded();
    const path = `/api/app/organizations/${org.orgId}/agents/${org.agentId}/browser/inspect`;

    // Unauthenticated rejected
    expect((await browser(srv)(path, { json: { x: 100, y: 100 } })).status).toBe(401);

    // Non-member rejected
    const outsider = browser(srv);
    await signUp(outsider, "outsider@example.com");
    expect((await outsider(path, { json: { x: 100, y: 100 } })).status).toBe(403);

    // Member who can view the agent can inspect
    const hub = srv.engine.machineHub;
    const origCall = hub.call;
    const asked: MachineRequest[] = [];
    hub.call = (async (_machineId: string, req: MachineRequest) => {
      asked.push(req);
      if (req.op === "browser.inspect") {
        return {
          found: true,
          url: "https://app.example.com/dashboard",
          title: "Dashboard",
          viewport: { width: 1280, height: 720, dpr: 1 },
          element: {
            tag: "button",
            selector: "button.save",
            text: "Save",
            rect: { x: req.x, y: req.y, width: 96, height: 32 },
            framework: { kind: "react", component: "SaveButton" },
          },
        };
      }
      return { ok: true };
    }) as typeof hub.call;

    try {
      const okRes = await api(`/agents/${org.agentId}/browser/inspect`, { json: { x: 320, y: 180 } });
      expect(okRes.status).toBe(200);
      const body = (await okRes.json()) as {
        found: boolean;
        element?: { selector: string; framework?: { component?: string } };
      };
      expect(body.found).toBe(true);
      expect(body.element?.selector).toBe("button.save");
      expect(body.element?.framework?.component).toBe("SaveButton");
      expect(asked.at(-1)).toMatchObject({ op: "browser.inspect", x: 320, y: 180 });

      // Closed browser maps to 400 browser.closed
      hub.call = (async () => {
        throw new MachineRequestError("browser_closed", "The agent's browser isn't open");
      }) as typeof hub.call;
      const closedRes = await api(`/agents/${org.agentId}/browser/inspect`, { json: { x: 10, y: 10 } });
      expect(closedRes.status).toBe(400);
      expect(((await closedRes.json()) as { error?: { code?: string } }).error?.code).toBe("browser.closed");

      // Another admin (who normally has browser viewing access) cannot inspect while owner holds private control
      const member = await joinByInvitation(srv, owner, org.orgId, "admin2@example.com", { role: "admin" });
      const takeRes = await api(`/agents/${org.agentId}/browser/takeover`, { json: {} });
      expect(takeRes.status).toBe(200);

      const hiddenRes = await member(path, { json: { x: 100, y: 100 } });
      expect(hiddenRes.status).toBe(403);
      expect(((await hiddenRes.json()) as { error?: { code?: string } }).error?.code).toBe("browser.hidden");
    } finally {
      hub.call = origCall;
    }
  });
});
