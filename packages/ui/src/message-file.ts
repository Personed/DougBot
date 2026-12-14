/**
 * The file a message of only files is listed by, wherever a line of it shows (a conversation's last message, a
 * notification, a push, a pin): a picture, said as "📷 Foto" in the reader's language, or any other file, said by its
 * name. The server and the apps read the same rule here.
 */
export interface MessageFile {
  kind: "photo" | "file";
  name: string;
}

/** Names of pictures whose size the server doesn't read from their bytes, or stored before it did. */
const PICTURE_NAME = /\.(png|jpe?g|gif|webp|svg|heic|heif|avif|bmp|tiff?)$/i;

/** The first file still there on a message (`meta.artifacts`), whatever words are beside it; null with none. */
export function messageFileOf(meta: Record<string, unknown> | null | undefined): MessageFile | null {
  const files = meta?.artifacts;
  if (!Array.isArray(files)) return null;
  for (const entry of files) {
    const f = entry as { title?: unknown; width?: unknown; height?: unknown; deleted?: unknown } | null;
    if (!f || f.deleted === true || typeof f.title !== "string") continue;
    const name = f.title.trim();
    if (!name) continue;
    const sized = Number(f.width) > 0 && Number(f.height) > 0;
    return { kind: sized || PICTURE_NAME.test(name) ? "photo" : "file", name };
  }
  return null;
}
