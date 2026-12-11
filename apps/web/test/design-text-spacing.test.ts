import { expect, test } from "bun:test";
import { ownWindow, setupDom } from "@talos/ui/testing/dom";

setupDom();

import { editorPage } from "@talos/client/lib/design-bridge";

/* The piece's own editor script, run for real: the text layer reports its line and letter spacing in percent of the
 * font size, a patch sets them, and one undo puts them back (the person asked for both in the edit window). */

async function run(messages: unknown[]) {
  const page = editorPage(
    `<body><section class="slide" style="width:400px;height:500px"><p data-layer="titulo" style="font-size:50px;line-height:60px;letter-spacing:2.5px">Oi mundo</p></section></body>`,
  );
  const script = /<script data-ed-ui="1">([\s\S]*)<\/script>/.exec(page)?.[1] ?? "";
  // A window of its own: the editor listens on its window and document for good (Esc included, which it takes), and
  // the one every DOM test file shares kept those listeners, so a later file's Back no longer closed its dialog.
  const window = ownWindow();
  const { document } = window;
  document.body.innerHTML = `<section class="slide" style="width:400px;height:500px"><p data-layer="titulo" style="font-size:50px;line-height:60px;letter-spacing:2.5px">Oi mundo</p></section>`;
  Object.defineProperty(document, "images", { value: [], configurable: true });
  const sent: any[] = [];
  (window as any).ReactNativeWebView = { postMessage: (s: string) => sent.push(JSON.parse(s)) };
  new Function("window", "document", "getComputedStyle", script)(
    window,
    document,
    window.getComputedStyle.bind(window),
  );
  const cmd = (window as any).__ed;
  await new Promise((r) => setTimeout(r, 20));
  for (const m of messages) cmd(m);
  return { sent, cmd, document };
}

test("a text layer reports its spacing in percent and a patch changes both", async () => {
  const { sent, cmd, document } = await run([
    { ed: "mode", mode: "edit" },
    { ed: "select", id: "l1" },
  ]);
  const sel = [...sent].reverse().find((m) => m.ed === "selected" && m.info);
  const layer = sel?.info;
  expect(layer.lineHeight).toBe(120);
  expect(layer.letterSpacing).toBe(5);

  cmd({ ed: "set", id: "l1", patch: { lineHeight: 160, letterSpacing: 10, key: "lineHeight" } });
  const el = document.querySelector("[data-ed-id=l1]") as unknown as HTMLElement;
  expect(el.style.lineHeight).toBe("1.6");
  expect(el.style.letterSpacing).toBe("0.1em");

  cmd({ ed: "undo" });
  expect(el.style.lineHeight).toBe("60px");
  expect(el.style.letterSpacing).toBe("2.5px");
});
