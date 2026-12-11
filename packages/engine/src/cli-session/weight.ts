import { MCP_ALWAYS_LOAD, MCP_TOOLS_MAX, type McpToolInfo } from "@talos/adapters";
import type { Executor } from "@talos/db";
import type { BrainTool } from "../brains/types";
import { cutText } from "../format";
import { addRunStep } from "../runs";
import type { JsonSchema } from "../tools/json-schema";
import { toBrainSchema } from "../tools/schema-compat";

/**
 * The weight of what a CLI session sends the model (docs/adr/doug-0068-agent-as-cli-session.md, addendum
 * 2026-12-05): each `# ` section of the system text and the bridge's `tools/list`, in characters, kept on the run's
 * `context` steps so production shows where the weight is. Sizes only, never text.
 */

/** Most characters of one tool's description on the bridge. */
export const MCP_DESCRIPTION_MAX = 4000;

/** A `maxLength` from this up is a limit no answer meets by accident: left out of the listing. */
export const LISTED_MAX_LENGTH_FROM = 4000;

/**
 * A schema as the listing shows it (doug-0068 addendum 2026-12-06): without the bounds that tell the model nothing,
 * `minLength` 1 (not empty) and a `maxLength` of thousands. The Tool Gateway still checks every call against the
 * tool's own schema and its refusal names the bound ("too long (at most 8000 characters)"), so a call that misses
 * one learns it there instead of every list carrying it.
 */
export function listedSchema(schema: JsonSchema): JsonSchema {
  const lean = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(lean);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === "minLength" && typeof value === "number" && value <= 1) continue;
      if (key === "maxLength" && typeof value === "number" && value >= LISTED_MAX_LENGTH_FROM) continue;
      // `properties` maps names to schemas, never bounds: a property may be called `maxLength`.
      out[key] =
        key === "properties" && value && typeof value === "object"
          ? Object.fromEntries(Object.entries(value).map(([name, s]) => [name, lean(s)]))
          : key === "enum" || key === "required" || key === "const" || key === "default"
            ? value
            : lean(value);
    }
    return out;
  };
  return lean(schema) as JsonSchema;
}

/** The bridge's `tools/list` as the runner gets it: schemas the coding CLIs accept, lean, and descriptions cut. */
export function mcpListing(tools: readonly BrainTool[]): McpToolInfo[] {
  return tools.slice(0, MCP_TOOLS_MAX).map((t) => ({
    name: t.name,
    description: cutText(t.description, MCP_DESCRIPTION_MAX),
    inputSchema: listedSchema(toBrainSchema(t.inputSchema)),
    ...(t.upFront ? { _meta: { [MCP_ALWAYS_LOAD]: true } } : {}),
  }));
}

const sizeOf = (v: unknown) => JSON.stringify(v ?? null).length;

/** How many of the heaviest tools a run's context step keeps, each as its name and size alone, never its description. */
export const TOOLS_LIST_HEAVIEST = 20;

/** How heavy a listing is: count, characters of the whole, of its descriptions, and its heaviest tools. */
export function toolsListWeight(listed: readonly McpToolInfo[], top = TOOLS_LIST_HEAVIEST) {
  const each = listed.map((t) => ({ name: t.name, chars: sizeOf(t), description: t.description.length }));
  return {
    count: listed.length,
    chars: sizeOf(listed),
    descriptionChars: each.reduce((n, t) => n + t.description, 0),
    heaviest: [...each]
      .sort((a, b) => b.chars - a.chars)
      .slice(0, top)
      .map((t) => [t.name, t.chars] as const),
  };
}

/** Runs whose listing was already recorded, with its size: a run's turns list again, and the same list once is enough. */
const recorded = new Map<string, number>();
const RECORDED_MAX = 2000;

/** Keeps the listing's weight on the run (once per run and size); never fails the listing. */
export function recordToolsList(db: Executor, id: { orgId: string; runId: string }, listed: readonly McpToolInfo[]) {
  const weight = toolsListWeight(listed);
  if (recorded.get(id.runId) === weight.chars) return;
  if (recorded.size >= RECORDED_MAX) recorded.clear();
  recorded.set(id.runId, weight.chars);
  void addRunStep(db, { id: id.runId, orgId: id.orgId }, "context", { toolsList: weight }).catch(() => {});
}
