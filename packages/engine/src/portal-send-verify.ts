import type { ApprovalPortal, PortalItem, PortalJob, PortalType } from "@talos/adapters";

/** Video extensions accepted as media for a reel. */
export const PORTAL_VIDEO_NAME = /\.(mp4|m4v|mov|webm|mkv)$/i;

/** Whether a file name is a video (and therefore valid media for a reel). */
export const isPortalVideoName = (name: string): boolean => PORTAL_VIDEO_NAME.test(name.trim());

export interface VerifyPortalPostInput {
  client: string;
  item: string;
  type: PortalType;
  expectedFiles: number;
  hasCover: boolean;
}

export type VerifyPortalPostResult = { ok: true; post: PortalItem | null } | { ok: false; reason: string };

/**
 * Confirms a sent post actually landed at the approval portal with all expected media files (and video/cover for reels)
 * before the originating card is considered consumed. When a minimal test mock omits `portal.items`, skips remote lookup.
 */
export async function verifyPortalPost(
  portal: ApprovalPortal,
  input: VerifyPortalPostInput,
): Promise<VerifyPortalPostResult> {
  if (typeof portal.items !== "function") return { ok: true, post: null };
  let items: PortalItem[];
  try {
    items = await portal.items();
  } catch (error) {
    return {
      ok: false,
      reason: `não foi possível conferir o post no portal: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const post = items.find((i) => i.client === input.client && i.id === input.item);
  if (!post) {
    return { ok: false, reason: `o post ${input.item} não foi encontrado no portal após a subida` };
  }
  if (post.files < input.expectedFiles) {
    return {
      ok: false,
      reason: `o post ${input.item} entrou no portal com ${post.files} arquivo(s), esperado ${input.expectedFiles}`,
    };
  }
  if (input.type === "reel" && (post.type !== "reel" || !post.video)) {
    return {
      ok: false,
      reason: `o post ${input.item} não foi confirmado como reel com vídeo no portal`,
    };
  }
  if (input.hasCover && post.missing.includes("cover")) {
    return {
      ok: false,
      reason: `a capa do post ${input.item} não foi confirmada no portal`,
    };
  }
  return { ok: true, post };
}

/**
 * If a portal backend prematurely linked `card.item` to an unverified or failed post, unlinks it so the card
 * remains intact and unconsumed on the team's board.
 */
export async function unlinkCardIfConsumed(
  portal: ApprovalPortal,
  client: string,
  cardId: string | null | undefined,
  itemId: string | null | undefined,
  by?: string,
): Promise<void> {
  if (!cardId || !itemId) return;
  if (typeof portal.cards !== "function" || typeof portal.updateCard !== "function") return;
  const card = (await portal.cards(client).catch(() => [])).find((c) => c.id === cardId);
  if (card && card.item === itemId) {
    await portal.updateCard(card.id, { item: null }, by).catch(() => undefined);
  }
}

/**
 * Confirms an asynchronous send job reporting `done` actually landed at the approval portal with media files.
 * If the post is missing or empty, unlinks any prematurely linked card and returns a `failed` job; network errors
 * propagate so job polling can retry instead of falsely marking a healthy send failed.
 */
export async function verifyDonePortalJob(portal: ApprovalPortal, job: PortalJob, by?: string): Promise<PortalJob> {
  if (job.state !== "done" || !job.item || typeof portal.items !== "function") return job;
  const items = await portal.items();
  const post = items.find((i) => i.client === job.client && i.id === job.item);
  if (post && post.files >= 1) return job;
  if (typeof portal.cards === "function" && typeof portal.updateCard === "function") {
    const cards = await portal.cards(job.client).catch(() => []);
    for (const card of cards) {
      if (card.item === job.item) {
        await portal.updateCard(card.id, { item: null }, by).catch(() => undefined);
      }
    }
  }
  return {
    ...job,
    state: "failed",
    error: !post
      ? `o post ${job.item} não foi encontrado no portal após a subida`
      : `o post ${job.item} entrou no portal sem arquivos`,
  };
}
