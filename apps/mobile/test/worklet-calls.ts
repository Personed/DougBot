import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";

/**
 * What every worklet in the phone app calls, read from what Reanimated's plugin makes of the file (ADR 0104's addendum
 * of 2026-11-30). On the UI thread a worklet may call only another worklet, a global the UI runtime has, or a method
 * of a value that lives there (a shared value, Skia's host objects). Anything else the plugin captured is a plain
 * JavaScript function, and calling it there throws `Tried to synchronously call a non-worklet function` — inside a
 * scroll event or a frame, which no one catches: the app aborts (TestFlight build 58, both crashes).
 *
 * The check runs the real transform (the app's Babel preset, iOS release, imports kept as ESM), finds each worklet's
 * factory call (`fooFactory([init, a, b])`, the values the worklet is handed), reads which of those names its
 * UI-thread code calls, and follows each to where it is declared: a worklet (another factory), an import (its file
 * read the same way, or a library's name known to be a worklet), a prop or a hook's result (never a worklet).
 */

const mobile = resolve(import.meta.dir, "..");
const repo = resolve(mobile, "../..");
const fromApp = createRequire(join(mobile, "package.json"));
const expoPreset = fromApp.resolve("babel-preset-expo");
// biome-ignore lint/suspicious/noExplicitAny: Babel's own types aren't a dependency of the app.
type Any = any;
const babel = createRequire(expoPreset)("@babel/core") as Any;

/** Library functions that are worklets themselves (Reanimated and worklets mark them so): safe to call there. */
const LIBRARY_WORKLETS: Record<string, ReadonlySet<string>> = {
  "react-native-reanimated": new Set([
    "interpolate",
    "interpolateColor",
    "clamp",
    "withTiming",
    "withSpring",
    "withDecay",
    "withRepeat",
    "withSequence",
    "withDelay",
    "withClamp",
    "cancelAnimation",
    "scrollTo",
    "measure",
    "dispatchCommand",
    "setNativeProps",
    "getRelativeCoords",
    "runOnJS",
    "runOnUI",
    "makeMutable",
    "isSharedValue",
    "defineAnimation",
    "ReduceMotion",
    "Easing",
    "Extrapolation",
    "convertToRGBA",
    "processColor",
  ]),
  "react-native-worklets": new Set(["scheduleOnRN", "scheduleOnUI", "runOnJS", "runOnUI", "isWorkletFunction"]),
  // Its methods are worklets ('worklet' in `src/v3/gestureStateManager.ts`), made to be called from a gesture's callback.
  "react-native-gesture-handler": new Set(["GestureStateManager"]),
  // Skia's API is JSI host objects, callable from any runtime.
  "@shopify/react-native-skia": new Set(["Skia", "vec", "rect", "rrect", "point", "interpolatePaths", "mix", "fitbox"]),
};

/**
 * Calls read by hand, each with why it is a worklet where the check can't follow it (a value handed through a React
 * context). Keep this short: a new entry is a function someone checked, in the file named.
 */
const REVIEWED = new Set([
  // `useEngine()`'s `startDrag`, `followDrag` and `endDrag` are `useCallback`s of worklets in the same file.
  "apps/mobile/src/features/portal/BoardDrag.tsx#startDrag",
  "apps/mobile/src/features/portal/BoardDrag.tsx#followDrag",
  "apps/mobile/src/features/portal/BoardDrag.tsx#endDrag",
]);

/** Globals the UI runtime has (the plugin captures none of these, but a destructured copy may still be read). */
const UI_GLOBALS = new Set([
  "Math",
  "Number",
  "String",
  "Boolean",
  "Object",
  "Array",
  "JSON",
  "Date",
  "Symbol",
  "Map",
  "Set",
  "Error",
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
  "console",
  "performance",
  "requestAnimationFrame",
  "globalThis",
  "global",
]);

/** The hooks whose result is a value on the UI thread: calling its methods (`get`, `set`, `modify`) is fine there. */
const UI_VALUE_HOOKS = new Set([
  "useSharedValue",
  "useDerivedValue",
  "makeMutable",
  "useAnimatedRef",
  "useScrollViewOffset",
  "useScrollOffset",
  "useAnimatedKeyboard",
  "useAnimatedSensor",
  "useFrameCallback",
]);

