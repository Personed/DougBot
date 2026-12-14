import { isAppLocale, readyLocales } from "@talos/i18n/locale";
import type { MiddlewareHandler } from "hono";
import { setCookie } from "hono/cookie";
import { firstRun, mayHaveSession } from "../auth";
import type { AppDeps } from "../routes/app/context";
import { pageLocale } from "./error-page";
import { createPrecompressedStatic } from "./static-assets";

export function publicLanding(root: string, { db, config }: AppDeps): MiddlewareHandler {
  const pages = new Map(
    readyLocales().map(({ code }) => [code, createPrecompressedStatic({ root, path: `.landing/${code}.html` })]),
  );
  return async (context, next) => {
    const request = context.req;
    const query = new URL(request.url).searchParams;
    context.header("cache-control", "private, no-store");
    context.header("vary", "Cookie, Accept-Language, Authorization", { append: true });
    if (
      mayHaveSession(request.raw.headers) ||
      /Electron\//i.test(request.header("user-agent") ?? "") ||
      ["as", "open", "surface", "confirm", "lista", "delete"].some((key) => query.has(key)) ||
      (request.path === "/" && (await firstRun(db, config)))
    ) {
      return next();
    }
    const choice = query.get("lang");
    if (isAppLocale(choice)) {
      setCookie(context, "agentes_locale", choice, {
        path: "/",
        sameSite: "Lax",
        secure: config.PUBLIC_URL.startsWith("https:"),
        maxAge: 31536000,
      });
    }
    const page = pages.get(isAppLocale(choice) ? choice : pageLocale(context));
    return page ? page(context, next) : next();
  };
}
