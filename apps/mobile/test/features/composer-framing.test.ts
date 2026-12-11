import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SEND_POP } from "@talos/ui/motion/micro";

const composer = readFileSync(join(import.meta.dir, "../../src/ui/Composer.tsx"), "utf8");

function readNumber(name: string): number {
  const match = new RegExp(`const ${name} = (\\d+(?:\\.\\d+)?);`).exec(composer);
  if (!match) throw new Error(`Missing numeric constant ${name} in Composer.tsx`);
  return Number(match[1]);
}

function styleBlock(name: string): string {
  const match = new RegExp(`\\n  ${name}: \\{([^{}]*)\\},`).exec(composer);
  if (!match) throw new Error(`Missing StyleSheet entry ${name} in Composer.tsx`);
  return match[1] ?? "";
}

describe("composer concentric framing, circular clearance, and centering", () => {
  const field = readNumber("FIELD");
  const send = readNumber("SEND");
  const inset = (field - send) / 2;
  const edgeBorder = readNumber("EDGE_BORDER");
  const noPlusLeft = readNumber("NO_PLUS_LEFT");

  test("compact outer pill and concentric circular buttons keep generous uniform inset", () => {
    expect(field).toBeGreaterThanOrEqual(48);
    expect(field).toBeLessThanOrEqual(50);
    expect(send).toBeGreaterThanOrEqual(34);
    expect(send).toBeLessThanOrEqual(36);
    expect(edgeBorder).toBe(1);
    expect(inset).toBeGreaterThanOrEqual(6);
    expect(send + 2 * inset).toBe(field);
    expect(composer).toContain("const INSET = (FIELD - SEND) / 2;");
    expect(composer).toContain("const FIELD_RADIUS = FIELD / 2;");
    expect(composer).toContain("const BUTTON_RADIUS = SEND / 2;");
    expect(send / 2 + inset).toBe(field / 2);
  });

  test("buttons stay strictly inside the inner pill during scale animations and hold rings", () => {
    const innerHeight = field - 2 * edgeBorder;
    expect(send * SEND_POP.peak).toBeLessThan(innerHeight);
    expect(composer).toContain("const RING = SEND + 8;");
    expect(send + 8).toBeLessThanOrEqual(innerHeight);
    expect(styleBlock("field")).not.toContain("overflow");
    expect(styleBlock("field")).toContain('borderCurve: "circular"');
    expect(styleBlock("fieldGlass")).toContain("borderRadius: FIELD_RADIUS - EDGE_BORDER");
    expect(styleBlock("fieldGlass")).toContain('borderCurve: "circular"');
  });

  test("action circle uses solid fill with true circular curve and no per-side rim clipping", () => {
    const sendStyle = styleBlock("send");
    expect(sendStyle).toContain("width: SEND");
    expect(sendStyle).toContain("height: SEND");
    expect(sendStyle).toContain("borderRadius: BUTTON_RADIUS");
    expect(sendStyle).toContain('borderCurve: "circular"');

    const greenStart = composer.indexOf("function GreenCircleButton(");
    const sendStart = composer.indexOf("function SendButton(");
    const inputStart = composer.indexOf("const body =");
    const greenFn = composer.slice(greenStart, sendStart);
    const sendFn = composer.slice(sendStart, inputStart);

    expect(greenFn).toContain("[styles.send, { backgroundColor: look.solid }]");
    expect(greenFn).not.toContain("look.rim");
    expect(sendFn).toContain("[styles.send, { backgroundColor: look.solid }, pressStyle]");
    expect(sendFn).toContain("[styles.send, { backgroundColor: look.solid }]");
    expect(sendFn).not.toContain("look.rim");
  });

  test("leading plus, microphone, media, and idle send share matching circular wells", () => {
    for (const entry of ["plus", "micBox", "media"]) {
      const block = styleBlock(entry);
      expect(block).toContain("width: SEND");
      expect(block).toContain("height: SEND");
      expect(block).toContain("borderRadius: BUTTON_RADIUS");
      expect(block).toContain('borderCurve: "circular"');
      expect(block).toContain("backgroundColor: BUTTON_WELL");
    }
    expect(composer).toContain("[styles.send, styles.idle, { backgroundColor: BUTTON_WELL }]");
  });

  test("symmetrical field insets, comfortable left margin without plus, and centered input/placeholder", () => {
    expect(noPlusLeft).toBeGreaterThanOrEqual(16);
    expect(noPlusLeft).toBeLessThanOrEqual(20);
    expect(composer).toContain("paddingLeft: (onPlus || plusMenu ? INSET : NO_PLUS_LEFT) - EDGE_BORDER,");
    expect(composer).toContain("paddingRight: INSET - EDGE_BORDER,");
    expect(styleBlock("field")).toContain("paddingVertical: INSET - EDGE_BORDER");

    expect(composer).toContain('textAlignVertical="center"');
    expect(styleBlock("placeholder")).toContain("height: SEND");
    expect(styleBlock("placeholder")).toContain('justifyContent: "center"');
    expect(composer).toContain("const inputPad = (scale: number) => Math.max(0, (SEND - INPUT_LINE * scale) / 2);");
    expect(composer).toContain("minHeight: SEND,");
    expect(composer).toContain("maxHeight: 140,");
  });
});