const TRANSFORM_CALLER = { name: "metro", bundler: "metro", platform: "ios", isDev: false };

const parsedCache = new Map<string, Any>();
function transformed(file: string): Any {
  const known = parsedCache.get(file);
  if (known) return known;
  const { code } = babel.transformSync(readFileSync(file, "utf8"), {
    filename: file,
    babelrc: false,
    configFile: false,
    presets: [[expoPreset, { disableImportExportTransform: true }]],
    caller: TRANSFORM_CALLER,
  });
  const ast = babel.parseSync(code, {
    filename: `${file}.out.js`,
    babelrc: false,
    configFile: false,
    sourceType: "module",
  });
  const entry = { code, ast };
  parsedCache.set(file, entry);
  return entry;
}

/** `@/x` and relative imports to a file; `@talos/<pkg>/…` to the package's source. */
export function resolveImport(from: string, source: string): string | undefined {
  let base: string | undefined;
  if (source.startsWith(".")) base = resolve(dirname(from), source);
  else if (source.startsWith("@/")) base = join(mobile, "src", source.slice(2));
  else if (source.startsWith("@talos/")) {
    const [, pkg, ...rest] = source.split("/");
    const root = join(repo, "packages", pkg ?? "");
    if (!existsSync(root)) return undefined;
    base = rest.length ? join(root, "src", ...rest) : join(root, "src", "index");
    if (!rest.length) {
      try {
        const main = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
        const entry =
          typeof main.exports === "string"
            ? main.exports
            : (main.exports?.["."]?.default ?? main.exports?.["."] ?? main.main);
        if (typeof entry === "string") base = resolve(root, entry).replace(/\.(t|j)sx?$/, "");
      } catch {}
    }
  } else return undefined;
  for (const ext of [
    "",
    ".ts",
    ".tsx",
    ".native.ts",
    ".native.tsx",
    ".ios.ts",
    ".ios.tsx",
    ".js",
    "/index.ts",
    "/index.tsx",
  ]) {
    const path = base + ext;
    if (existsSync(path) && statSync(path).isFile()) return path;
  }
  return undefined;
}

/** True when `init` is a worklet the plugin made: `fooFactory(...)` (a function expression named `…Factory`, called). */
function isFactoryCall(node: Any): boolean {
  return (
    node?.type === "CallExpression" &&
    node.callee?.type === "FunctionExpression" &&
    typeof node.callee.id?.name === "string" &&
    node.callee.id.name.endsWith("Factory")
  );
}

type Verdict = { ok: true } | { ok: false; why: string };

const exportCache = new Map<string, Verdict>();
/** Whether `name`, exported by `file`, is a worklet. */
function exportIsWorklet(file: string, name: string, depth = 0): Verdict {
  const key = `${file}#${name}`;
  const known = exportCache.get(key);
  if (known) return known;
  if (depth > 8) return { ok: false, why: `re-export chain too deep at ${short(file)}` };
  const { ast } = transformed(file);
  let verdict: Verdict = { ok: false, why: `${name} is not exported by ${short(file)}` };
  babel.traverse(ast, {
    Program(path: Any) {
      for (const stmt of path.node.body) {
        if (stmt.type === "ExportNamedDeclaration") {
          if (stmt.declaration?.type === "FunctionDeclaration" && stmt.declaration.id?.name === name) {
            verdict = { ok: false, why: `${short(file)}: ${name} is a plain function (no "worklet")` };
          } else if (stmt.declaration?.type === "VariableDeclaration") {
            for (const d of stmt.declaration.declarations)
              if (d.id?.type === "Identifier" && d.id.name === name)
                verdict = classifyInit(path.scope, d.init, file, name, depth);
          }
          for (const spec of stmt.specifiers ?? []) {
            const exported = spec.exported?.name ?? spec.exported?.value;
            if (exported !== name) continue;
            const local = spec.local?.name ?? name;
            if (stmt.source) {
              const target = resolveImport(file, stmt.source.value);
              verdict = target ? exportIsWorklet(target, local, depth + 1) : { ok: false, why: `${stmt.source.value}` };
            } else verdict = classifyBinding(path.scope.getBinding(local), file, local, depth);
          }
        } else if (stmt.type === "ExportAllDeclaration" && verdict.ok === false && /not exported/.test(verdict.why)) {
          const target = resolveImport(file, stmt.source.value);
          if (target) {
            const inner = exportIsWorklet(target, name, depth + 1);
            if (inner.ok || !/not exported/.test(inner.why)) verdict = inner;
          }
        }
      }
      path.stop();
    },
  });
  exportCache.set(key, verdict);
  return verdict;
}

