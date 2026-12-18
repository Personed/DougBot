import { expect, test } from "bun:test";
import config from "../vite.config";

type CodeSplittingGroup = {
  name: string;
  tags?: string[];
  includeDependenciesRecursively?: boolean;
  priority?: number;
  test: (id: string) => boolean;
};

type WebConfig = { build?: unknown; plugins?: unknown[] };
const resolved = (config as unknown as (env: { command: "build"; mode: string }) => WebConfig)({
  command: "build",
  mode: "production",
});

function codeSplittingGroups(): CodeSplittingGroup[] {
  const rolldown = (resolved.build as { rolldownOptions?: unknown } | undefined)?.rolldownOptions as
    | { output?: { codeSplitting?: { groups?: CodeSplittingGroup[] } } }
    | undefined;
  return rolldown?.output?.codeSplitting?.groups ?? [];
}

function group(name: string): CodeSplittingGroup {
  const found = codeSplittingGroups().find((g) => g.name === name);
  if (!found) throw new Error(`Missing codeSplitting group "${name}" in apps/web/vite.config.ts`);
  return found;
}

test("/screen.html entry, shared helpers, and virtual helpers stay out of app-initial (ADR 0098)", () => {
  const appInitial = group("app-initial");
  expect(appInitial.includeDependenciesRecursively).toBe(false);

  const screenSideIds = [
    "/repo/apps/web/screen.html",
    "/repo/apps/web/src/screen/main.ts",
    "/repo/apps/web/src/screen/session.ts",
    "/repo/apps/web/src/lib/canvas.ts",
    "/repo/apps/web/src/components/desktop/link.ts",
    "/repo/apps/web/src/components/desktop/paste.ts",
    "/repo/packages/client/src/desktop/protocol.ts",
    "/repo/packages/client/src/realtime/socket-url.ts",
    "/repo/packages/client/src/lib/seat.ts",
    "\0vite/preload-helper.js",
  ];
  for (const id of screenSideIds) {
    expect(appInitial.test(id)).toBe(false);
  }

  // The app's other initial modules, their stylesheets included, are collapsed into `app-initial`.
  expect(appInitial.test("/repo/apps/web/src/app/providers.tsx")).toBe(true);
  expect(appInitial.test("/repo/apps/web/src/styles.css")).toBe(true);
  expect(appInitial.test("/repo/apps/web/src/boot-styles.ts")).toBe(true);
});

test("the pages and main.tsx stay in their entry chunks, out of app-initial", () => {
  // With `index.html` and `main.tsx` in `app-initial`, the entry chunk kept only the stylesheets: Vite deleted it as
  // pure CSS and index.html shipped with no module script and no stylesheet (the app never left the boot skeleton).
  const appInitial = group("app-initial");
  for (const id of [
    "/repo/apps/web/index.html",
    "/repo/apps/web/screen.html",
    "/repo/apps/web/src/main.tsx",
    "C:\\repo\\apps\\web\\index.html",
    "C:\\repo\\apps\\web\\src\\main.tsx",
  ]) {
    expect(appInitial.test(id)).toBe(false);
  }
});

test("the shell can load the drawer and resizer without importing the workspace route at login", () => {
  const shell = group("org-shell");
  for (const name of [
    "components/NavDrawer.tsx",
    "components/SidebarResizer.tsx",
    "lib/navigation-side.ts",
    "lib/sidebar-width.ts",
  ]) {
    expect(shell.test(`/repo/apps/web/src/${name}`)).toBe(true);
  }
  expect(shell.test("/repo/apps/web/src/routes/org.$orgId.tsx")).toBe(false);
});

test("the build checks its pages last, after the stylesheet split", () => {
  const names = (resolved.plugins ?? [])
    .flat(Number.POSITIVE_INFINITY)
    .map((p) => (p && typeof p === "object" && "name" in p ? (p as { name: string }).name : null));
  const integrity = names.indexOf("doug:html-integrity");
  expect(integrity).toBe(names.length - 1);
  expect(integrity).toBeGreaterThan(names.indexOf("talos:split-css"));
});

test("screen-shared captures pure helpers shared with /screen.html ahead of app-initial and org-shell", () => {
  const screenShared = group("screen-shared");
  const appInitial = group("app-initial");
  const orgShell = group("org-shell");

  expect(screenShared.includeDependenciesRecursively).toBe(false);
  expect(screenShared.priority ?? 0).toBeGreaterThan(appInitial.priority ?? 0);
  expect(screenShared.priority ?? 0).toBeGreaterThan(orgShell.priority ?? 0);

  const sharedLeaves = [
    "/repo/apps/web/src/lib/canvas.ts",
    "/repo/apps/web/src/components/desktop/link.ts",
    "/repo/apps/web/src/components/desktop/paste.ts",
    "/repo/packages/client/src/desktop/protocol.ts",
    "/repo/packages/client/src/realtime/socket-url.ts",
    "/repo/packages/client/src/lib/seat.ts",
  ];
  for (const id of sharedLeaves) {
    expect(screenShared.test(id)).toBe(true);
    expect(orgShell.test(id)).toBe(false);
  }

  // `seat-context.ts` stays in `org-shell`, separate from pure `seat.ts`.
  expect(screenShared.test("/repo/packages/client/src/lib/seat-context.ts")).toBe(false);
  expect(orgShell.test("/repo/packages/client/src/lib/seat-context.ts")).toBe(true);
});
