import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { WhatsAppAccount } from "@talos/client";
import { accountsInOrder, onlyAccount, showPhone, whatsappShown } from "@/features/whatsapp/rules";
import { badWorkletCalls, forwardCaptures, resolveImport } from "../worklet-calls";

/**
 * Opening WhatsApp closed the app at once on TestFlight build 58, with nothing animating (ADR 0104's addendum of
 * 2026-11-30). It wasn't the screen's data or a native module: the screen is a `PushedLargeTitle`, whose title fade
 * (`useScrollFade` → `parallax.ts`'s `progress`) is a mapper Reanimated runs on the UI thread as the screen mounts, to
 * give the title its first opacity. `progress` called a plain helper, which throws there, and an exception on the UI
 * thread is an abort. A JavaScript error while rendering is caught by the screen's error boundary instead and shows
 * "Tentar de novo"; only the UI thread kills the app.
 *
 * The suite has no React Native renderer (no native modules, no UI runtime), so the screen can't be mounted here.
 * What a mount runs on the UI thread is held instead: every file the WhatsApp routes reach, through their imports, has
 * its worklets checked (only worklets called, nothing captured before it exists), and the rules the first screen draws
 * from are run over the data it may get.
 */

const mobile = resolve(import.meta.dir, "../..");
const routes = join(mobile, "app/(app)/whatsapp");

/** Every local file a route reaches through its imports (`@/…`, relative, `@talos/*` source). */
function reach(entries: string[]): Set<string> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|import\s+["']([^"']+)["']/g)) {
      const source = match[1] ?? match[2];
      if (!source) continue;
      const target = resolveImport(file, source);
      if (target && !seen.has(target)) queue.push(target);
    }
  }
  return seen;
}

const entries = readdirSync(routes)
  .filter((name) => name.endsWith(".tsx"))
  .map((name) => join(routes, name));
const reached = [...reach(entries)].filter(existsSync);
const withWorklets = reached.filter((file) =>
  /react-native-reanimated|react-native-worklets|["']worklet["']|react-native-gesture-handler/.test(
    readFileSync(file, "utf8"),
  ),
);

describe("opening WhatsApp runs nothing on the UI thread that throws", () => {
  test("the routes reach the screens, their title fade and its math", () => {
    const names = reached.map((file) => file.replace(`${mobile}/`, ""));
    for (const path of [
      "src/features/whatsapp/WhatsAppScreen.tsx",
      "src/features/shared/PushedLargeTitle.tsx",
      "src/ui/cover.tsx",
      "src/lib/parallax.ts",
    ])
      expect(names).toContain(path);
    expect(withWorklets.length).toBeGreaterThan(10);
  });

  test("every worklet those screens reach calls only worklets", () => {
    const bad = withWorklets.flatMap((file) => badWorkletCalls(file)).map((b) => `${b.file} ${b.call} → ${b.why}`);
    expect(bad).toEqual([]);
  }, 120_000);

  test("no worklet those screens reach captures a name before it exists", () => {
    const bad = withWorklets.flatMap((file) => forwardCaptures(file)).map((b) => `${b.file} ${b.why}`);
    expect(bad).toEqual([]);
  }, 120_000);
});

const account = (over: Partial<WhatsAppAccount>): WhatsAppAccount =>
  ({ id: "a", label: "Vendas", mine: false, phone: null, status: "connected", ...over }) as WhatsAppAccount;

describe("the first screen's rules, over the data it may get", () => {
  test("no number, one, a disconnected one, and a very long list", () => {
    expect(onlyAccount([])).toBeNull();
    expect(accountsInOrder([])).toEqual([]);
    expect(onlyAccount([account({ id: "x" })])).toBe("x");
    expect(onlyAccount([account({ status: "disconnected" } as Partial<WhatsAppAccount>)])).toBe("a");
    const many = Array.from({ length: 5000 }, (_, i) =>
      account({ id: String(i), label: `N${i % 97}`, mine: i % 13 === 0 }),
    );
    const ordered = accountsInOrder(many);
    expect(ordered).toHaveLength(5000);
    expect(ordered[0]?.mine).toBe(true);
    expect(onlyAccount(many)).toBeNull();
  });

  test("a number's digits: none, Brazilian, foreign, odd", () => {
    expect(showPhone(null)).toBe("");
    expect(showPhone(undefined)).toBe("");
    expect(showPhone("")).toBe("");
    expect(showPhone("5511999990000")).toBe("+55 11 99999-0000");
    expect(showPhone("14155550100")).toBe("+14155550100");
    expect(showPhone("55")).toBe("+55");
  });

  test("whether WhatsApp shows: gateway off, nothing loaded, nothing to manage", () => {
    expect(whatsappShown(undefined)).toBe(false);
    expect(whatsappShown({ on: false, manage: true, accounts: [] })).toBe(false);
    expect(whatsappShown({ on: true, manage: false, accounts: [] })).toBe(false);
    expect(whatsappShown({ on: true, manage: true, accounts: [] })).toBe(true);
  });
});
