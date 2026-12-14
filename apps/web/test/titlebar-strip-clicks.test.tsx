import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { cleanup, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { DesktopDragStrip } from "@/components/DesktopWindow";
import { createI18n } from "@/i18n";

const desktopCss = readFileSync(path.join(import.meta.dir, "../src/desktop.css"), "utf8");
const authCss = readFileSync(path.join(import.meta.dir, "../src/components/auth.css"), "utf8");
const authLayout = readFileSync(path.join(import.meta.dir, "../src/components/AuthLayout.tsx"), "utf8");
const onboardingPage = readFileSync(path.join(import.meta.dir, "../src/pages/OnboardingPage.tsx"), "utf8");

describe("titlebar-strip does not swallow clicks across the top band", () => {
  afterEach(() => {
    cleanup();
    delete (window as { __agentesDesktop?: unknown }).__agentesDesktop;
  });

  test(".titlebar-strip passes pointer events through while keeping .winbtns clickable", () => {
    expect(desktopCss).toMatch(/\.titlebar-strip\s*\{[^}]*pointer-events\s*:\s*none\s*;/);
    expect(desktopCss).toMatch(/\.titlebar-strip\s+\.winbtns\s*\{[^}]*pointer-events\s*:\s*auto\s*;/);
    expect(desktopCss).toMatch(
      /\[data-tauri-drag-region\]\s+:is\([^)]*button[^)]*\)\s*\{[^}]*-webkit-app-region\s*:\s*no-drag\s*;/,
    );
  });

  test("non-workspace top bands carry data-tauri-drag-region so empty top space stays draggable", () => {
    expect(authCss).toMatch(/\.auth__drag\s*\{[^}]*height\s*:\s*var\(--desktop-strip-h,\s*0px\)\s*;/);
    expect(authLayout).toContain('className="auth__drag" data-tauri-drag-region="deep"');
    expect(onboardingPage).toContain('className="frun__top" data-tauri-drag-region="deep"');
  });

  test("DesktopDragStrip renders caption buttons on Windows inside the strip", () => {
    (window as { __agentesDesktop?: unknown }).__agentesDesktop = { platform: "windows", version: "0.8.32" };
    const i18n = createI18n("en");
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <DesktopDragStrip />
      </I18nextProvider>,
    );
    const strip = container.querySelector(".titlebar-strip");
    expect(strip).not.toBeNull();
    expect(strip?.getAttribute("data-tauri-drag-region")).toBe("deep");
    const buttons = container.querySelectorAll(".winbtns__btn");
    expect(buttons.length).toBe(3);
  });
});
