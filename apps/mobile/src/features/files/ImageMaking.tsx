import type { AgentColorName } from "@talos/ui/agent/engine";
import { useState } from "react";
import { GenCard } from "./GenCard";

/** How long a picture usually takes: the bar is near its end by then. */
export const IMAGE_EXPECTED_MS = 25_000;

/**
 * Where a picture an agent is making will show, while it makes it (`makingImage`), as the web's `ImageMaking`: the
 * frame of a generated picture with the Doug in pixels filling with lime over "GERANDO SUA IMAGEM…" (`GenCard`, ADR
 * doug-0011), until the reply takes its place with the picture. `color` is kept for the callers.
 */
export function ImageMaking(_: { color?: AgentColorName }) {
  const [since] = useState(() => Date.now());
  return (
    <GenCard slides={[{ key: "making", kind: "image", state: "waiting", since, expectedMs: IMAGE_EXPECTED_MS }]} />
  );
}
