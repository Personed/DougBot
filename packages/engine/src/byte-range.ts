// A `Range` header read against a file's size, for every route that serves stored files in parts: the approval
// portal's post files and the Drive's (a video in the chat starts at once and jumps without the whole file).

/**
 * The most one `bytes=` read answers with (`8 MiB`): a player's jump reads a chunk, never an hour of video at once.
 * An open range (`bytes=0-`) is that chunk, so a store that reads parts is never asked for a whole long file.
 */
export const PORTAL_FILE_RANGE_BYTES = 8 * 1024 * 1024;

/**
 * A `Range` header against a file's size: the part, null (the whole file), or `"bad"` for a part off the end of it
 * (a `416`, whose `Content-Range` reads `bytes *` and then the size).
 *
 * Anything the server doesn't understand is ignored and the whole file answered (`200`), as RFC 9110 lets it: a unit
 * that isn't `bytes` (`items=0-5`), a header with no numbers in it (`bytes=`, `bytes=-`), a multi-range one
 * (`bytes=0-1,4-5`: one part would answer something else than was asked), and a range that ends before it starts
 * (`bytes=5-2`: no bytes can be taken from it). A part past the file's end is the `bad` a `416` answers. An open range
 * (`bytes=0-`) and a suffix one (`bytes=-N`) end at most `PORTAL_FILE_RANGE_BYTES` past the start the range names.
 * `cap` is that limit: a caller that streams the part (`BlobStore.streamRange`) passes `Infinity` and answers exactly
 * what was asked, which Apple's player needs (it gives up on a shorter part than it asked for).
 */
export function rangePart(
  header: string | undefined,
  size: number,
  cap = PORTAL_FILE_RANGE_BYTES,
): { start: number; end: number } | "bad" | null {
  if (!header) return null;
  // A multi-range header is ignored: the RFC 9110 lets a server answer the whole representation, and one part would
  // silently answer something the caller didn't ask for.
  if (header.includes(",")) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  // Another unit, or nothing a range can be made of: no range at all, and the whole file.
  if (!match) return null;
  if (!match[1] && !match[2]) return null;
  const last = size - 1;
  // `bytes=-N`: the last N bytes, as many as the file has (a suffix range asks for its own length and is never
  // shortened by the cap the way an open one is).
  if (!match[1]) {
    const wanted = Number(match[2]);
    if (!Number.isInteger(wanted) || wanted <= 0) return null;
    if (size === 0) return "bad";
    return { start: Math.max(0, size - wanted), end: last };
  }
  const start = Number(match[1]);
  if (!Number.isInteger(start)) return null;
  // A closed range that ends before it starts takes nothing from the file: ignored as one the server doesn't make
  // sense of, never the `416` a part past the end gets.
  if (match[2] !== "" && Number(match[2]) < start) return null;
  if (start >= size) return "bad";
  // An open range (`bytes=0-`) is one read's cap; a closed one keeps what it asks, up to its own cap as well.
  const asked = match[2] === "" ? Number.POSITIVE_INFINITY : Number(match[2]);
  const end = Math.min(asked, start + cap - 1, last);
  return { start, end };
}
