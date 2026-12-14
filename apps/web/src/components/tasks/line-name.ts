import { shownName } from "@talos/client/lib/shown-name";

/** Display name for an agent or channel line, falling back cleanly when missing. */
export const lineName = (name: string | undefined, fallback: string) => (name ? shownName(name) : fallback);
