import type { Config } from "@dougbot/config";
import type { Database } from "@dougbot/db";
import { checkServerLatest, serverCheckDue } from "@dougbot/engine/server-latest";
import { isAgentesCloud } from "@dougbot/engine/telemetry";
import type { Logger } from "./logger";

/** How often the server looks whether the day's check is due (the check itself is once a day, kept in the database). */
export const SERVER_CHECK_TICK_MS = 60 * 60_000;
/** The first look after boot: the server answers people first. */
export const SERVER_CHECK_FIRST_MS = 60_000;

type Timers = {
  set: (run: () => void, ms: number) => unknown;
  clear: (timer: unknown) => void;
};
const REAL_TIMERS: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** Whether this server asks at all: on by default, never on DougBot's own servers (they are the newest). */
export function serverCheckOn(config: Pick<Config, "SERVER_UPDATE_CHECK" | "PUBLIC_URL">) {
  return config.SERVER_UPDATE_CHECK === "on" && !isAgentesCloud(config.PUBLIC_URL);
}

/**
 * The daily check for a newer DougBot server (docs/adr/doug-0071-outdated-server-notice.md): asks
 * `SERVER_UPDATE_URL`'s `/api/server/latest` once a day, and right after this server changed commit. The due time lives
 * in the database, so a restart neither repeats it nor delays it, and replicas share it.
 */
export function startServerUpdateCheck(deps: {
  db: Database;
  config: Pick<Config, "SERVER_UPDATE_CHECK" | "SERVER_UPDATE_URL" | "PUBLIC_URL" | "DOUG_COMMIT">;
  log: Logger;
  fetch?: typeof fetch;
  timers?: Timers;
}) {
  const { db, config, log } = deps;
  if (!serverCheckOn(config)) return null;
  const timers = deps.timers ?? REAL_TIMERS;
  let timer: unknown = null;
  let stopped = false;

  const look = async () => {
    if (!(await serverCheckDue(db, config.DOUG_COMMIT))) return;
    const outcome = await checkServerLatest(db, {
      url: config.SERVER_UPDATE_URL,
      commit: config.DOUG_COMMIT,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });
    log.debug("server update check", { outcome });
  };
  const next = (ms: number) => {
    if (stopped) return;
    timer = timers.set(() => {
      look()
        .catch((error) => log.debug("server update check failed", { error: String(error) }))
        .finally(() => next(SERVER_CHECK_TICK_MS));
    }, ms);
  };
  next(SERVER_CHECK_FIRST_MS);
  return {
    /** Test hook: look now. */
    look,
    stop() {
      stopped = true;
      if (timer !== null) timers.clear(timer);
    },
  };
}
