import type { Plugin } from "vite";

const HEAD_RE = /(<head\b[^>]*>)([\s\S]*?)(<\/head>)/i;
const NOSCRIPT_RE = /<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi;
const STYLESHEET_RE = /[ \t]*<link\b(?=[^>]*\brel=(?:"stylesheet"|'stylesheet'|stylesheet\b))[^>]*>[ \t]*\r?\n?/gi;
const MODULEPRELOAD_RE = /<link\b(?=[^>]*\brel=(?:"modulepreload"|'modulepreload'|modulepreload\b))[^>]*>/gi;
const ANCHOR_RE = /<script\b[^>]*>|<link\b[^>]*\brel=(?:"modulepreload"|'modulepreload')/gi;

function withFetchPriority(tag: string, priority: "high" | "low"): string {
  if (/\bfetchpriority=/i.test(tag)) return tag;
  return tag.replace(/\s*\/?>$/, (end) => ` fetchpriority="${priority}"${end}`);
}

function isPrintDeferredStylesheet(tag: string): boolean {
  return /\bmedia=(?:"print"|'print'|print\b)/i.test(tag);
}

/**
 * Places built `<link rel="stylesheet">` tags ahead of `<link rel="modulepreload">` and `<script>` blocks (right
 * after the tiny theme script, if present) while keeping their relative cascade order intact, and marks stylesheets
 * `fetchpriority="high"` vs `fetchpriority="low"` on module scripts and preloads so CSS is never starved on slow links.
 */
export function prioritizeHeadStylesheets(html: string): string {
  const headMatch = HEAD_RE.exec(html);
  if (!headMatch) return html;
  const [, openHead, headBody = "", closeHead] = headMatch;
  const noscripts: string[] = [];
  const maskedBody = headBody.replace(NOSCRIPT_RE, (block) => {
    const token = `__AGENTES_NOSCRIPT_${noscripts.length}__`;
    noscripts.push(block);
    return token;
  });
  const links: string[] = [];
  const stripped = maskedBody
    .replace(STYLESHEET_RE, (tag) => {
      const trimmed = tag.trim();
      links.push(withFetchPriority(trimmed, isPrintDeferredStylesheet(trimmed) ? "low" : "high"));
      return "";
    })
    .replace(MODULEPRELOAD_RE, (tag) => withFetchPriority(tag, "low"));
  if (links.length === 0) return html;

  let insertAt = -1;
  ANCHOR_RE.lastIndex = 0;
  for (let match = ANCHOR_RE.exec(stripped); match !== null; match = ANCHOR_RE.exec(stripped)) {
    const snippet = stripped.slice(match.index, match.index + 500);
    // Keep the tiny synchronous theme-attribute inline script ahead so dark/light background applies before paint.
    if (
      /^<script\b(?![^>]*\bsrc=)(?![^>]*\btype=["']module["'])/i.test(match[0]) &&
      snippet.includes("dataset.theme")
    ) {
      const end = stripped.indexOf("</script>", match.index);
      if (end !== -1) {
        ANCHOR_RE.lastIndex = end + "</script>".length;
        continue;
      }
    }
    insertAt = match.index;
    break;
  }

  const block = `    ${links.join("\n    ")}\n    `;
  const combinedBody =
    insertAt >= 0
      ? `${stripped.slice(0, insertAt)}${block}${stripped.slice(insertAt)}`
      : `${stripped.trimEnd()}\n    ${links.join("\n    ")}\n  `;
  const nextBody = combinedBody.replace(/__AGENTES_NOSCRIPT_(\d+)__/g, (_m, idx) => noscripts[Number(idx)] ?? "");
  return `${html.slice(0, headMatch.index)}${openHead}${nextBody}${closeHead}${html.slice(headMatch.index + headMatch[0].length)}`;
}

/** Reorders `<head>` during production builds so render-blocking stylesheets are discovered first. */
export function headOrder(): Plugin {
  return {
    name: "talos:head-order",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        return prioritizeHeadStylesheets(html);
      },
    },
  };
}
