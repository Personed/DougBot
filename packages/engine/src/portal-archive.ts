import { schema, sql } from "@talos/db";

const { portalPosts } = schema;

/**
 * Filter matching posts still active on the approval portal (not taken off into `portal_post_archive`).
 * Archiving hides a post from the client's page, notices, board, and agent reads without altering the post row itself.
 */
export const notArchivedSql = sql`not exists (select 1 from portal_post_archive pa where pa.post_id = ${portalPosts.id})`;
