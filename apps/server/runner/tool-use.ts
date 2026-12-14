/**
 * What an agent's tool uses on this computer, for the desktop app's notch and tray: the computer (its screen,
 * mouse and keys) or a browser. A brain's own tools say it by name (Claude Code's computer use and browser MCP
 * servers, Codex's `computer_use` and `browser_use`); ours say it by the request that reaches the runner
 * (`desktop.*`, `browser.*`). Anything else is neither: a command, a file, a thought.
 */
export type ToolUse = "computer" | "browser";

const COMPUTER_NAME = /(^|[_-])(computer|cua|screen|desktop)([_-]|$)/i;
const BROWSER_NAME = /browser|chrome|chromium|playwright|puppeteer|webdriver|selenium/i;

/** By a tool's name as the CLI said it (`mcp__computer-use__click`, `computer_use`, `mcp__playwright__navigate`…). */
export function toolUseOf(name: string): ToolUse | null {
  const n = name.trim();
  if (!n) return null;
  // An MCP tool: its server's name says the most (`mcp__<server>__<tool>`), its tool's next.
  const parts = n.startsWith("mcp__") ? n.slice(5).split("__") : [n];
  for (const part of parts) {
    if (BROWSER_NAME.test(part)) return "browser";
    if (COMPUTER_NAME.test(part)) return "computer";
  }
  return null;
}

/** By the request one of our own tools sent the runner. */
export function requestUseOf(op: string): ToolUse | null {
  if (op === "desktop.act" || op === "desktop.look" || op === "desktop.capture" || op.startsWith("mac.")) {
    return "computer";
  }
  if (op === "browser.act" || op === "browser.batch" || op === "browser.capture") return "browser";
  return null;
}
