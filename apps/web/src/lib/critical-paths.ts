/**
 * The addresses whose first screen `app-critical-*.css` was cut for (vite-split-css.ts: sign-in, a workspace's home,
 * a channel or a DM). Any other first screen (the download page, a client's portal, an invitation, the docs…) has its
 * rules in `app-deferred-*.css`, so that stylesheet loads at once there instead of seconds later: without it the
 * download page's drawings were drawn eight times the screen's size.
 *
 * A pattern's source, not a RegExp, so the page's inline script in index.html tests the same thing before the app
 * loads.
 */
export const CRITICAL_PATH_SOURCE = "^/(?:login/?|org/[^/]+(?:/(?:home|c/[^/]+|dm/(?:agent|person)/[^/]+))?/?)?$";

const CRITICAL_PATH = new RegExp(CRITICAL_PATH_SOURCE);

/** Whether the first paint of `pathname` needs only the critical stylesheet. */
export function paintsFromCriticalCss(pathname: string): boolean {
  return CRITICAL_PATH.test(pathname);
}
