import { useYouTubeVideo } from "@talos/client";
import {
  type YouTubeLink,
  youtubeEmbedUrl,
  youtubeLinksIn,
  youtubePictureUrl,
  youtubeTime,
  youtubeWatchUrl,
} from "@talos/client/lib/youtube";
import { Icon } from "@talos/ui";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { besideClick } from "@/lib/extension";

/**
 * The YouTube videos a message links to, as cards under its words (docs/adr/doug-0150-youtube-cards.md): the picture,
 * title and channel come from our server, and the player (`youtube-nocookie.com`) loads only after a click, in the
 * card's own place. A video YouTube doesn't show leaves its link as it was, with no card.
 */
export function YouTubeCards({ orgId, body }: { orgId: string; body: string }) {
  const links = useMemo(() => youtubeLinksIn(body), [body]);
  if (links.length === 0) return null;
  return (
    <div className="yt-cards">
      {links.map((link) => (
        <YouTubeCard key={link.id} orgId={orgId} link={link} />
      ))}
    </div>
  );
}

function YouTubeCard({ orgId, link }: { orgId: string; link: YouTubeLink }) {
  const { t } = useTranslation();
  const video = useYouTubeVideo(orgId, link.id);
  const [playing, setPlaying] = useState(false);
  const [noPicture, setNoPicture] = useState(false);
  // Gone, private or not embeddable: the link in the words is all there is.
  if (video.data === null) return null;
  const title = video.data?.title ?? "";
  const watch = youtubeWatchUrl(link);
  return (
    <figure className="yt-card" aria-busy={video.isPending || undefined}>
      <div className="yt-card__stage">
        {playing ? (
          <iframe
            className="yt-card__player"
            src={youtubeEmbedUrl(link)}
            title={title || t("chat.youtube.video")}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : (
          <>
            {!noPicture && (
              <img
                className="yt-card__picture"
                src={youtubePictureUrl(orgId, link.id)}
                alt=""
                loading="lazy"
                decoding="async"
                onError={() => setNoPicture(true)}
              />
            )}
            {link.start > 0 && <span className="yt-card__from">{youtubeTime(link.start)}</span>}
            <button
              type="button"
              className="ac-video__big"
              aria-label={t("chat.youtube.play", { title: title || t("chat.youtube.video") })}
              onClick={() => setPlaying(true)}
            >
              <Icon name="play" />
            </button>
          </>
        )}
      </div>
      <figcaption className="yt-card__text">
        {video.isPending ? (
          <span className="yt-card__ghost" aria-hidden="true" />
        ) : (
          <a
            className="yt-card__title"
            href={watch}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => besideClick(e, watch)}
          >
            {title || t("chat.youtube.video")}
          </a>
        )}
        <span className="yt-card__channel">
          {video.data?.channel ? t("chat.youtube.on", { channel: video.data.channel }) : t("chat.youtube.site")}
        </span>
      </figcaption>
    </figure>
  );
}