function classifyInit(scope: Any, init: Any, file: string, name: string, depth: number): Verdict {
  if (!init) return { ok: false, why: `${short(file)}: ${name} has no value` };
  if (isFactoryCall(init)) return { ok: true };
  if (init.type === "Identifier") return classifyBinding(scope.getBinding(init.name), file, init.name, depth);
  // A memoized worklet: `useCallback(<worklet>, deps)` hands back the worklet itself.
  if (init.type === "CallExpression" && init.callee.type === "Identifier" && init.callee.name === "useCallback")
    return isFactoryCall(init.arguments[0])
      ? { ok: true }
      : { ok: false, why: `${short(file)}: ${name} is a useCallback of a plain function` };
  return { ok: false, why: `${short(file)}: ${name} is not a worklet (${init.type})` };
}

function classifyBinding(binding: Any, file: string, name: string, depth: number): Verdict {
  if (!binding)
    return UI_GLOBALS.has(name) ? { ok: true } : { ok: false, why: `${name} is a global the UI runtime lacks` };
  const node = binding.path.node;
  if (binding.kind === "module") {
    const decl = binding.path.parent;
    const source: string = decl.source.value;
    const imported =
      node.type === "ImportSpecifier"
        ? (node.imported.name ?? node.imported.value)
        : node.type === "ImportDefaultSpecifier"
          ? "default"
          : "*";
    const library = LIBRARY_WORKLETS[source];
    if (library)
      return library.has(imported) ? { ok: true } : { ok: false, why: `${source}'s ${imported} is not a worklet` };
    const target = resolveImport(file, source);
    if (!target) return { ok: false, why: `${name} comes from ${source}, which has no worklets` };
    if (imported === "*" || imported === "default") return { ok: false, why: `${name} is a whole module (${source})` };
    return exportIsWorklet(target, imported, depth + 1);
  }
  if (binding.kind === "param")
    return { ok: false, why: `${short(file)}: ${name} is a parameter (a prop or an argument), not a worklet` };
  if (node.type === "FunctionDeclaration")
    return { ok: false, why: `${short(file)}: ${name} is a plain function (no "worklet")` };
  if (node.type === "VariableDeclarator") {
    if (node.id.type !== "Identifier")
      return { ok: false, why: `${short(file)}: ${name} is destructured from ${describe(node.init)}` };
    return classifyInit(binding.scope, node.init, file, name, depth);
  }
  return { ok: false, why: `${short(file)}: ${name} is a ${node.type}` };
}

/** For a member call `a.b()`: whether `a` is a value that lives on the UI thread (a shared value) or a library's. */
function receiverIsUiValue(binding: Any, file: string, name: string): Verdict {
  if (!binding)
    return UI_GLOBALS.has(name) ? { ok: true } : { ok: false, why: `${name} is a global the UI runtime lacks` };
  const node = binding.path.node;
  if (binding.kind === "module") {
    const source: string = binding.path.parent.source.value;
    const imported = node.type === "ImportSpecifier" ? (node.imported.name ?? node.imported.value) : "default";
    if (LIBRARY_WORKLETS[source]?.has(imported)) return { ok: true };
    return { ok: false, why: `${name}.…() — ${name} is imported from ${source}` };
  }
  if (node.type === "VariableDeclarator" && node.init?.type === "CallExpression") {
    const callee = node.init.callee;
    const hook =
      callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" ? callee.property?.name : "";
    if (UI_VALUE_HOOKS.has(hook)) return { ok: true };
  }
  return { ok: false, why: `${short(file)}: ${name}.…() — ${name} is not a value of the UI thread` };
}

