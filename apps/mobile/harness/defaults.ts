/**
 * The screen harness's empty answers (harness/README.md): every route `@talos/client` calls, read from its own code
 * (packages/client/src/api/http-client.ts), with an answer of the right shape and nothing in it: a list for a list, a
 * zero for a count, an object with its lists empty. The fixtures (`fixtures.ts`) fill the routes the screens being
 * looked at read; everything else draws as an empty workspace would, never as an error.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { emptyValue, fillValue, readShapes } from "./shapes";

export interface DefaultRoute {
  method: string;
  pattern: RegExp;
  /** The client's path template, for the log. */
  template: string;
  /** The answer's type as the client writes it (`{ agents: Agent[] }`). */
  type: string;
  body: unknown;
}

/** A path template (`${org(orgId)}/agents/${enc(id)}`) as a regular expression over the request's path. */
function patternOf(template: string): RegExp {
  let re = "";
  let i = 0;
  while (i < template.length) {
    if (template.startsWith("${", i)) {
      let depth = 0;
      let j = i;
      for (; j < template.length; j++) {
        if (template[j] === "{") depth++;
        if (template[j] === "}") {
          depth--;
          if (depth === 0) break;
        }
      }
      const expr = template.slice(i + 2, j);
      if (expr.startsWith("org(")) re += "/api/app/organizations/[^/]+";
      else if (expr.startsWith("enc(") || /^[a-z]\w*$/i.test(expr)) re += "[^/?]+";
      else re += "[^?]*";
      i = j + 1;
    } else {
      re += template[i]?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") ?? "";
      i++;
    }
  }
  return new RegExp(`^${re}$`);
}

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Scans the client for `request<T>(path, options)` and keeps one empty answer per route. */
/** Every `.ts` file of the client's sources (its types live in several). */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}

export function readDefaults(repoRoot: string): {
  routes: DefaultRoute[];
  fill: (type: string, value: unknown) => unknown;
} {
  const clientSrc = join(repoRoot, "packages/client/src");
  const shapes = readShapes([join(clientSrc, "api/types.ts"), ...sources(clientSrc)]);
  const emptyOf = (type: string) => emptyValue(shapes, type);
  // The client's routes: its main file and each area's own (`dashboards/api.ts`, `kanban/api.ts`, `live/api.ts`).
  const files = [
    join(clientSrc, "api/http-client.ts"),
    ...readdirSync(clientSrc)
      .map((dir) => join(clientSrc, dir, "api.ts"))
      .filter((file) => existsSync(file)),
  ];
  const routes: DefaultRoute[] = [];
  for (const file of files) readRoutes(readFileSync(file, "utf8"), routes, emptyOf);
  return { routes, fill: (t, value) => fillValue(shapes, t, value) };
}

/** The `request<T>(path)` calls of one client file, as routes with an empty answer of their type. */
function readRoutes(src: string, routes: DefaultRoute[], emptyOf: (type: string) => unknown) {
  const re = /request<((?:(?!>\()[\s\S])*?)>\(\s*([`"])([\s\S]*?)\2/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const [, rawType = "", , template = ""] = m;
    // Nested generics: the regexp stops at the first `>(`; good enough for the types this client writes.
    const type = rawType.replace(/\s+/g, " ");
    const after = src.slice(re.lastIndex, re.lastIndex + 240);
    const close = after.indexOf(")),") >= 0 ? after : after;
    const methodMatch = close.match(/^[^)]*?method:\s*"(GET|POST|PUT|PATCH|DELETE)"/);
    const writes = /^\s*,\s*\{[^)]*?\b(json|form|body)\b/.test(close);
    const method = methodMatch?.[1] ?? (writes ? "POST" : "GET");
    const body = emptyOf(type === "void" ? "null" : type);
    // One route read by several methods: the answer with the most in it (a wrapper's lists over a bare `{}`).
    const twin = routes.find((r) => r.method === method && r.template === template);
    if (twin) {
      if (isObject(twin.body) && isObject(body)) twin.body = { ...body, ...twin.body };
      else if (twin.body === null || (isObject(twin.body) && Object.keys(twin.body).length === 0)) twin.body = body;
      continue;
    }
    routes.push({ method, pattern: patternOf(template), template, type, body });
  }
}
