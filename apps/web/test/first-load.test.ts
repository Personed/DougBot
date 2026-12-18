import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dir, "../src");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
const SOURCES = files(SRC).map((f) => ({
  path: relative(SRC, f).replaceAll("\\", "/"),
  code: readFileSync(f, "utf8"),
}));
const UI_INDEX = readFileSync(join(import.meta.dir, "../../../packages/ui/src/index.ts"), "utf8");
/** The source files that import `name` (a module's file name, by its alias or a relative path). */
const importers = (name: string) =>
  SOURCES.filter((s) => new RegExp(`from "(?:@/[\\w/-]+|\\.{1,2}(?:/[\\w-]+)*)/${name}"`).test(s.code))
    .map((s) => s.path)
    .sort();

test("the computers' screens and the import load with their own pages, never with the app (#1)", () => {
  expect(importers("Machines")).toEqual(["components/devices/DevicePage.tsx", "components/devices/DevicesSection.tsx"]);
  expect(importers("DevicePage")).toEqual(["pages/SettingsPage.tsx"]);
  expect(importers("DevicesSection")).toEqual(["components/devices/DevicePage.tsx", "pages/SettingsPage.tsx"]);
  expect(importers("ImportFlow")).toEqual([
    "components/new-agent/ImportAgentsDialog.tsx",
    "pages/NewAgentPage.tsx",
    "pages/SettingsPage.tsx",
  ]);
  // Over the new agent's dialog, which the app's shell holds: only its `lazy(() => import(…))` reaches the import.
  expect(importers("ImportAgentsDialog")).toEqual([]);
  expect(SOURCES.find((s) => s.path === "components/new-agent/NewAgentDialog.tsx")?.code).toContain(
    'import("./ImportAgentsDialog")',
  );
  // Pages only routes import, which the router splits out of the first load.
  for (const page of ["SettingsPage", "NewAgentPage", "OnboardingPage"])
    for (const by of importers(page)) expect({ page, by }).toEqual({ page, by: expect.stringMatching(/^routes\//) });
});

test("profile cards load only when a profile trigger opens", () => {
  expect(importers("ProfileCard")).toEqual([]);
  expect(SOURCES.find((s) => s.path === "components/ProfileTrigger.tsx")?.code).toContain('import("./ProfileCard")');
});

test("a DM's rare intros and the connection flow load only when they are needed", () => {
  expect(importers("RightHandIntro")).toEqual([]);
  expect(importers("ActionCard")).toEqual([]);
  expect(importers("AgentSetup")).not.toContain("pages/DmPage.tsx");
  expect(importers("DeleteAccount")).not.toContain("components/Standing.tsx");
  const dm = SOURCES.find((s) => s.path === "pages/DmPage.tsx")?.code ?? "";
  expect(dm).toContain('import("@/components/RightHandIntro")');
  expect(dm).toContain('import("@/components/AgentSetup")');
  const actionCard = SOURCES.find((s) => s.path === "components/ActionCard.tsx")?.code ?? "";
  expect(actionCard).not.toContain("import { ConnectFlow");
  expect(actionCard).toContain('import("@/components/ConnectFlow")');
});

test("the legacy canvas avatar kit stays out of the kit barrel and the first face path", () => {
  expect(UI_INDEX).not.toContain("export { BotVivo");
  const ui = (path: string) => readFileSync(join(import.meta.dir, "../../../packages/ui/src", path), "utf8");
  for (const path of ["components/BotPortrait.tsx", "components/BotVivo.tsx"]) {
    expect(ui(path)).toContain('from "../brand/bot-options"');
    expect(ui(path)).not.toContain('from "../brand/bot-kit"');
  }
});

test("the emoji picker loads behind its click, outside the kit barrel", () => {
  expect(importers("ReactionsPopover")).toEqual([]);
  expect(UI_INDEX).not.toContain("EmojiPickerPopover");
  expect(UI_INDEX).not.toContain("searchEmoji");
  const popover = SOURCES.find((s) => s.path === "components/ReactionsPopover.tsx")?.code ?? "";
  expect(popover).toContain('from "@talos/ui/components/EmojiPicker"');
  expect(popover).not.toMatch(/EmojiPickerPopover\s*}\s*from "@talos\/ui"/);
});

test("GIF and sticker pickers load behind their composer tabs", () => {
  expect(UI_INDEX).not.toContain("  GifPicker,");
  expect(UI_INDEX).not.toContain("  StickerPicker,");
  const picker = SOURCES.find((s) => s.path === "components/MediaPicker.tsx")?.code ?? "";
  expect(picker).toContain('import("@talos/ui/components/MediaPicker")');
  expect(picker).not.toMatch(/\bGifPicker,[\s\S]*from "@talos\/ui"/);
});

test("the DM pane's settings, screen and mailbox load behind their tabs", () => {
  const sidebar = SOURCES.find((s) => s.path === "components/agents/AgentSidebar.tsx")?.code ?? "";
  expect(sidebar).not.toContain('from "@/components/AgentPanel"');
  expect(sidebar).toContain('import("@/components/AgentPanel")');
  const pane = SOURCES.find((s) => s.path === "components/agents/RunPane.tsx")?.code ?? "";
  expect(pane).not.toContain('from "@/pages/agent/AgentInbox"');
  expect(pane).toContain('import("@/pages/agent/AgentInbox")');
  expect(pane).not.toContain('from "./AgentScreenLive"');
  expect(pane).toContain('import("./AgentScreenLive")');
});

test("dialogs opened only on demand stay out of the conversation's first load", () => {
  expect(importers("ChangeAiDialog")).toEqual(["pages/AiPanelPage.tsx"]);
  expect(importers("MeetingJoinDialog")).toEqual(["meetings/MeetingSettingsCard.tsx"]);
  expect(importers("LeaveChannelDialog")).toEqual([]);
  expect(SOURCES.find((s) => s.path === "components/ai/ChangeAiDialogHost.tsx")?.code).toContain(
    'import("./ChangeAiDialog")',
  );
  expect(SOURCES.find((s) => s.path === "components/ConversationPill.tsx")?.code).toContain(
    'import("@/meetings/MeetingJoinDialog")',
  );
  expect(SOURCES.find((s) => s.path === "routes/org.$orgId.tsx")?.code).toContain(
    'import("@/components/LeaveChannelDialog")',
  );
});
