import { calendarTools } from "./google/calendar";
import { driveTools } from "./google/drive";
import { gmailTools } from "./google/gmail";
import { googleAccount, googleRevoke } from "./google/oauth";
import type { NativeService } from "./types";

/**
 * Unified native Google Workspace connector (ADR doug-0099): Gmail, Google Calendar, and Google Drive through one
 * direct Google OAuth 2.0 connection with incremental permission bundles.
 */
export const googleWorkspace: NativeService = {
  tools: {
    ...gmailTools,
    ...calendarTools,
    ...driveTools,
  },
  account: googleAccount,
  revoke: googleRevoke,
};
