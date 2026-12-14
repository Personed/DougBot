import { describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { AppProvider } from "../src/app";
import { DesktopStore } from "../src/control/store";
import { createElectronHost } from "../src/host/electron";
import { createFakeHost, type FakeHost } from "../src/host/fake";
import type { PointerAskInput, PointerOpenPayload, ScreenHitTarget } from "../src/host/types";
import { createDesktopI18n } from "../src/i18n";
import { contains, inView, MAX_PINS, placePanel, region } from "../src/pointer/selection";
import { Pointer } from "../src/windows/Pointer";
import { until } from "./until";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const code: ScreenHitTarget = {
  app: "VS Code",
  label: "TypeError",
  text: "A line outside a cropped area",
  rect: { x: 40, y: 30, width: 240, height: 100 },
};
const design: ScreenHitTarget = { app: "Figma", rect: { x: 340, y: 30, width: 260, height: 100 } };

function controls(container: HTMLElement, host: FakeHost) {
  const get = <ElementType extends HTMLElement = HTMLElement>(selector: string) => {
    const node = container.querySelector<ElementType>(selector);
    if (!node) throw new Error(`Missing ${selector}`);
    return node;
  };
  const mouse = async (type: string, clientX: number, clientY: number, shiftKey = false) => {
    await act(async () => {
      get(".pt-targeting").dispatchEvent(new window.MouseEvent(type, { bubbles: true, clientX, clientY, shiftKey }));
    });
  };
  const key = async (key: string, options: KeyboardEventInit = {}, target: EventTarget = window) => {
    const event = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event.defaultPrevented;
  };
  const input = () => get<HTMLTextAreaElement>("textarea");
  return {
    container,
    host,
    get,
    mouse,
    key,
    input,
    click: (label: string) => act(async () => get(`button[aria-label="${label}"]`).click()),
    select: async (start = 120, end = start, more = false) => {
      await mouse("mousedown", start, 80, more);
      await mouse("mouseup", end, end === start ? 80 : 40, more);
    },
    type: (text: string) =>
      act(async () => {
        const field = input();
        Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set?.call(field, text);
        field.dispatchEvent(new window.Event("input", { bubbles: true }));
      }),
  };
}

async function overlay(
  check: (ui: ReturnType<typeof controls>) => Promise<void>,
  configure?: (host: FakeHost) => void,
) {
  const host = createFakeHost("pointer", "selfhost");
  host.pointerHit = async (x, y) => [code, design].find((item) => contains(item.rect, { x, y })) ?? null;
  configure?.(host);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <I18nextProvider i18n={createDesktopI18n("pt-BR", host.platform)}>
          <AppProvider host={host} store={new DesktopStore(host, {})}>
            <Pointer />
          </AppProvider>
        </I18nextProvider>,
      ),
    );
    await check(controls(container, host));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    for (const runner of host.runners.values()) runner.stop();
  }
}

