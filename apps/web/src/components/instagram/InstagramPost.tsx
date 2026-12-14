import { CAPTION_FOLD, IG_GLYPHS, igInitials } from "@talos/client/lib/instagram-post";
import { Icon } from "@talos/ui";
import { type ReactNode, useState } from "react";
import "./instagram.css";

/*
 * A post as Instagram's feed shows it, drawn in one place for every screen that previews one: the client's approval
 * page (`ClientPortalApp`) and a design piece in a conversation (`ReviewCards`). Instagram's own dark look, whatever
 * the app's theme, so the piece reads as it will go out.
 */

/** Instagram's glyphs, outlined (shared with the phone). */
export const IG = IG_GLYPHS;

export const IgGlyph = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
    <path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** The profile's picture: its logo, else the name's first letters, inside Instagram's story ring. */
export function IgAvatar({ name, logo }: { name: string; logo?: string | null | undefined }) {
  return (
    <span className="ig-avatar" aria-hidden>
      {logo ? <img src={logo} alt="" /> : igInitials(name)}
    </span>
  );
}

/** The profile's line over the post. */
export function IgHead({ avatar, handle }: { avatar: ReactNode; handle: string }) {
  return (
    <p className="ig-head">
      {avatar}
      <strong>{handle}</strong>
      <Icon name="more" size={18} />
    </p>
  );
}

/** Heart, comment, send, the carousel's dots (one per slide, the one shown lit) and save. */
export function IgActions({ count, page }: { count: number; page: number }) {
  return (
    <div className="ig-actions" aria-hidden>
      <IgGlyph d={IG.heart} />
      <IgGlyph d={IG.comment} />
      <IgGlyph d={IG.send} />
      {count > 1 && (
        <span className="ig-dots">
          {Array.from({ length: count }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a slide's dot is its place, nothing else
            <i key={i} data-on={i + 1 === page || undefined} />
          ))}
        </span>
      )}
      <span className="ig-save">
        <IgGlyph d={IG.save} />
      </span>
    </div>
  );
}

/** The caption under the handle, two lines and "mais" past them, as the feed folds it. */
export function IgCaption({
  handle,
  caption,
  empty,
  more,
}: {
  handle: string;
  caption: string;
  /** Said in place of a caption there is none of; nothing: no caption line. */
  empty?: string | undefined;
  more: string;
}) {
  const [open, setOpen] = useState(false);
  const text = caption.trim();
  if (!text && !empty) return null;
  return (
    <>
      <p className="ig-caption" data-open={open || undefined}>
        <strong>{handle}</strong> {text || empty}
      </p>
      {text.length > CAPTION_FOLD && !open && (
        <button type="button" className="ig-more" onClick={() => setOpen(true)}>
          {more}
        </button>
      )}
    </>
  );
}
