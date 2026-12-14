/**
 * Metro for a Bun workspace (apps/*, packages/*).
 *
 * - Watches the repo root so the workspace packages (`@talos/client`, `i18n`, `tokens`, `ui`) are
 *   bundled from their TypeScript sources (Bun links them into node_modules; Metro follows the links).
 * - Looks for modules in this app's node_modules first, then the root's.
 * - Hierarchical lookup stays ON: Bun's hoisted layout nests conflicting versions under the package that
 *   needs them (`node_modules/a/node_modules/b`), and turning it off would hand those packages the wrong
 *   version. Expo's monorepo guide no longer asks for `disableHierarchicalLookup` since SDK 52.
 * - React, React Native, React Query and i18next are singletons: the web app may resolve a newer React at the root, while
 *   React Native's renderer needs the exact React this app pins. Every import of them, from any package,
 *   resolves from this app's folder, so the bundle never carries two Reacts.
 */
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);

// A module runs when it is first used, not when the app opens (`inlineRequires`): without it the launch ran almost
// every module of the app (3,847 of 3,901 on the harness before the home showed), every screen's included. Imports
// for their side effects alone (`import "./x"`) still run in order at the top.
const baseTransformOptions = config.transformer.getTransformOptions;
config.transformer.getTransformOptions = async (...args) => {
  const base = await baseTransformOptions(...args);
  return { ...base, transform: { ...base.transform, inlineRequires: true } };
};

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];
config.resolver.disableHierarchicalLookup = false;
config.resolver.unstable_enablePackageExports = true;

// Libraries with module-level state (contexts, instances): one copy for the app and the shared packages,
// or a hook from one copy can't see the provider of the other ("No QueryClient set").
// Yjs checks its own types with instanceof, so live files (ADR 0196) need one copy of it and of lib0 and y-protocols.
const SINGLETONS = [
  "react",
  "react-native",
  "@tanstack/react-query",
  "react-i18next",
  "i18next",
  "yjs",
  "lib0",
  "y-protocols",
];
const fromApp = path.join(projectRoot, "package.json");

/**
 * The screen harness (`bun run mobile:harness`, harness/README.md): the real app on the web against a fixture server,
 * for looking at the screens without a phone. Only with `TALOS_HARNESS=1` and only on the web; a build never sets
 * it, so nothing under harness/ reaches the app.
 */
const harness = process.env.TALOS_HARNESS === "1";
const HARNESS_WEB = {
  // expo-router's entry calls this to mount the app: the harness loads Skia's CanvasKit first.
  "expo-router/build/renderRootComponent": "harness/entry.tsx",
  // Native-only modules, as plain web stand-ins.
  "expo-secure-store": "harness/web/secure-store.ts",
  "react-native-webrtc": "harness/web/webrtc.ts",
  "react-native-incall-manager": "harness/web/incall-manager.ts",
  "react-native-safe-area-context": "harness/web/safe-area.tsx",
};

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (harness && platform === "web" && HARNESS_WEB[moduleName] && !context.originModulePath.includes("/harness/")) {
    return { type: "sourceFile", filePath: path.join(projectRoot, HARNESS_WEB[moduleName]) };
  }
  // The harness's call with an agent: live already, as the mockups' `voz` draws it (no microphone on the web).
  if (
    harness &&
    platform === "web" &&
    moduleName === "./phone-agent-call" &&
    context.originModulePath.includes("/features/call/")
  ) {
    return { type: "sourceFile", filePath: path.join(projectRoot, "harness/web/phone-agent-call.ts") };
  }
  // lib0's react-native build of its randomness imports a package it doesn't depend on, and the phone has no
  // global `crypto`: Yjs gets `getRandomValues` from expo-crypto instead (ADR 0196 §2).
  if (moduleName === "lib0/webcrypto") {
    return { type: "sourceFile", filePath: path.join(projectRoot, "src/lib/webcrypto.ts") };
  }
  const singleton = SINGLETONS.some((name) => moduleName === name || moduleName.startsWith(`${name}/`));
  if (singleton && context.originModulePath !== fromApp) {
    return context.resolveRequest({ ...context, originModulePath: fromApp }, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
