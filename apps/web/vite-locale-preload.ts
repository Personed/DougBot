import type { Plugin } from "vite";

/** Where index.html's inline script takes each language's file: empty in development, where it preloads nothing. */
export const LOCALE_FILES = "/* LOCALE_FILES */ {}";

/** The language a bundled module is the file of: `packages/i18n/src/en.ts`, `pt-BR.ts` or `locales/<code>.json`. */
export function localeOfModule(id: string): string | null {
  const m = /\/packages\/i18n\/src\/(?:locales\/([\w-]+)\.json|(en|pt-BR)\.ts)$/.exec(id.replaceAll("\\", "/"));
  return m ? (m[1] ?? m[2] ?? null) : null;
}

/** Boot-subset chunk of a split language (`packages/i18n/src/en-boot.ts` or `pt-BR-boot.ts`). */
export function bootLocaleOfModule(id: string): string | null {
  const m = /\/packages\/i18n\/src\/(en|pt-BR)-boot\.ts$/.exec(id.replaceAll("\\", "/"));
  return m ? (m[1] ?? null) : null;
}

/**
 * The person's language file loads with the app instead of after it: the built index.html gets each language's file,
 * and its inline script preloads the one it picks, as `savedLocale()` does (src/i18n/index.ts).
 */
export function preloadLocale(): Plugin {
  let base = "/";
  return {
    name: "agentes:preload-locale",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const files: Record<string, string | string[]> = {};
        for (const out of Object.values(ctx.bundle ?? {})) {
          const code = out.type === "chunk" && out.facadeModuleId ? localeOfModule(out.facadeModuleId) : null;
          if (code) files[code] = base + out.fileName;
        }
        for (const out of Object.values(ctx.bundle ?? {})) {
          if (out.type !== "chunk" || !out.facadeModuleId) continue;
          const code = bootLocaleOfModule(out.facadeModuleId);
          if (!code) continue;
          const payload =
            typeof out.code === "string" && out.code.length < 250
              ? out.imports.find((imp: string) => /(?:en|pt-BR)-boot/i.test(imp))
              : undefined;
          files[code] = payload ? [base + out.fileName, base + payload] : base + out.fileName;
        }
        return html.replace(LOCALE_FILES, JSON.stringify(files));
      },
    },
  };
}
