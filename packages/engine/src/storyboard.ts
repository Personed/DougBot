import { renderStoryboardMedia, STORYBOARD_LIMITS, type StoryboardFormat } from "@talos/adapters";
import { type BlockViewPart, blockPartAt, compileBlock, viewBlock } from "@talos/ui/blocks/spec";
import { type ArtifactDeps, createFileArtifact, getArtifact } from "./artifacts";
import { getBlockState } from "./block-state";
import { requireChannelAccess } from "./channels";
import { ForbiddenError, NotFoundError, TooManyError, ValidationError } from "./errors";
import { can } from "./organizations";

export interface StoryboardPreviewInput {
  version: number;
  part: string;
  format: StoryboardFormat;
  locale?: string;
}

const tooLong = () => new ValidationError("A preview takes up to 12 scenes and 60 seconds", "storyboard.length");
let active = 0;

function clock(value: string) {
  const parts = value.split(":").map(Number);
  return parts.length === 1 ? parts[0] : (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
}

function sceneDurations(timeline: Extract<BlockViewPart, { kind: "timeline" }>) {
  if (timeline.items.length > STORYBOARD_LIMITS.scenes) throw tooLong();
  let end = 0;
  const exact: number[] = [];
  for (const scene of timeline.items) {
    const range = /^(\d{1,2}(?::\d{2})?)\s*[-–—]\s*(\d{1,2}(?::\d{2})?)$/.exec(scene.time.trim());
    if (!range) break;
    const left = clock(range[1] ?? "");
    const right = clock(range[2] ?? "");
    if (left !== end || right <= left) break;
    exact.push(right - left);
    end = right;
  }
  if (exact.length === timeline.items.length) {
    if (end > STORYBOARD_LIMITS.seconds) throw tooLong();
    return exact;
  }
  if (timeline.durationSec > STORYBOARD_LIMITS.seconds) throw tooLong();
  const seconds = Math.max(1, timeline.durationSec / timeline.items.length);
  return timeline.items.map(() => seconds);
}

/** Makes a preview from the stored spec in the file's conversation and thread. */
export async function createStoryboardPreview(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  id: string,
  input: StoryboardPreviewInput,
  options: { render?: typeof renderStoryboardMedia; signal?: AbortSignal } = {},
) {
  const actor = { type: "person" as const, userId };
  const source = await getArtifact(deps, actor, orgId, id, input.version);
  const notFound = () => new NotFoundError("Storyboard not found");
  if (!source.channelId || source.content.kind !== "block" || !source.content.spec) throw notFound();
  const { membership } = await requireChannelAccess(deps.db, userId, orgId, source.channelId);
  if (!can(membership, "upload_files")) throw new ForbiddenError();
  const block = await getBlockState(deps, userId, orgId, id, input.version);
  const pt = input.locale?.toLowerCase().startsWith("pt");
  const { parts } = viewBlock(compileBlock(source.content.spec), block.state, {
    locale: pt ? "pt-BR" : "en",
    thousand: pt ? "mil" : "k",
  });
  const timeline = blockPartAt(parts, input.part);
  if (timeline?.kind !== "timeline") throw notFound();
  const durations = sceneDurations(timeline);
  if (active >= 2) throw new TooManyError("There are already two previews rendering", "storyboard.busy");
  active++;
  try {
    const scenes = timeline.items.map((scene, i) => ({
      title: (scene.stage || `${pt ? "Cena" : "Scene"} ${i + 1}`).slice(0, 180),
      caption: (scene.screen || scene.text).slice(0, 1500),
      seconds: durations[i] ?? 1,
    }));
    const render = options.render ?? renderStoryboardMedia;
    let bytes: Uint8Array | null;
    try {
      bytes = await render(scenes, input.format, { signal: options.signal });
    } catch {
      bytes = null;
    }
    if (!bytes || bytes.byteLength > STORYBOARD_LIMITS.bytes)
      throw new ValidationError("The server could not render the preview", "storyboard.render_failed");
    return await createFileArtifact(deps, actor, orgId, {
      title: `${(timeline.label || source.title).slice(0, 165)} · ${pt ? "Prévia" : "Preview"}`,
      name: `storyboard.${input.format}`,
      contentType: input.format === "gif" ? "image/gif" : "video/mp4",
      bytes,
      channelId: source.channelId,
      threadId: source.threadId,
    });
  } finally {
    active--;
  }
}
