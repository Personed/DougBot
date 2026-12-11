export const WORK_RECOVERY_MAX_RETRIES = 5;
export const WORK_RECOVERY_STALE_MS = 6 * 60 * 60_000;
export const WORK_RECOVERY_BACKOFF_MS = [30_000, 2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000] as const;
