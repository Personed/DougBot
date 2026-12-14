import { useMembers } from "@talos/client/core-queries";
import { cx, initialsOf, LogoMark } from "@talos/ui/boot";
import { type CSSProperties, type HTMLAttributes, useEffect, useState } from "react";
import { useOrg } from "@/components/org-context";

export interface PersonAvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  name: string;
  initials?: string;
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  imageUrl?: string | null;
  framed?: boolean;
  labelled?: boolean;
  style?: CSSProperties;
}

const markAvatarLoaded = (img: HTMLImageElement | null) => {
  if (img?.complete && img.naturalWidth > 0) img.setAttribute("data-loaded", "");
};

const onAvatarLoad = (e: { currentTarget: HTMLImageElement }) => e.currentTarget.setAttribute("data-loaded", "");

/** Lightweight person avatar matching `.ac-avatar` without pulling `BotFace`, `engine`, or `@talos/ui` barrel. */
export function PersonAvatar({
  name,
  initials,
  size = "md",
  imageUrl,
  framed,
  labelled,
  className,
  style,
  ...rest
}: PersonAvatarProps) {
  const [photoFailed, setPhotoFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new address gets a new try
  useEffect(() => setPhotoFailed(false), [imageUrl]);
  const tile = framed ?? (size !== "xs" && size !== "xl");
  const a11y = labelled ? ({ role: "img", "aria-label": name } as const) : ({ "aria-hidden": true } as const);
  const shownInitials = initials ?? initialsOf(name);
  return (
    <span
      className={cx("ac-avatar", size !== "md" && `ac-avatar--${size}`, tile && "ac-avatar--framed", className)}
      {...a11y}
      data-kind="person"
      style={style}
      {...rest}
    >
      {imageUrl && !photoFailed ? (
        <>
          <span className="ac-avatar__initials" aria-hidden="true">
            {shownInitials}
          </span>
          <img
            ref={markAvatarLoaded}
            src={imageUrl}
            alt=""
            loading="lazy"
            onLoad={onAvatarLoad}
            onError={() => setPhotoFailed(true)}
          />
        </>
      ) : (
        <span className="ac-avatar__initials">{shownInitials}</span>
      )}
    </span>
  );
}

/** My face as this workspace shows it (without presence badge): my photo, else my initials. */
export function MyFace(props: Omit<PersonAvatarProps, "name" | "imageUrl">) {
  const { org, me } = useOrg();
  const members = useMembers(org.id).data;
  const photo = members?.find((m) => m.userId === me.user.id)?.image ?? me.user.image;
  return <PersonAvatar {...props} name={me.user.name} imageUrl={photo} />;
}

/** A channel's photo (like a group's picture), a rounded square where its "#" goes. */
export function ChannelPhoto({ icon, size = 16, className }: { icon: string; size?: number; className?: string }) {
  return (
    <img
      className={cx("channel-photo", className)}
      src={icon}
      alt=""
      width={size}
      height={size}
      decoding="async"
      draggable={false}
    />
  );
}

/**
 * The workspace's mark: its logo when there is one, else its initial on a quiet tile (the Doug is the product's
 * signature, never a workspace's: one mark, never repeated beside it). With no name, the Doug.
 */
export function OrgMark({
  logo,
  name,
  size = 28,
  className,
}: {
  logo?: string | null;
  name?: string;
  size?: number;
  className?: string;
}) {
  if (logo) return <img className={cx("org-mark", className)} src={logo} alt="" width={size} height={size} />;
  if (name)
    return (
      <span
        className={cx("org-mark", "org-mark--initial", className)}
        style={{ width: size, height: size, fontSize: Math.round(size * 0.46) }}
        aria-hidden="true"
      >
        {[...name.trim()][0]?.toLocaleUpperCase() ?? "?"}
      </span>
    );
  return <LogoMark className={className} size={size} />;
}
