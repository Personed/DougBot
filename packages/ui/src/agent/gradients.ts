import type { AgentColorName } from "./engine.js";

/** Top and bottom of each agent color. Sky is the landing's blue, the same in both themes. */
export const AGENT_GRADIENTS: Record<AgentColorName, [string, string]> = {
  sky: ["#8cc3ff", "#0063d1"],
  indigo: ["#7d8bff", "#3f4fd6"],
  violet: ["#ae8cf7", "#6e45d1"],
  rose: ["#f58aa6", "#c9406a"],
  amber: ["#f3c25c", "#c07d0b"],
  green: ["#5fcf8b", "#1f8a4c"],
  teal: ["#4cd0c0", "#0f8f86"],
  graphite: ["#9a9a95", "#4a4a47"],
};

function rgbOf(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixHex(a: string, b: string, k: number): string {
  const A = rgbOf(a);
  const [b0 = 0, b1 = 0, b2 = 0] = rgbOf(b);
  const B = [b0, b1, b2];
  return `#${A.map((v, i) =>
    Math.round(v + ((B[i] ?? 0) - v) * k)
      .toString(16)
      .padStart(2, "0"),
  ).join("")}`;
}

/** Whether `v` is a custom agent color: "#rrggbb". */
export function isHexColor(v: unknown): v is string {
  return typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
}

function hexToHsv(hex: string): [number, number, number] {
  const [r = 0, g = 0, b = 0] = rgbOf(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, max ? d / max : 0, max];
}

function hsvToHex(h: number, s: number, v: number): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return `#${[f(5), f(3), f(1)]
    .map((c) =>
      Math.round(c * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function hexToHsl(hex: string): [number, number, number] {
  const [h, s, v] = hexToHsv(hex);
  const l = v * (1 - s / 2);
  return [h, l === 0 || l === 1 ? 0 : (v - l) / Math.min(l, 1 - l), l];
}

function hslToHex(h: number, s: number, l: number): string {
  const v = l + s * Math.min(l, 1 - l);
  return hsvToHex(h, v ? 2 * (1 - l / v) : 0, v);
}

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = rgbOf(hex).map((c) => {
    const x = c / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function customGradient(hex: string): [string, string] {
  const [h, s, l0] = hexToHsl(hex);
  let l = Math.max(0.28, Math.min(0.55, l0));
  let bottom = hslToHex(h, s, l);
  while (luminance(bottom) > 0.28 && l > 0.2) {
    l -= 0.01;
    bottom = hslToHex(h, s, l);
  }
  let lt = Math.min(0.78, l + 0.26);
  let top = hslToHex(h, s, lt);
  while ((luminance(top) > 0.59 || luminance(mixHex(bottom, top, 0.5)) > 0.405) && lt > l) {
    lt -= 0.01;
    top = hslToHex(h, s, lt);
  }
  return [top, bottom];
}

/** An agent color's [top, bottom]: a preset, a custom "#rrggbb", or sky for anything else. */
export function gradientOf(color?: AgentColorName | string): [string, string] {
  const preset = color && Object.hasOwn(AGENT_GRADIENTS, color) ? AGENT_GRADIENTS[color as AgentColorName] : undefined;
  if (preset) return preset;
  return isHexColor(color) ? customGradient(color.toLowerCase()) : AGENT_GRADIENTS.sky;
}
