import { type Message, pendingGenerationsOf, useMediaGenerationsOf } from "@talos/client";
import { useOrgId } from "../shared/hooks";
import { GenCard, type GenSlide } from "./GenCard";
import { IMAGE_EXPECTED_MS } from "./ImageMaking";

/** How long a video usually takes: the bar is near its end by then. */
const VIDEO_EXPECTED_MS = 180_000;

/**
 * The pictures and videos a reply holds the place of while they are made (`meta.generations`, ADR doug-0011), as the
 * web's: one card for all of them (swiped through when there are several, their credits summed), each the Doug in
 * pixels until it is done, then the picture arriving in its place. A failed one says so in its slide.
 */
export function GenerationsInReply({ message }: { message: Pick<Message, "meta" | "createdAt"> }) {
  const orgId = useOrgId();
  const list = pendingGenerationsOf(message.meta);
  const views = useMediaGenerationsOf(
    orgId,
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
  return <GenCard slides={slides} aspect={list[0]?.aspect ?? null} />;
}
