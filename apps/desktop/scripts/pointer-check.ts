import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const sleep = Bun.sleep;
const output = resolve("pointer-proof");

async function until<Result>(probe: () => Promise<Result | null>, timeout = 5000) {
  const end = Date.now() + timeout;
  do {
    const result = await probe();
    if (result) return result;
    await sleep(120);
  } while (Date.now() < end);
  return null;
}

async function startDesktop() {
  if (process.platform === "linux") return null;
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
    throw new Error("Desktop recording is only for disposable GitHub-hosted runners");
  }
  const notes = join(output, "Agenda.txt");
  writeFileSync(
    notes,
    "      AGENDA    /    Equipe de produto\r\n\r\n      09:00    Revisão do protótipo\r\n\r\n\r\n\r\n      14:30    Planejamento da semana\r\n",
  );
  const capture =
    process.platform === "win32"
      ? spawn("powershell.exe", ["-NoProfile", "-File", join(import.meta.dir, "pointer-check.ps1")], {
          cwd: output,
          stdio: "inherit",
        })
      : spawn(
          "bash",
          [
            "-ec",
            `
        open -a TextEdit Agenda.txt
        sleep 2
        screencapture -x -v -V 21 desktop.mov &
        recorder=$!
        sleep 1
        touch ready
        osascript -e 'tell application "System Events" to key code 49 using {option down, shift down}' || echo 'Shortcut unavailable'
        wait "$recorder"
      `,
          ],
          { cwd: output, stdio: "inherit", timeout: 30000 },
        );
  const finished = new Promise<void>((done) => {
    capture.once("exit", (code) => {
      console.log("Desktop capture exited:", code);
      done();
    });
    capture.once("error", (error) => {
      console.warn(error.message);
      done();
    });
  });
  await until(async () => existsSync(join(output, "ready")) || capture.exitCode !== null, 10000);
  return { finished };
}

