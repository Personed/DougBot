import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { Button } from "@talos/ui";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { NavShortcutTip, navShortcut } from "@/components/DesktopTitleBar";

afterEach(cleanup);

describe("DesktopTitleBar back/forward shortcut tooltips", () => {
  test("navShortcut picks the right modifier and arrow/bracket per platform", () => {
    expect(navShortcut("windows", "back")).toEqual({ keys: ["Alt", "←"], aria: "Alt+ArrowLeft" });
    expect(navShortcut("windows", "forward")).toEqual({ keys: ["Alt", "→"], aria: "Alt+ArrowRight" });
    expect(navShortcut("linux", "back")).toEqual({ keys: ["Alt", "←"], aria: "Alt+ArrowLeft" });
    expect(navShortcut("linux", "forward")).toEqual({ keys: ["Alt", "→"], aria: "Alt+ArrowRight" });
    expect(navShortcut("mac", "back")).toEqual({ keys: ["⌘", "["], aria: "Meta+[" });
    expect(navShortcut("mac", "forward")).toEqual({ keys: ["⌘", "]"], aria: "Meta+]" });
  });

  test("NavShortcutTip opens the kit Tip with Kbd pills on keyboard focus and omits native title", () => {
    const shortcut = navShortcut("windows", "back");
    const { getByRole } = render(
      <NavShortcutTip label="Back" keys={shortcut.keys}>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="chevronLeft"
          data-no-tip=""
          aria-label="Back"
          aria-keyshortcuts={shortcut.aria}
        />
      </NavShortcutTip>,
    );
    const btn = getByRole("button", { name: "Back" });
    expect(btn.getAttribute("title")).toBeNull();
    expect(btn.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowLeft");
    expect(btn.hasAttribute("data-no-tip")).toBe(true);

    // Trigger keyboard-focus mode and focus the button so Tip opens immediately.
    fireEvent.keyDown(document, { key: "Tab" });
    fireEvent.focus(btn);

    const tip = document.body.querySelector(".ac-tip.titlebar__tip");
    expect(tip).not.toBeNull();
    const kbds = [...(tip?.querySelectorAll("kbd.ac-kbd") ?? [])].map((k) => k.textContent);
    expect(kbds).toEqual(["Alt", "←"]);
    expect(tip?.textContent).toContain("Back");
  });
});
