import { type ArtifactDeps, artifactFileAs } from "./artifacts";
import { replyThreadOf } from "./runs";
import type { ToolContext } from "./tools/types";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** A name on one line, without what a path, a header or an approval card splits on. */
const plainName = (name: string) => {
  const clean = name
    .replace(/\p{Cc}/gu, " ")
    .replace(/["|\\/]/g, "-")
    .trim();
  return [...clean].slice(0, 200).join("") || "file";
};

/** Said of every input that takes a file. */
export const DRIVE_FILE_INPUT =
  "A Drive file's artifact id (a file people sent in the conversation has one; a file on your computer: upload_file first).";

/**
 * A Drive file to send out through a connected service (an email's attachment, an upload), read as the agent: refused
 * when it may not read it. A written document or a table goes as its PDF, the way people open one; any other file as
 * it is.
 */
export async function driveFileFor(deps: ArtifactDeps, ctx: ToolContext, id: string) {
  if (!UUID.test(id)) {
    throw new Error(
      `"${id.slice(0, 80)}" is not a Drive file's artifact id. A file on your computer goes to the Drive first (upload_file): use the id it gives.`,
    );
  }
  const artifacts = { ...deps, db: ctx.db };
  const actor = {
    type: "agent" as const,
    agentId: ctx.agentId,
    channelId: ctx.channelId,
    threadId: replyThreadOf(ctx),
    runId: ctx.runId,
  };
  const read = (format?: "pdf") => artifactFileAs(artifacts, actor, ctx.orgId, id, format ? { format } : {});
  const first = await read();
  const file = /^(text\/markdown|application\/json)/.test(first.contentType)
    ? await read("pdf").catch(() => first)
    : first;
  return {
    filename: plainName(file.filename),
    contentType: file.contentType.split(";")[0]?.trim() || "application/octet-stream",
    data: file.body,
  };
}
