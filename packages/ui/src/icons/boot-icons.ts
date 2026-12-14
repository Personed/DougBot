import type { IconShape } from "./types";

/**
 * Subset of `extraIcons` required on first paint (auth screens, errors, toasts, menu triggers).
 * Kept tiny so initial JS chunks never pull the full 120+ icon atlas (`extra.ts`).
 */
export const bootExtraIcons = {
  close: [["path", { d: "m6 6 8 8M14 6l-8 8" }]],
  chevronDown: [["path", { d: "m6 8 4 4 4-4" }]],
  check: [["path", { d: "m5.5 10.5 3 3 6-7" }]],
  alert: [
    ["circle", { cx: "10", cy: "10", r: "7" }],
    ["path", { d: "M10 6.5v4M10 13.5v.01" }],
  ],
  info: [
    ["circle", { cx: "10", cy: "10", r: "7" }],
    ["path", { d: "M10 9v4.5M10 6.5v.01" }],
  ],
  arrowUp: [["path", { d: "M10 15V5M5.5 9.5 10 5l4.5 4.5" }]],
  copy: [
    ["rect", { x: "7", y: "7", width: "9.5", height: "9.5", rx: "2" }],
    ["path", { d: "M13 7V5.5a2 2 0 0 0-2-2H5.5a2 2 0 0 0-2 2V11a2 2 0 0 0 2 2H7" }],
  ],
  menu: [["path", { d: "M3.5 5.5h13M3.5 10h13M3.5 14.5h8" }]],
  computer: [
    ["rect", { x: "3", y: "4", width: "14", height: "9.5", rx: "2" }],
    ["path", { d: "M7.5 16.5h5M10 13.5v3" }],
  ],
  cloud: [["path", { d: "M6 15.5a3.5 3.5 0 0 1-.4-7 4.5 4.5 0 0 1 8.7-.9A3.5 3.5 0 0 1 14 15.5z" }]],
  refresh: [["path", { d: "M16.5 10a6.5 6.5 0 1 1-1.9-4.6M16.5 3.5v3.8h-3.8" }]],
  globe: [
    ["circle", { cx: "10", cy: "10", r: "7" }],
    ["path", { d: "M3 10h14M10 3a10.5 10.5 0 0 1 0 14M10 3a10.5 10.5 0 0 0 0 14" }],
  ],
  eye: [
    [
      "path",
      { d: "M2.5 10c.42-2.08 3.33-5.83 7.5-5.83s7.08 3.75 7.5 5.83c-.42 2.08-3.33 5.83-7.5 5.83S2.92 12.08 2.5 10Z" },
    ],
    ["circle", { cx: "10", cy: "10", r: "2.4" }],
  ],
  eyeOff: [
    ["path", { d: "M3.3 3.3 16.7 16.7" }],
    [
      "path",
      {
        d: "M8.25 4.33A8 8 0 0 1 10 4.17c4.17 0 7.08 3.75 7.5 5.83a9 9 0 0 1-2 3M5.33 5.5C3.58 6.67 2.67 8.42 2.5 10c.42 2.08 3.33 5.83 7.5 5.83a7.75 7.75 0 0 0 3.5-.83",
      },
    ],
    ["path", { d: "M8.33 8.5a2.17 2.17 0 0 0 3.08 3.08" }],
  ],
  mail: [
    ["rect", { x: "2.75", y: "4.5", width: "14.5", height: "11", rx: "2.25" }],
    ["path", { d: "m3.5 6 6.5 5 6.5-5" }],
  ],
  plus: [["path", { d: "M10 4.5v11M4.5 10h11" }]],
  chevronLeft: [["path", { d: "M12 5 7 10l5 5" }]],
  bell: [["path", { d: "M5.5 13.5V9a4.5 4.5 0 0 1 9 0v4.5l1.2 1.5H4.3zM8.5 17h3" }]],
  decide: [
    ["circle", { cx: "10", cy: "10", r: "6.75" }],
    ["path", { d: "m7.2 10.1 2 2 3.8-4.4" }],
  ],
} satisfies Record<string, IconShape[]>;
