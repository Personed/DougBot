import { and, eq, isNull, schema } from "@talos/db";
import type { ToolDefinition, ToolOutput, ToolSource } from "./tools/types";

const { artifacts } = schema;

export const SUGGEST_FILE_TOOL = "suggest_file";

/**
 * `suggest_file`: when a reply offers several files as options (three covers, two versions), the one the agent would
 * use. It rides on the reply as `meta.pick` (`{ artifactId }`, only when the reply carries that file): the apps check
 * it among the pictures, with "Usar" and "Mudar algo" under them, and with no mark they take the first. A way of
 * talking, not work: no scope, no side effect beyond the mark.
 */
export function createFilePickToolSource(): ToolSource {
  const tool: ToolDefinition = {
    name: SUGGEST_FILE_TOOL,
    description:
      "When your reply offers several files as options (covers, versions), marks the one you would use: people see it checked with a button to use it. Give the file's id from the tool that made it. Your reply still says why.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: { file_id: { type: "string", minLength: 1, maxLength: 64 } },
      required: ["file_id"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Suggest a file" }),
    async execute(input, ctx): Promise<ToolOutput> {
      const id = String((input as { file_id?: unknown }).file_id ?? "").trim();
      const [file] = /^[0-9a-f-]{36}$/i.test(id)
        ? await ctx.db
            .select({ id: artifacts.id, title: artifacts.title })
            .from(artifacts)
            .where(and(eq(artifacts.id, id), eq(artifacts.orgId, ctx.orgId), isNull(artifacts.deletedAt)))
            .limit(1)
        : [];
      if (!file) return { content: "No such file here: give the id the tool that made it returned.", isError: true };
      return { content: `Marked "${file.title}" as the one you'd use.`, data: { pick: { artifactId: file.id } } };
    },
  };
  return {
    name: "file-pick",
    async tools(ctx) {
      // Only where a reply can carry it: a run with an id that isn't in the background.
      return ctx.runId && !ctx.background ? [tool] : [];
    },
  };
}

/** The reply's pick (`meta.pick`): the marked file when the reply carries it, else none (the apps take the first). */
export function pickOnReply(
  pick: string | undefined,
  files: readonly { id: string }[],
): { artifactId: string } | undefined {
  return pick && files.some((f) => f.id === pick) ? { artifactId: pick } : undefined;
}