export async function checkPointer<Page extends { url: string; webSocketDebuggerUrl: string }>(
  pages: () => Promise<Page[]>,
  evaluate: (page: Page, expression: string) => Promise<unknown>,
) {
  mkdirSync(output);
  const find = async (label: string) => {
    for (const page of await pages()) {
      if (
        !page.url.startsWith("http") &&
        (await evaluate(page, "window.__talosElectron?.window").catch(() => null)) === label
      ) {
        return page;
      }
    }
    return null;
  };
  const popover = await until(() => find("popover"));
  if (!popover) throw new Error("No native menu window");
  const readyWorkspace = await until(
    async () =>
      (await evaluate(
        popover,
        `window.__talosElectron.invoke('workspaces_get').then(list => list.some(server => server.signedIn && server.orgs.length))`,
      )) === true,
  );
  if (!readyWorkspace) throw new Error("The desktop session did not discover the workspace");
  const recorder = await startDesktop();
  let pointer = recorder && (await until(() => find("pointer"), process.platform === "win32" ? 6000 : 3000));
  if (process.platform === "win32" && !pointer) {
    writeFileSync(join(output, "release"), "");
    writeFileSync(join(output, "stop"), "");
    throw new Error("Right Alt did not open Pointer on Windows");
  }
  const trigger = pointer ? (process.platform === "win32" ? "Right Alt" : "Option+Shift+Space") : "menu IPC";
  console.log("Pointer trigger:", trigger);
  if (!pointer) {
    await evaluate(popover, `window.__talosElectron.invoke('pointer_open', {mode: 'pointing'})`);
    pointer = await until(() => find("pointer"));
  }
  if (!pointer) throw new Error("No native Pointer window");
  const overlay = pointer;
  const visible = (selector: string) =>
    evaluate(overlay, `!!document.querySelector(${JSON.stringify(selector)})`).then((value) => value === true);
  if (!(await until(() => visible(".pt-targeting")))) throw new Error("No targeting surface");
  const socket = new WebSocket(overlay.webSocketDebuggerUrl);
  await new Promise<void>((done, fail) => {
    socket.onopen = () => done();
    socket.onerror = () => fail(new Error("Pointer connection failed"));
  });
  let serial = 0;
  const command = (method: string, params: object) =>
    new Promise<{ data?: string }>((done, fail) => {
      const id = ++serial;
      const timeout = setTimeout(() => fail(new Error(`Timeout: ${method}`)), 5000);
      socket.onmessage = (event) => {
        const answer = JSON.parse(String(event.data));
        if (answer.id !== id) return;
        clearTimeout(timeout);
        if (answer.error) fail(new Error(answer.error.message));
        else done(answer.result);
      };
      socket.send(JSON.stringify({ id, method, params }));
    });
  const frame = async (stage: string) => {
    const { data } = await command("Page.captureScreenshot", { format: "png" });
    if (!data) throw new Error("Missing overlay capture");
    writeFileSync(join(output, `${stage}.png`), Buffer.from(data, "base64"));
  };
  async function mark(top: number, more: boolean) {
    const left = process.platform === "darwin" ? 107 : 32;
    const mouse = (type: string, offset: number) =>
      command("Input.dispatchMouseEvent", {
        type,
        x: Math.round(left + offset * 334),
        y: Math.round(top + offset * 40),
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        modifiers: more ? 8 : 0,
        clickCount: 1,
      });
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", x: left, y: top });
    await sleep(550);
    await mouse("mousePressed", 0);
    for (let step = 1; step <= 24; step++) {
      await mouse("mouseMoved", (1 - Math.cos((Math.PI * step) / 24)) / 2);
      await sleep(32);
    }
    await sleep(320);
    await mouse("mouseReleased", 1);
    await sleep(640);
  }
  try {
    await sleep(900);
    await frame("targeting");
    await mark(process.platform === "win32" ? 68 : 90, true);
    writeFileSync(join(output, "release"), "");
    await sleep(350);
    if (!(await visible(".pt-targeting .pt-hint strong"))) throw new Error("First pin did not survive key release");
    await frame("pinned");
    const identity = "document.querySelector('.pt-cursor .pt-identity b')?.textContent";
    const first = await evaluate(overlay, identity);
    await command("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Tab",
      code: "Tab",
      windowsVirtualKeyCode: 9,
      modifiers: 8,
    });
    await sleep(650);
    const next = await evaluate(overlay, identity);
    if (first !== "Doug" || next !== "Lia") throw new Error(`Shift+Tab: expected Doug to Lia, got ${first} to ${next}`);
    console.log("ok: Shift+Tab switched agents:", first, "to", next);
    await mark(process.platform === "win32" ? 140 : 144, false);
    if (!(await until(() => visible(".pt-pins[data-multi]")))) throw new Error("No multi-selection");
    if (!(await visible('.pt-panel[aria-label="Lia"]'))) throw new Error("The composer lost the selected agent");
    const question = "Quais são os horários das duas reuniões?";
    for (const text of question) {
      await command("Input.insertText", { text });
      await sleep(46);
    }
    await sleep(850);
    await frame("composer");
    const ready = await evaluate(
      overlay,
      `document.querySelectorAll('.pt-pin').length === 2 && document.querySelector('.pt-input')?.value === ${JSON.stringify(question)} && !!document.querySelector('.pt-send:enabled')`,
    );
    if (ready !== true) throw new Error("The agent, two pins and draft must be ready to send");
    console.log("ok: two pins, active agent and editable draft; nothing sent");
    await sleep(1100);
    await command("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
    if (!(await until(async () => !(await visible(".pt-root"))))) throw new Error("Escape did not dismiss Pointer");
    console.log("ok: Escape dismissed Pointer");
    writeFileSync(join(output, "trigger.txt"), trigger);
  } finally {
    socket.close();
    writeFileSync(join(output, "release"), "");
    await sleep(750);
    writeFileSync(join(output, "stop"), "");
    if (recorder) await Promise.race([recorder.finished, sleep(16000)]);
  }
}
