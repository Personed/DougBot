import { useState } from "react";
import { GenCard } from "./GenCard";

/** How long a picture usually takes: the bar is near its end by then. */
export const IMAGE_EXPECTED_MS = 25_000;

/**
 * Where a picture an agent is making will show, while it makes it (`makingImage`): the frame of a generated picture
 * with the Doug in pixels filling with lime over "GERANDO SUA IMAGEM…" (`GenCard`, ADR doug-0011), until the reply
 * takes its place with the picture, or with its own card while the service makes it.
 */
export function ImageMaking() {
  const [since] = useState(() => Date.now());
  return (
    <div className="artifact-cards">
      <GenCard slides={[{ key: "making", kind: "image", state: "waiting", since, expectedMs: IMAGE_EXPECTED_MS }]} />
    </div>
  );
}
