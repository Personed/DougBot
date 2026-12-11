/** Minimal boot entry for initial web chunks without importing non-boot query/hook barrels. */
import type { ApiClient } from "./api/client";
import type { FetchLike } from "./api/http";
import { createHttpApi, HEALTH_PATH } from "./api/http-client";

export * from "./api/boot-queries";
export type { ApiClient } from "./api/client";
export * from "./api/context";
export * from "./api/http";
export * from "./api/keys";
export * from "./api/outbox";
export * from "./api/snapshot";
export type { Me, SignInOptions, SignInProvider, WorkspaceBoot } from "./api/types";
export { isGone, noAnswer, serverUnreachable, sessionEnded } from "./lib/error-checks";
export { rightHandOf } from "./lib/right-hand-id";
export { startPlace } from "./lib/start-place";
export { labShape } from "./lib/workspace-shape";
export type { SocketFactory } from "./realtime/connection";
export { hasWallet, walletUnreached } from "./wallet/flags";
export { HEALTH_PATH };

/** The client the web app uses: the real backend on the same origin (`/api/health`, `/api/app/*`). */
export function createApiClient(options: { fetch?: FetchLike } = {}): ApiClient {
  return createHttpApi({ fetch: options.fetch });
}
