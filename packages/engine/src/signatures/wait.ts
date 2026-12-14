/**
 * A run's wait on a signature request (docs/adr/doug-0171-draw-to-sign.md), kept apart from `requests.ts` so the
 * waits and the run hold can name it without importing the tools, the cards and the files (an import cycle).
 */

const PREFIX = "signature:";

/** A run's wait on a signature request: `signature:<request id>`. */
export const signatureWaitId = (requestId: string) => `${PREFIX}${requestId}`;

export const isSignatureWaitId = (id: string | null | undefined) => typeof id === "string" && id.startsWith(PREFIX);

/** The request a wait id names, or null. */
export const signatureOfWait = (id: string) => (isSignatureWaitId(id) ? id.slice(PREFIX.length) : null);
