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

function codeSplittingGroups(web = resolved): CodeSplittingGroup[] {
  const rolldown = (web.build as { rolldownOptions?: unknown } | undefined)?.rolldownOptions as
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

test("Vertra groups screen helpers, sign-in, workspace and public pages without splitting the guards", () => {
  const web = (config as unknown as (env: { command: "build"; mode: string }) => WebConfig)({
    command: "build",
    mode: "vertra",
  });
  const groups = codeSplittingGroups(web);
  const views = groups.filter((g) => g.name.endsWith("-views")).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const match = (path: string) => views.find((g) => g.test(path))?.name;
  expect(codeSplittingGroups().some((g) => g.name.endsWith("-views"))).toBe(false);
  expect(match("/src/routes/org.$orgId.team.tsx")).toBeUndefined();
  expect(match("/src/routes/login.tsx?tsr-split=component")).toBe("entry-views");
  expect(match("/src/app/post-boot.ts")).toBe("entry-views");
  expect(match("C:\\src\\routes\\invite.$token.tsx?tsr-split=component")).toBe("entry-views");
  expect(match("/src/routes/org.$orgId.team.tsx?tsr-split=component")).toBe("workspace-views");
  expect(match("/src/routes/docs.index.tsx?tsr-split=component")).toBe("public-views");
  const shared = groups.find((g) => g.name === "screen-shared");
  expect(shared?.test("\0vite/preload-helper.js")).toBe(true);
  expect(shared?.test("\0vite/modulepreload-polyfill.js")).toBe(true);
});
