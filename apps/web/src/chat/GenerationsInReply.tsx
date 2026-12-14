import { type Message, pendingGenerationsOf, useMediaGenerationsOf } from "@talos/client";
import { GenCard, type GenSlide } from "@/components/artifacts/GenCard";
import { IMAGE_EXPECTED_MS } from "@/components/artifacts/ImageMaking";
import { useOrg } from "@/components/org-context";

/** How long a video usually takes: the bar is near its end by then. */
const VIDEO_EXPECTED_MS = 180_000;

/**
 * The pictures and videos a reply holds the place of while they are made (`meta.generations`, ADR doug-0011): one card
 * for all of them (a gallery when there are several, their credits summed), each the Doug in pixels until it is done,
 * then the file itself arriving in its place. A failed one says so in its slide, with the credits back.
 */
export function GenerationsInReply({ message }: { message: Message }) {
  const { org } = useOrg();
  const list = pendingGenerationsOf(message.meta);
  const views = useMediaGenerationsOf(
    org.id,
    list.map((g) => g.id),
  );
  if (list.length === 0) return null;
  const slides: GenSlide[] = list.map((g, i) => {
    const v = views[i];
    return {
      key: g.id,
      kind: g.kind,
      state: !v
        ? "loading"
        : v.status === "failed"
          ? "failed"
          : v.status === "succeeded" && v.artifactId
            ? "done"
            : "waiting",
      since: v ? Date.parse(v.createdAt) : Date.parse(message.createdAt),
      expectedMs: g.kind === "video" ? VIDEO_EXPECTED_MS : IMAGE_EXPECTED_MS,
      artifactId: v?.artifactId ?? null,
      version: 1,
      facts: v
        ? {
            model: v.model,
            quality: v.options.quality ?? null,
            aspect: v.options.aspect ?? g.aspect ?? null,
            seconds: v.options.seconds ?? null,
            credits: v.credits,
          }
        : null,
    };
  });
  return (
    <div className="artifact-cards">
      {/* Its shape before the generations are read: the aspect the reply wrote. */}
      <GenCard slides={slides} aspect={list[0]?.aspect ?? null} />
    </div>
  );
}
