import type { Plugin } from "vite";

/** What `/screen.html` may never load: the web app's entry, which throws without `#root` (ADR 0098). */
const APP_ENTRY = /apps[\\/]web[\\/]src[\\/]main\.tsx$/;

type BuiltChunk = {
  type: "chunk";
  fileName: string;
  isEntry: boolean;
  facadeModuleId: string | null;
  imports: string[];
  moduleIds: string[];
};
type BuiltBundle = Record<string, BuiltChunk | { type: "asset"; fileName: string }>;

/**
 * Every module `/screen.html` runs at load, through the static imports of its entry chunk, and the chunk each came in.
 * Null when the bundle has no screen entry (a build of another page).
 */
export function screenModules(bundle: BuiltBundle): { fileName: string; moduleId: string }[] | null {
  const chunks = Object.values(bundle).filter((c): c is BuiltChunk => c.type === "chunk");
  const entry = chunks.find((c) => c.isEntry && /[\\/]screen\.html$/.test(c.facadeModuleId ?? ""));
  if (!entry) return null;
  const byName = new Map(chunks.map((c) => [c.fileName, c]));
  const seen = new Set<string>();
  const found: { fileName: string; moduleId: string }[] = [];
  const walk = (chunk: BuiltChunk) => {
    if (seen.has(chunk.fileName)) return;
    seen.add(chunk.fileName);
    for (const moduleId of chunk.moduleIds) found.push({ fileName: chunk.fileName, moduleId });
    for (const name of chunk.imports) {
      const next = byName.get(name);
      if (next) walk(next);
    }
  };
  walk(entry);
  return found;
}

/** The modules of the web app's entry that `/screen.html` would run, as "chunk: module" lines; empty when none. */
export function screenPullsApp(bundle: BuiltBundle): string[] {
  return (screenModules(bundle) ?? [])
    .filter((m) => APP_ENTRY.test(m.moduleId))
    .map((m) => `${m.fileName}: ${m.moduleId}`);
}

/**
 * Fails the build when `/screen.html` (the agent's screen in the phone app's WebView, ADR 0098) would load the web
 * app's entry. A chunk group that pulled it into the app's shared chunk once shipped a page that threw before it
 * defined `window.agentScreen`: the phone never opened the screen and said it couldn't be shown, every time.
 */
export function screenAlone(): Plugin {
  return {
    name: "doug:screen-alone",
    apply: "build",
    generateBundle(_options, bundle) {
      const pulled = screenPullsApp(bundle as unknown as BuiltBundle);
      if (pulled.length > 0) {
        this.error(
          `/screen.html loads the web app's entry, which throws there (ADR 0098). Keep it out of the chunk groups in vite.config.ts:\n${pulled.join("\n")}`,
        );
      }
    },
  };
}
