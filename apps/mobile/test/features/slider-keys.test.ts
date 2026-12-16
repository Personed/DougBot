import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sliderKeyAction, sliderValueForKey } from "../../src/features/blocks/slider-keys";

describe("live block slider keyboard operation", () => {
  test("arrows increment and decrement, Home and End go to the bounds", () => {
    expect(sliderKeyAction("ArrowRight")).toBe("increment");
    expect(sliderKeyAction("ArrowUp")).toBe("increment");
    expect(sliderKeyAction("ArrowLeft")).toBe("decrement");
    expect(sliderKeyAction("ArrowDown")).toBe("decrement");
    expect(sliderKeyAction("Home")).toBe("first");
    expect(sliderKeyAction("End")).toBe("last");
    expect(sliderKeyAction("Tab")).toBeNull();
  });

  test("keyboard values clamp to the slider bounds and keep decimal steps exact", () => {
    expect(sliderValueForKey("increment", 90, 50, 200, 10)).toBe(100);
    expect(sliderValueForKey("decrement", 90, 50, 200, 10)).toBe(80);
    expect(sliderValueForKey("increment", 200, 50, 200, 10)).toBe(200);
    expect(sliderValueForKey("decrement", 50, 50, 200, 10)).toBe(50);
    expect(sliderValueForKey("first", 90, 50, 200, 10)).toBe(50);
    expect(sliderValueForKey("last", 90, 50, 200, 10)).toBe(200);
    expect(sliderValueForKey("increment", 0.1, 0, 1, 0.2)).toBe(0.3);
  });

  test("the Android slider handles keys and takes its focus back", () => {
    const source = readFileSync(join(import.meta.dir, "../../src/features/blocks/SpecBlock.tsx"), "utf8");
    expect(source).toContain("onKeyDown={keyDown}");
    expect(source).toContain("focusable");
    expect(source).toContain("nextFocusLeft={focusId ?? undefined}");
    expect(source).toContain("nextFocusRight={focusId ?? undefined}");
    expect(source).toContain("sliderKeyAction(event.nativeEvent.code)");
    expect(source).toContain("requestAnimationFrame(() => root.current?.focus())");
  });
});
