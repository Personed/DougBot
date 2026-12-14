/**
 * `bun test --preload ./scripts/geometry/capture.ts <paths>` with GEOMETRY_OUT set: while the tests run, saves every
 * distinct screen they reach as HTML, for `check.ts` to lay out in Chromium. Two screens are the same when their tags
 * and classes are, whatever their words, in the same language (the page's `lang`).
 */
import { beforeEach } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const shapeOf = (html: string) => html.replace(/>[^<]+</g, "><").replace(/\s(?!class=)[\w:-]+="[^"]*"/g, "");

// Generated avatars and media placeholders are whole SVG paintings in data URLs, often several megabytes in one
// screen. Their inner painting never reaches the page's DOM; for layout the image is only its intrinsic size. Keep
// that size in an empty SVG so the states stay small and Chromium doesn't parse the same painting thousands of times.
export const compactSvgDataImages = (html: string) =>
  html.replace(/data:image\/svg\+xml(?:;charset=utf-8|;utf8)?,([^"'\s>]+)/g, (uri, encoded: string) => {
    try {
      // The root tag with its intrinsic size is always first; decoding a whole painted megabyte would cost what this
      // compaction saves. 1200 encoded bytes is far past the root tag, trimmed back if it ends inside `%xx`.
      let end = Math.min(encoded.length, 1200);
      const percent = encoded.lastIndexOf("%", end - 1);
      if (percent >= end - 2) end = percent;
      const svg = decodeURIComponent(encoded.slice(0, end));
      const attr = (name: string) => svg.match(new RegExp(`\\b${name}=["']?([\\d.]+)`))?.[1];
      const viewBox = svg.match(/\bviewBox=["']?\s*([\d.-]+[\s,]+[\d.-]+[\s,]+[\d.-]+[\s,]+[\d.-]+)/)?.[1];
      const width = attr("width");
      const height = attr("height");
      const size = width && height ? ` width="${width}" height="${height}"` : "";
      const box = viewBox ? ` viewBox="${viewBox}"` : "";
      if (!size && !box) return uri;
      const empty = `<svg xmlns="http://www.w3.org/2000/svg"${size}${box}></svg>`;
      return `data:image/svg+xml,${encodeURIComponent(empty)}`;
    } catch {
      return uri;
    }
  });

const OUT = process.env.GEOMETRY_OUT;

if (OUT) {
  mkdirSync(OUT, { recursive: true });
  const seen = new Set<string>();

  const text = (el: Element | null | undefined) => (el?.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
  const screenName = () => {
    const dialogs = document.querySelectorAll('[role="dialog"],[role="alertdialog"]');
    const dialog = dialogs[dialogs.length - 1];
    if (dialog)
      return `dialog: ${text(dialog.querySelector("h1,h2,.ac-dialog__title")) || dialog.getAttribute("aria-label") || "untitled"}`;
    return text(document.querySelector("h1")) || text(document.querySelector(".ac-page-header__title")) || "component";
  };

  const snapshot = () => {
    try {
      const html = document.body?.innerHTML;
      if (!html || html.length < 200) return;
      // A screen in another language or under another document shape is another screen: its longer words and its
      // document-scoped CSS are what the check measures there.
      const htmlAttrs = Object.fromEntries(
        [...document.documentElement.attributes].map((attr) => [attr.name, attr.value]),
      );
      const id = Bun.hash(JSON.stringify(htmlAttrs) + shapeOf(html)).toString(36);
      if (seen.has(id)) return;
      seen.add(id);
      const file = `${OUT}/${id}.html`;
      if (existsSync(file)) return;
      const body = compactSvgDataImages(html.replace(/<script[\s\S]*?<\/script>/g, ""));
      // Layout rules hang on the document element (`html[data-shape="lab"]`, a desktop app's `data-desktop`), which
      // the body's HTML alone would lose.
      writeFileSync(file, `<!--${JSON.stringify({ screen: screenName(), htmlAttrs })}-->\n${body}`);
    } catch {
      // A screen that can't be read is one state fewer, never a failed test.
    }
  };

  // A change that only rewrites words (another language) moves no element: a test saves that screen itself.
  (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot = snapshot;

  // The state a test ends on is the one it asserted: taken as its root unmounts, whatever the time since the last one.
  const client = createRequire(new URL("../../packages/ui/package.json", import.meta.url))("react-dom/client");
  const createRoot = client.createRoot;
  client.createRoot = (...args: unknown[]) => {
    const root = createRoot(...args);
    const unmount = root.unmount.bind(root);
    root.unmount = () => {
      snapshot();
      unmount();
    };
    return root;
  };

  let watched: Element | null = null;
  beforeEach(() => {
    if (typeof document === "undefined" || !document.body || watched === document.body) return;
    watched = document.body;
    new MutationObserver(snapshot).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "hidden", "data-state"],
    });
  });
}