function describe(node: Any): string {
  if (!node) return "nothing";
  if (node.type === "CallExpression") return `${node.callee.name ?? node.callee.property?.name ?? "a call"}()`;
  return node.type;
}

const short = (file: string) => file.replace(`${repo}/`, "");

export interface WorkletCall {
  file: string;
  worklet: string;
  call: string;
  why: string;
}

/** Every call a worklet in `file` makes to something that isn't one, as `{ worklet, call, why }`. */
export function badWorkletCalls(file: string): WorkletCall[] {
  const { ast } = transformed(file);
  const bad: WorkletCall[] = [];
  babel.traverse(ast, {
    CallExpression(path: Any) {
      if (!isFactoryCall(path.node)) return;
      const factory = path.node.callee;
      // The worklet's UI-thread code: the `init_data` named by the factory's first parameter.
      const arg = path.node.arguments[0];
      const handed: string[] = (
        arg?.type === "ArrayExpression"
          ? arg.elements
          : arg?.type === "ObjectExpression"
            ? arg.properties.map((p: Any) => p.value)
            : []
      )
        .map((e: Any) => (e?.type === "Identifier" ? e.name : null))
        .filter(Boolean);
      const initName = handed.find((n) => /^_worklet_\d+_init_data$/.test(n));
      if (!initName) return;
      const literal = initDataCode(path.scope, initName);
      if (!literal) return;
      const worklet = factory.id.name.replace(/Factory$/, "");
      const inner = babel.parseSync(`(${literal})`, { babelrc: false, configFile: false, sourceType: "script" });
      const captured = new Set(handed.filter((n) => n !== initName));
      babel.traverse(inner, {
        CallExpression(callPath: Any) {
          const callee = callPath.node.callee;
          let root: string | undefined;
          let member = false;
          if (callee.type === "Identifier") root = callee.name;
          else if (callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression") {
            let object = callee.object;
            while (object.type === "MemberExpression" || object.type === "OptionalMemberExpression")
              object = object.object;
            if (object.type === "Identifier") root = object.name;
            member = true;
          }
          if (!root || !captured.has(root)) return;
          // A method of a shared value (`sv.get()`, `sv.set()`, `sv.modify()`) or of what it holds (`sv.value.indexOf()`,
          // a copy made for the UI thread): both live there.
          if (
            member &&
            /\.(value|get\(\))\b/.test(
              callPath
                .get("callee")
                .toString()
                .replace(/\.[\w$]+$/, ""),
            )
          )
            return;
          if (member && ["get", "set", "modify"].includes(callee.property?.name)) return;
          if (REVIEWED.has(`${short(file)}#${root}`)) return;
          // Shadowed inside the worklet (its own `const`/parameter): not the captured value.
          const own = callPath.scope.getBinding(root);
          if (own && own.kind !== "module" && !isClosureUnpack(own)) return;
          const binding = path.scope.getBinding(root);
          const verdict = member
            ? callee.object.type === "Identifier"
              ? receiverIsUiValue(binding, file, root)
              : receiverIsUiValue(binding, file, root)
            : classifyBinding(binding, file, root, 0);
          if (!verdict.ok)
            bad.push({ file: short(file), worklet, call: callPath.toString().slice(0, 80), why: verdict.why });
        },
      });
      void factory;
    },
  });
  return bad;
}

/**
 * Worklets made at a module's top level (the plugin runs their factory where they stand, as the module loads) that
 * capture a module name declared further down: the factory hands the worklet `undefined` for it, and the UI thread
 * then reads `undefined.value` or calls `undefined(…)`. Off the UI thread nothing shows: the module's own function
 * reads the name later, once it exists.
 */
