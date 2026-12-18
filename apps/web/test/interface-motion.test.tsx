import { afterEach, expect, spyOn, test } from "bun:test";
import { type ChartSpec, compareBars } from "@talos/client/lib/chart";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { useMotionCue } from "@talos/ui/boot";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { useRef } from "react";
import { tracedEdges } from "@/components/blocks/DiagramDrawing";
import { useBarChange } from "@/components/ChartBlock";
import { useNavigationPosition } from "@/lib/navigation-side";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

test("navigation is scoped to this user and workspace, follows the other window, and survives remount", () => {
  const { result, rerender, unmount } = renderHook(({ user, org }) => useNavigationPosition(user, org), {
    initialProps: { user: "ana", org: "shop" },
  });
  expect(result.current.right).toBe(false);
  act(() => result.current.choose("right"));
  expect(result.current.right).toBe(true);
  rerender({ user: "ana", org: "desk" });
  expect(result.current.right).toBe(false);
  rerender({ user: "bia", org: "shop" });
  expect(result.current.right).toBe(false);
  unmount();
  const next = renderHook(() => useNavigationPosition("ana", "shop"));
  expect(next.result.current.right).toBe(true);
  act(() => {
    localStorage.clear();
    window.dispatchEvent(new Event("storage"));
  });
  expect(next.result.current.right).toBe(false);
});

test("a comparison requires the same labelled bar series, source, period and unit", () => {
  const bars = (value: number): ChartSpec => ({
    type: "bar",
    title: "Atendimentos",
    subtitle: "Hoje",
    unit: "chats",
    labels: ["WhatsApp", "E-mail"],
    series: [{ name: "Canais", values: [value, 4] }],
  });
  const a = bars(18),
    b = bars(26);
  expect(compareBars(a, b)).toEqual({ previous: [18, 4], deltas: [8, 0], max: 26 });
  expect(compareBars(b, bars(0))).toMatchObject({ deltas: [-26, 0], max: 26 });
  for (const change of [
    { unit: "%" },
    { subtitle: "Ontem" },
    { labels: ["E-mail", "WhatsApp"] },
    { series: [...b.series, ...b.series] },
  ]) {
    expect(compareBars(a, { ...b, ...change })).toBeNull();
  }
  const { result, rerender } = renderHook(({ spec, source }) => useBarChange(spec, source), {
    initialProps: { spec: a, source: "a" },
  });
  expect(result.current).toBeNull();
  rerender({ spec: b, source: "a" });
  expect(result.current?.deltas).toEqual([8, 0]);
  rerender({ spec: bars(26), source: "a" });
  expect(result.current?.deltas).toEqual([8, 0]);
  rerender({ spec: bars(3), source: "b" });
  expect(result.current).toBeNull();
});

test("only the branch returned by the simulation is drawn, even for parallel alternatives", () => {
  const edges = [
    { id: "yes", from: "q", to: "end" },
    { id: "no", from: "q", to: "end" },
  ];
  const steps = [
    { node: "q", operation: "stock_at_least", cost: 1 },
    { node: "end", operation: "finish", cost: 1 },
  ];
  const branches = { yes: true, no: false };
  expect(tracedEdges(edges, steps, branches).size).toBe(0);
  for (const branch of [true, false]) {
    const result = steps.map((s) => (s.node === "q" ? { ...s, branch } : s));
    expect([...tracedEdges(edges, result, branches)]).toEqual([branch ? "yes" : "no"]);
    expect(tracedEdges(edges, result, {}).size).toBe(0);
  }
});

test("a mounted cue skips history, interrupts previous motion and honors reduced motion", () => {
  let reduced = false;
  const media = spyOn(window, "matchMedia").mockImplementation(
    (q) => ({ media: q, matches: reduced }) as MediaQueryList,
  );
  const durations: number[] = [];
  let cancels = 0;
  const animate = (_frames: unknown, options: { duration: number }) => {
    durations.push(options.duration);
    return { cancel: () => cancels++ };
  };
  function Sample({ value }: { value: string }) {
    const ref = useRef<HTMLDivElement>(null);
    useMotionCue(ref, value, "tab");
    return (
      <div
        style={{ "--dur-base": "200ms" } as React.CSSProperties}
        ref={(el) => {
          ref.current = el;
          if (el) Object.assign(el, { animate });
        }}
      />
    );
  }
  try {
    const { rerender } = render(<Sample value="a" />);
    expect(durations).toEqual([]);
    rerender(<Sample value="b" />);
    rerender(<Sample value="b" />);
    expect(durations).toEqual([200]);
    reduced = true;
    rerender(<Sample value="c" />);
    expect(durations).toEqual([200]);
    expect(cancels).toBe(1);
  } finally {
    media.mockRestore();
  }
});