describe("Pointer overlay", () => {
  test("cold start buffers the latest shortcut during locale loading and delivers it only once", () => {
    const listeners = new Set<(payload: PointerOpenPayload) => void>();
    const bridge = {
      window: "pointer",
      on(event: string, listener: (payload: PointerOpenPayload) => void) {
        expect(event).toBe("pointer://open");
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    Object.assign(window, { __talosElectron: bridge });
    try {
      const host = createElectronHost();
      const seen: string[] = [];
      const payload: PointerOpenPayload = {
        mode: "quick",
        cursor: { x: 50, y: 30 },
        display: { x: 0, y: 0, width: 1200, height: 900 },
      };
      for (const listener of listeners) listener(payload);
      const first = host.onPointerOpen((session) => seen.push(session.mode));
      first();
      const second = host.onPointerOpen((session) => seen.push(session.mode));
      for (const listener of listeners) listener({ ...payload, mode: "pointing" });
      second();
      expect(seen).toEqual(["quick", "pointing"]);
      expect(listeners.size).toBe(0);
    } finally {
      Reflect.deleteProperty(window, "__talosElectron");
    }
  });

  test("fits at every edge and moves to the side when both vertical placements would cover pins", () => {
    const viewport = { width: 1280, height: 800 };
    const panel = { width: 464, height: 144 };
    const target = { x: 200, y: 600, width: 200, height: 110 };
    expect(placePanel([target], panel, viewport)).toEqual({ x: 68, y: 444 });
    expect(placePanel([{ ...target, y: 445 }, target], panel, viewport)).toEqual({ x: 412, y: 583 });
    expect(inView({ x: -400, y: 880 }, { width: 296, height: 540 }, { width: 320, height: 680 })).toEqual({
      x: 12,
      y: 128,
    });
    expect(region({ x: 10, y: 30 }, { x: 20, y: 50 })).toBeNull();
    expect(contains(code.rect, { x: 280, y: 80 })).toBe(false);
  });

  test("Tab overrides the specialist, undo removes one region, and Enter locks the remaining selection", () =>
    overlay(async ({ get, select, key, input, container }) => {
      expect(get(".pt-identity").textContent).toBe("Junin");
      expect(await key("Tab", { shiftKey: true })).toBe(true);
      expect(get(".pt-identity").textContent).toBe("Doug");
      await select(120, 120, true);
      await select(480, 340, true);
      expect(get(".pt-hint").textContent).toContain("2/5");
      await key("Backspace");
      await key("Enter");
      expect(document.activeElement).toBe(input());
      expect(get('[role="dialog"]').getAttribute("aria-label")).toBe("Doug");
      expect(container.querySelectorAll(".pt-pin")).toHaveLength(1);
      expect(get(".pt-pin").textContent).toContain("TypeError");
    }));

  test("a fast click on a different element waits for its hit instead of sending the old selection", () =>
    overlay(async ({ container, get, select }) => {
      await select(410);
      await until(() => container.querySelector(".pt-pin"));
      expect(get(".pt-pin").textContent).toContain("Figma");
      expect(get(".pt-identity").textContent).toContain("Chess");
    }));

  test("continuous movement through empty space releases the previous frame and suggestion", () =>
    overlay(async ({ get, container }) => {
      const target = get(".pt-targeting");
      expect(get(".pt-identity").textContent).toBe("Junin");
      let clientX = 290;
      const motion = setInterval(() => {
        target.dispatchEvent(new window.MouseEvent("mousemove", { bubbles: true, clientX: clientX++, clientY: 210 }));
      }, 16);
      try {
        await until(() => !container.querySelector(".pt-frame"), 2000);
        expect(get(".pt-identity").textContent).toBe("Doug");
      } finally {
        clearInterval(motion);
      }
    }));

  test("Shift toggles a pin and distinguishes two selections from one app by title", () =>
    overlay(async ({ host, select, get, container }) => {
      await select(120, 120, true);
      await select(120, 120, true);
      expect(get(".pt-hint").textContent).not.toContain("1/5");
      await select(120, 120, true);
      host.pointerHit = async () => ({ ...design, app: code.app, label: "Settings\nDetails" });
      await select(400);
      await until(() => container.querySelector(".pt-pins"));
      expect([...container.querySelectorAll(".pt-pin__app")].map((node) => node.textContent)).toEqual([
        "TypeError",
        "Settings",
      ]);
    }));

  test("reverse drag sends only the crop, stops at five and keeps the panel mounted across the reply", () =>
    overlay(async ({ host, select, get, click, type, input, key, container }) => {
      const sent: PointerAskInput[] = [];
      const ask = host.pointerAsk;
      host.pointerAsk = (request) => {
        sent.push(request);
        return ask(request);
      };
      for (let count = 0; count < MAX_PINS; count++) await select(170 + count * 30, 50, true);
      const panel = get(".pt-panel");
      expect(container.querySelectorAll(".pt-pin")).toHaveLength(MAX_PINS);
      expect(get<HTMLButtonElement>('[aria-label="Adicionar seleção"]').disabled).toBe(true);
      await type("Compare os itens");
      expect(await key("Enter", { shiftKey: true }, input())).toBe(false);
      expect(await key("Enter", { isComposing: true }, input())).toBe(false);
      expect(sent).toHaveLength(0);
      await click("Enviar");
      expect(sent[0]?.pins).toHaveLength(MAX_PINS);
      expect(sent[0]?.screen?.text).toBeUndefined();
      expect(sent[0]?.captureRect).toEqual({ x: 50, y: 40, width: 120, height: 40 });
      const question = get(".pt-question");
      await until(() => container.querySelector(".pt-response"));
      expect(get(".pt-panel")).toBe(panel);
      expect(get(".pt-question")).toBe(question);
      expect(get(".pt-origin").textContent).toContain("+4");
      await click("Apontar na tela");
      await key("Tab");
      await key("Escape");
      expect(get(".pt-response").textContent).toContain("Resumo");
      expect(get(".pt-panel").getAttribute("aria-label")).toBe("Doug");
    }));

  test("Escape cancels drawing or voice first, and a failed send keeps the draft and pin", () =>
    overlay(async ({ host, get, select, mouse, key, input, click, type }) => {
      const sent: PointerAskInput[] = [];
      host.pointerAsk = async (request) => {
        sent.push(request);
        throw new Error("offline");
      };
      await mouse("mousedown", 120, 80);
      await mouse("mousemove", 32, 12);
      expect(get(".pt-tag").textContent).toContain("88 × 68");
      await key("Escape");
      await mouse("mouseup", 32, 12);
      await select();
      await type("Olhe isso");
      await click("Ditar por voz");
      await key("Escape");
      expect(input().value).toBe("Olhe isso");
      await click("Ditar por voz");
      await click("Parar e transcrever");
      const draft = input().value;
      expect(draft).toContain("Olhe isso Me resume");
      await key("Enter", {}, input());
      expect(sent).toHaveLength(1);
      expect(get('[role="alert"]').textContent).toContain("enviar");
      expect(input().value).toBe(draft);
      expect(document.activeElement).toBe(input());
      expect(get(".pt-pin").textContent).toContain(code.app);
    }));

  test("quick mode recovers from an empty workspace, limits text and clears it on a new session", async () => {
    let open: ((payload: PointerOpenPayload) => void) | undefined;
    const payload: PointerOpenPayload = {
      mode: "quick",
      cursor: { x: 0, y: 0 },
      display: { x: 0, y: 0, width: 320, height: 680 },
    };
    await overlay(
      async ({ input, get, type, click }) => {
        expect(get('[role="alert"]').textContent).toContain("workspace");
        await click("Tentar de novo");
        await type("a".repeat(4001));
        expect(get<HTMLButtonElement>('[aria-label="Enviar"]').disabled).toBe(true);
        await type("🟢".repeat(4000));
        expect(get<HTMLButtonElement>('[aria-label="Enviar"]').disabled).toBe(false);
        await act(async () => open?.(payload));
        expect(input().value).toBe("");
      },
      (host) => {
        Object.assign(host, { fake: false });
        host.onPointerOpen = (listener) => {
          open = listener;
          listener(payload);
          return () => {
            open = undefined;
          };
        };
        const targets = host.pointerTargets;
        host.pointerTargets = async () => {
          host.pointerTargets = targets;
          return { ...(await targets()), workspaces: [] };
        };
      },
    );
  });
});