export function forwardCaptures(file: string): WorkletCall[] {
  const { ast } = transformed(file);
  const bad: WorkletCall[] = [];
  babel.traverse(ast, {
    CallExpression(path: Any) {
      if (!isFactoryCall(path.node)) return;
      if (path.getFunctionParent()) return; // made while rendering or calling: every module name exists by then
      const arg = path.node.arguments[0];
      const handed: string[] = (arg?.type === "ArrayExpression" ? arg.elements : [])
        .map((e: Any) => (e?.type === "Identifier" ? e.name : null))
        .filter((n: string | null): n is string => Boolean(n) && !/^_worklet_\d+_init_data$/.test(n as string));
      for (const name of handed) {
        const binding = path.scope.getBinding(name);
        if (!binding || binding.kind === "module" || binding.kind === "hoisted") continue;
        if (binding.scope.block.type !== "Program") continue;
        const declaredAt = binding.path.node.start ?? 0;
        if (declaredAt > (path.node.start ?? 0))
          bad.push({
            file: short(file),
            worklet: path.node.callee.id.name.replace(/Factory$/, ""),
            call: name,
            why: `${name} is declared below the worklet that captures it: the UI thread gets undefined`,
          });
      }
    },
  });
  return bad;
}

/** A name the worklet unpacks from `this.__closure` (`const [a, b] = this.__closure` / `const { a } = …`). */
function isClosureUnpack(binding: Any): boolean {
  const decl = binding.path.node;
  return (
    decl.type === "VariableDeclarator" &&
    decl.init?.type === "MemberExpression" &&
    decl.init.object?.type === "ThisExpression" &&
    decl.init.property?.name === "__closure"
  );
}

function initDataCode(scope: Any, name: string): string | undefined {
  const binding = scope.getBinding(name);
  const init = binding?.path.node.init;
  if (init?.type !== "ObjectExpression") return undefined;
  const code = init.properties.find((p: Any) => p.key?.name === "code");
  return code?.value?.type === "StringLiteral" ? code.value.value : undefined;
}

/** The trees a worklet may live in: the app's code and routes, and the shared packages they import. */
export const WORKLET_ROOTS = [
  join(mobile, "src"),
  join(mobile, "app"),
  join(repo, "packages/ui/src"),
  join(repo, "packages/client/src"),
];

export function filesWithWorklets(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name.startsWith(".") || name === "test" || name === "__tests__") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if ([".ts", ".tsx"].includes(extname(path)) && !path.endsWith(".d.ts") && !/\.test\.tsx?$/.test(path))
        out.push(path);
    }
  };
  for (const root of WORKLET_ROOTS.filter(existsSync)) walk(root);
  return out.filter((file) => {
    const text = readFileSync(file, "utf8");
    return /react-native-reanimated|react-native-worklets|["']worklet["']|react-native-gesture-handler/.test(text);
  });
}

export interface ScrollHandler {
  file: string;
  /** The hook that registers it with the scroll view's native events. */
  hook: string;
  /** Its UI-thread code: `(function name(e){const[a,b]=this.__closure;…})`. */
  code: string;
  /** The names its closure holds, in order. */
  closure: string[];
}

/** The hooks whose worklet a scroll view's native events call directly (nothing above them catches). */
export const SCROLL_HOOKS = new Set(["useAnimatedScrollHandler", "useScrollViewOffset", "useScrollOffset", "useEvent"]);

/** Every worklet `file` hands a scroll hook (`useAnimatedScrollHandler(fn)` or its `{ onScroll: fn, … }`). */
export function scrollHandlers(file: string): ScrollHandler[] {
  const { ast } = transformed(file);
  const found: ScrollHandler[] = [];
  babel.traverse(ast, {
    CallExpression(path: Any) {
      if (!isFactoryCall(path.node)) return;
      let call = path.parentPath;
      if (call.node.type === "ObjectProperty") call = call.parentPath.parentPath;
      if (call.node.type !== "CallExpression" || call.node.callee.type !== "Identifier") return;
      const hook = call.node.callee.name;
      if (!SCROLL_HOOKS.has(hook)) return;
      const arg = path.node.arguments[0];
      const handed: string[] = (arg?.type === "ArrayExpression" ? arg.elements : [])
        .map((e: Any) => (e?.type === "Identifier" ? e.name : ""))
        .filter(Boolean);
      const initName = handed.find((n) => /^_worklet_\d+_init_data$/.test(n));
      const code = initName ? initDataCode(path.scope, initName) : undefined;
      if (code) found.push({ file: short(file), hook, code, closure: handed.filter((n) => n !== initName) });
    },
  });
  return found;
}
