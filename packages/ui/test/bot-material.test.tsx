/**
 * The look's material and the kit's free figures (docs/adr/doug-0083-bot-alive.md, addendum 2026-12-09): stored on the
 * look, read by the drawing, and kept at rest where a face may not move (the still portrait, never the flat SVG).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { setupDom } from "../testing/dom";

setupDom();
// A canvas that answers for 2D, as a browser's: happy-dom has none, and a face with no canvas is the SVG by design.
// WebGL stays absent, as on a processor-drawn screen.
let restoreCanvas = () => {};
beforeAll(() => {
  const canvasProto = Object.getPrototypeOf(document.createElement("canvas")) as {
    getContext: (kind: string) => unknown;
  };
  const real = canvasProto.getContext;
  canvasProto.getContext = (kind: string) => (kind === "2d" ? {} : null);
  resetCanDrawPortraits();
  restoreCanvas = () => {
    canvasProto.getContext = real;
    resetCanDrawPortraits();
  };
});
afterAll(() => restoreCanvas());

import { AGENT_FIGURES, AGENT_MATERIALS, normalizeAppearance, pickedLook } from "@talos/tokens/look";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { FIGURAS_LIVRES as KIT_FIGURES } from "../src/brand/talos-avatares.js";
import { botDoAgente, lookDoBot } from "../src/brand/talos-time";
import { Avatar } from "../src/components/Avatar";
import { BoopFaceAvatar } from "../src/components/BoopFaceAvatar";
import { BotPortrait, portraitKey, resetBotPortraits, seedBotPortrait } from "../src/components/BotPortrait";
import { resetCanDrawPortraits } from "../src/person/PersonPortrait";

afterEach(() => {
  cleanup();
  resetBotPortraits();
  delete document.documentElement.dataset.desktop;
});

describe("a look's material and figure", () => {
  test("the figures offered are exactly the kit's free figures, the materials the kit's three", () => {
    expect([...AGENT_FIGURES].sort()).toEqual(KIT_FIGURES.map((f) => f.id).sort() as never);
    expect([...AGENT_MATERIALS]).toEqual(["vidro", "pelucia", "chapado"]);
  });

  test("only known values survive; a figure counts as a look picked by hand, a material alone does not", () => {
    expect(normalizeAppearance({ figure: "gato", material: "pelucia" })).toMatchObject({
      figure: "gato",
      material: "pelucia",
    });
    const odd = normalizeAppearance({ figure: "dragao", material: "ouro" });
    expect(odd.figure).toBeUndefined();
    expect(odd.material).toBeUndefined();
    expect(pickedLook({ figure: "gato" })).toBe(true);
    expect(pickedLook({ shape: "torre" })).toBe(true);
    expect(pickedLook({ material: "pelucia" })).toBe(false);
  });

  test("a figure draws the bot as picked; a material holds for a team's bot and a free one, never for the Doug", () => {
    const cat = botDoAgente({
      name: "Ana",
      look: { shape: "squircle", figure: "gato", color: "rose", material: "pelucia" },
    });
    expect(cat.figura).toBe("gato");
    expect(cat.forma).toBe("squircle");
    expect(cat.materialDoKit).toBe("pelucia");

    const rosa = botDoAgente({ name: "Rosa", handle: "rosa", look: { material: "chapado" } });
    expect(rosa.bot).toBe("rosa");
    expect(rosa.materialDoKit).toBe("chapado");

    expect(botDoAgente({ name: "Livre", handle: "livre", look: { material: "pelucia" } }).materialDoKit).toBe(
      "pelucia",
    );
    expect(botDoAgente({ name: "Doug", handle: "doug", look: { material: "pelucia" } })).toEqual({ bot: "doug" });
  });

  test("the picker starts from the figure an agent already has", () => {
    const start = lookDoBot({ name: "clara", handle: "clara", role: "Agenda e lembretes" });
    expect(start.figure).toBe("calendario");
  });
});

describe("a face at rest keeps its material (BotPortrait)", () => {
  test("the desktop app at rest draws the kit's still picture, never the flat SVG once it is ready", () => {
    document.documentElement.dataset.desktop = "mac";
    const bot = botDoAgente({ name: "Rosa", handle: "rosa" });
    // happy-dom draws nothing: the picture the kit would make is put in place, as a page that already drew it.
    const key = portraitKey(bot, { estado: "ok", px: 36, fundo: "escuro", material: "vidro", dpr: 1 });
    seedBotPortrait(key, { src: "data:image/png;base64,AAAA", left: -4, top: -4, width: 44, height: 44 });
    const view = render(createElement(BotPortrait, { bot, estado: "ok", guess: 36 }));
    const still = view.container.querySelector(".ac-bot--retrato");
    expect(still).toBeTruthy();
    expect(view.container.querySelectorAll("canvas").length).toBe(0);
    const img = view.container.querySelector(".ac-bot__retrato > img");
    expect(img?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  });

  test("agent Avatar shows the light face until BoopFace is ready, which then uses its options", () => {
    const appearance = {
      color: "teal" as const,
      eyes: "round" as const,
      accessory: "none" as const,
      boop: {
        view: "2d" as const,
        skin: "301" as const,
        headShape: "cat" as const,
        eyeStyle: "sharp" as const,
        voiceLook: "ocean" as const,
      },
    };
    const view = render(createElement(Avatar, { kind: "agent", name: "Talos", appearance }));
    expect(view.container.querySelector("boop-face")).toBeNull();
    expect(view.container.querySelector(".ac-bot .ac-bot__img")).toBeTruthy();

    const direct = render(createElement(BoopFaceAvatar, { appearance, fallbackColor: "#0d9488" }));
    const el = direct.container.querySelector("boop-face");
    expect(el).toBeTruthy();
    expect(el?.getAttribute("view")).toBe("2d");
    expect(el?.getAttribute("skin")).toBe("301");
    expect(el?.getAttribute("head-shape")).toBe("cat");
    expect(el?.getAttribute("eye-style")).toBe("sharp");
    expect(el?.getAttribute("voice-look")).toBe("ocean");
  });

  test("until the picture is drawn (or where the kit can't draw) the face is the same figure in SVG", () => {
    const view = render(createElement(BotPortrait, { bot: { bot: "sony" } }));
    expect(view.container.querySelector(".ac-bot--retrato .ac-bot")).toBeTruthy();
    expect(view.container.querySelector(".ac-bot__retrato")).toBeNull();
  });

  test("a different material is a different picture", () => {
    const bot = botDoAgente({ name: "Rosa", handle: "rosa" });
    const o = { estado: "ok" as const, px: 36, fundo: "escuro" as const, dpr: 2 };
    expect(portraitKey(bot, { ...o, material: "vidro" })).not.toBe(portraitKey(bot, { ...o, material: "pelucia" }));
  });

  test("staticSvg skips still portrait caching and always draws the light SVG face", () => {
    const bot = botDoAgente({ name: "Rosa", handle: "rosa" });
    const key = portraitKey(bot, { estado: "ok", px: 36, fundo: "escuro", material: "vidro", dpr: 1 });
    seedBotPortrait(key, { src: "data:image/png;base64,AAAA", left: -4, top: -4, width: 44, height: 44 });
    const view = render(
      createElement(Avatar, { kind: "agent", name: "Rosa", who: { name: "Rosa", handle: "rosa" }, staticSvg: true }),
    );
    expect(view.container.querySelector(".ac-bot__retrato")).toBeNull();
    expect(view.container.querySelectorAll("canvas").length).toBe(0);
    const img = view.container.querySelector(".ac-bot .ac-bot__img");
    expect(img).toBeTruthy();
    expect(img?.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
  });

  test("resetBotPortraits revokes any blob: object URLs held in the portrait cache", () => {
    const revoked: string[] = [];
    const origRevoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };
    try {
      const bot = botDoAgente({ name: "Rosa", handle: "rosa" });
      const key = portraitKey(bot, { estado: "ok", px: 36, fundo: "escuro", material: "vidro", dpr: 1 });
      seedBotPortrait(key, { src: "blob:https://app.example/123", left: 0, top: 0, width: 36, height: 36 });
      resetBotPortraits();
      expect(revoked).toEqual(["blob:https://app.example/123"]);
    } finally {
      URL.revokeObjectURL = origRevoke;
    }
  });

  test("seedBotPortrait evicts oldest LRU entry at cap instead of clearing the entire cache", () => {
    resetBotPortraits();
    const revoked: string[] = [];
    const origRevoke = URL.revokeObjectURL;
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };
    try {
      const bot = botDoAgente({ name: "Rosa", handle: "rosa" });
      for (let i = 0; i < 301; i++) {
        const key = `${portraitKey(bot, { estado: "ok", px: 36 + i, fundo: "escuro", material: "vidro", dpr: 1 })}`;
        seedBotPortrait(key, { src: `blob:https://app.example/${i}`, left: 0, top: 0, width: 36, height: 36 });
      }
      expect(revoked).toHaveLength(32);
      expect(revoked[0]).toBe("blob:https://app.example/0");
      expect(revoked[31]).toBe("blob:https://app.example/31");
    } finally {
      resetBotPortraits();
      URL.revokeObjectURL = origRevoke;
    }
  });

  test("Avatar and BotVivo enforce desktop stillOnly and tierSettled guards without a synchronous WebGL probe", async () => {
    const avatarSrc = await Bun.file(fileURLToPath(new URL("../src/components/Avatar.tsx", import.meta.url))).text();
    const botVivoSrc = await Bun.file(fileURLToPath(new URL("../src/components/BotVivo.tsx", import.meta.url))).text();
    expect(avatarSrc).toContain('vivo === "pedindo"');
    expect(avatarSrc).not.toContain("failIfMajorPerformanceCaveat");
    expect(botVivoSrc).toContain("tierSettled");
    expect(botVivoSrc).toContain("seguir");
  });

  test("BoopFace's live kit waits for the first screen's quiet moment", async () => {
    const src = await Bun.file(fileURLToPath(new URL("../src/components/BoopFaceAvatar.tsx", import.meta.url))).text();
    expect(src).toContain("BOOP_FACE_FIRST_SCREEN_MS");
    expect(src).toContain("requestIdleCallback");
  });
});
