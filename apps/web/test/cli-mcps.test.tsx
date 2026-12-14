import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Machine, MachineMcpsView } from "@talos/client";
import { parseCommandLine, parsePairs, serverVisual, validateAddMcpForm } from "@talos/client/lib/cli-mcps";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { pickComputer } from "@/components/cli-mcps/CliMcpsSection";
import { createFakeApi, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** MCPs das CLIs (docs/adr/doug-0152-cli-mcps.md): the section in Configurações › Conectores. */

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

function viewOf(machine: Machine, over: Partial<MachineMcpsView> = {}): MachineMcpsView {
  return {
    machine: { id: machine.id, name: machine.name, os: "darwin", kind: "connected", online: true, pairedByMe: true },
    state: "ready",
    disabled: {},
    can: { turnOff: true, turnOn: true, write: true },
    snapshot: {
      supported: true,
      platform: "darwin",
      at: "2026-12-08T12:00:00.000Z",
      engines: [
        {
          engine: "claude",
          installed: true,
          configPath: "~/.claude.json",
          checkedAt: "2026-12-08T11:58:00.000Z",
          servers: [
            {
              id: "claude.ai Linear",
              name: "Linear",
              source: "claude_ai",
              transport: "http",
              target: "https://mcp.linear.app/mcp",
              status: "connected",
              manageUrl: "https://claude.ai/customize/connectors",
            },
            {
              id: "plugin:github:github",
              name: "github",
              plugin: "github",
              source: "plugin",
              transport: "http",
              target: "https://api.githubcopilot.com/mcp/",
              status: "needs_auth",
              authCommand: "claude mcp login plugin:github:github",
            },
            {
              id: "fs",
              name: "fs",
              source: "user",
              transport: "stdio",
              target: "npx -y fs-mcp",
              status: "failed",
              error: "spawn npx ENOENT",
              removable: true,
            },
          ],
        },
        {
          engine: "codex",
          installed: true,
          configPath: "~/.codex/config.toml",
          servers: [
            {
              id: "web",
              name: "web",
              source: "user",
              transport: "http",
              target: "https://web.dev/mcp",
              status: "needs_auth",
              authCommand: "codex mcp login web",
              removable: true,
            },
          ],
        },
        { engine: "opencode", installed: false, servers: [] },
      ],
    },
    ...over,
  };
}

async function open(over: (m: Machine) => Partial<MachineMcpsView> = () => ({})) {
  const state = seedState();
  const api = createFakeApi(state);
  const machine = fakeMachinesOf.get(api)?.pair({ name: "Mac da Bia", os: "darwin" }) as Machine;
  state.machineMcps = { [machine.id]: viewOf(machine, over(machine)) };
  await renderApp(`/org/${ORG_ID}/settings/mcps?machine=${machine.id}`, { api });
  await settle(8);
  return { state, machine };
}

describe("the section", () => {
  test("each CLI with its servers by where they come from, their state in words and the file they live in", async () => {
    await open();
    const page = screen();
    expect(page.getAllByText("MCPs das CLIs").length).toBeGreaterThan(0);
    expect(page.getByText("Da sua conta claude.ai")).toBeTruthy();
    expect(page.getByText("De plugins")).toBeTruthy();
    expect(page.getAllByText("Deste Mac").length).toBeGreaterThan(0);
    expect(page.getAllByText("~/.claude.json").length).toBeGreaterThan(0);
    expect(page.getAllByText("Do TALOS").length).toBeGreaterThan(0);
    expect(page.getAllByText("Conectado").length).toBeGreaterThan(0);
    expect(page.getAllByText("Pede entrar").length).toBeGreaterThan(0);
    expect(page.getByText("Não conectou")).toBeTruthy();
    // The account's connectors are managed where they live.
    const manage = page.getByRole("link", { name: /Gerenciar no claude\.ai/ });
    expect(manage.getAttribute("href")).toBe("https://claude.ai/customize/connectors");
    expect(page.getByText("Não instalado neste computador")).toBeTruthy();
  });

  test("with no computer asked for, it opens on a person's own online one, never the workspace's or a system one", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const machines = fakeMachinesOf.get(api);
    machines?.pair({ name: "Computador do workspace", kind: "managed", online: true });
    machines?.pair({ name: "Servidor", kind: "host", mode: "system", online: true });
    const own = machines?.pair({ name: "Mac da Bia", os: "darwin", online: true }) as Machine;
    state.machineMcps = { [own.id]: viewOf(own) };
    await renderApp(`/org/${ORG_ID}/settings/mcps`, { api });
    await settle(8);
    expect(screen().getByText("Da sua conta claude.ai")).toBeTruthy();
  });

  test("the default computer: own online first, then any online, then the first", () => {
    const managed = { id: "m", online: true, kind: "managed" as const };
    const system = { id: "s", online: true, kind: "host" as const, mode: "system" as const };
    const own = { id: "o", online: true, kind: "connected" as const };
    const away = { id: "a", online: false, kind: "connected" as const };
    expect(pickComputer([managed, system, own])?.id).toBe("o");
    expect(pickComputer([managed, system, own], "s")?.id).toBe("s");
    expect(pickComputer([away, managed, system])?.id).toBe("m");
    expect(pickComputer([away, { ...own, online: false }])?.id).toBe("a");
    expect(pickComputer([])).toBeUndefined();
  });

  test("a switch turns a server off for the workspace's turns, and the row says so", async () => {
    const { state, machine } = await open();
    const toggle = screen().getByRole("switch", { name: "Usar fs nos turnos do TALOS" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await click(toggle);
    expect(state.machineMcps?.[machine.id]?.disabled).toEqual({ claude: ["fs"] });
    expect(screen().getByRole("switch", { name: "Usar fs nos turnos do TALOS" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(screen().getAllByText("Desligado aqui").length).toBeGreaterThan(0);
  });

  test("an admin who didn't connect it: turns off, never back on, and can't add", async () => {
    await open(() => ({
      disabled: { claude: ["fs"] },
      can: { turnOff: true, turnOn: false, write: false },
      machine: { id: "x", name: "Mac da Bia", os: "darwin", kind: "connected", online: true, pairedByMe: false },
    }));
    expect(screen().queryByRole("button", { name: "Adicionar MCP" })).toBeNull();
    expect(screen().getByText("Só quem conectou este computador religa.")).toBeTruthy();
    const off = screen().getByRole("switch", { name: "Usar fs nos turnos do TALOS" });
    expect(off.getAttribute("aria-checked")).toBe("false");
    expect(off.hasAttribute("disabled") || off.getAttribute("aria-disabled") === "true").toBe(true);
    const on = screen().getByRole("switch", { name: "Usar Linear nos turnos do TALOS" });
    expect(on.hasAttribute("disabled") || on.getAttribute("aria-disabled") === "true").toBe(false);
  });

  test("an older app and an offline computer say why, the last list kept", async () => {
    await open(() => ({ state: "outdated", snapshot: null }));
    expect(screen().getByText("Atualize o app do TALOS em Mac da Bia para ver os servidores das CLIs.")).toBeTruthy();
    cleanup();
    await open(() => ({ state: "offline" }));
    expect(screen().getByText("Mac da Bia está offline. Esta é a última lista que ele mandou.")).toBeTruthy();
    expect(screen().getByText("Da sua conta claude.ai")).toBeTruthy();
  });

  test("a failed server shows its error, and one that asks to sign in shows the command", async () => {
    await open();
    await click(screen().getByRole("button", { name: "Ver o erro" }));
    const error = screen().getByRole("dialog");
    expect(within(error).getByText("spawn npx ENOENT")).toBeTruthy();
    await click(within(error).getAllByRole("button", { name: "Fechar" }).at(-1) as Element);
    await click(screen().getAllByRole("button", { name: "Entrar" })[0] as Element);
    expect(within(screen().getByRole("dialog")).getByText("claude mcp login plugin:github:github")).toBeTruthy();
  });
});

describe("adding", () => {
  test("the form says what's missing, refuses a name a chosen CLI has, then adds", async () => {
    await open();
    await click(screen().getByRole("button", { name: "Adicionar MCP" }));
    const dialog = screen().getByRole("dialog", { name: "Adicionar servidor MCP" });
    await click(within(dialog).getByRole("button", { name: "Adicionar" }));
    expect(within(dialog).getByText("Dê um nome ao servidor.")).toBeTruthy();
    expect(within(dialog).getByText("Digite o comando.")).toBeTruthy();
    await type(within(dialog).getByLabelText("Nome"), "fs");
    await type(within(dialog).getByLabelText("Comando"), "npx -y fs-mcp");
    await click(within(dialog).getByRole("button", { name: "Adicionar" }));
    expect(within(dialog).getByText("Uma CLI escolhida já tem um servidor com esse nome.")).toBeTruthy();
    await type(within(dialog).getByLabelText("Nome"), "github2");
    await click(within(dialog).getByRole("button", { name: "Adicionar" }));
    await settle(6);
    expect(screen().queryByRole("dialog", { name: "Adicionar servidor MCP" })).toBeNull();
  });
});

describe("the rules the apps share", () => {
  test("a command line splits like a shell's, an open quote refused", () => {
    expect(parseCommandLine(`npx -y "@acme/mcp server" --dir 'a b'`)).toEqual({
      command: "npx",
      args: ["-y", "@acme/mcp server", "--dir", "a b"],
    });
    expect(parseCommandLine(`npx "open`)).toBeNull();
  });

  test("pairs read one per line", () => {
    expect(parsePairs("A=1\nB = two\n\n", "env")).toEqual({ A: "1", B: "two" });
    expect(parsePairs("bad line", "env")).toBeNull();
    expect(parsePairs("Authorization: Bearer x", "headers")).toEqual({ Authorization: "Bearer x" });
  });

  test("the form's checks", () => {
    const base = { name: "", engines: [], transport: "stdio" as const, commandLine: "", url: "", env: "", headers: "" };
    expect(validateAddMcpForm(base, new Set()).errors).toEqual({
      name: "nameRequired",
      engines: "enginesRequired",
      command: "commandRequired",
    });
    const http = validateAddMcpForm(
      { ...base, name: "web", engines: ["codex"], transport: "http", url: "ftp://x" },
      new Set(),
    );
    expect(http.errors).toEqual({ url: "urlInvalid" });
    const ok = validateAddMcpForm(
      { ...base, name: "fs", engines: ["claude"], commandLine: "npx -y fs", env: "K=v" },
      new Set(),
    );
    expect(ok.input).toEqual({
      name: "fs",
      engines: ["claude"],
      transport: "stdio",
      command: "npx",
      args: ["-y", "fs"],
      env: { K: "v" },
    });
  });

  test("off for the workspace reads before the CLI's own state", () => {
    expect(serverVisual("connected", false).key).toBe("off");
    expect(serverVisual("disabled", true).key).toBe("disabled");
    expect(serverVisual("needs_auth", true)).toEqual({ key: "needs_auth", tone: "warn" });
  });
});

describe("divergences", () => {
  test("banner, row badge and comparison dialog sync local config without touching secrets", async () => {
    await open((m) => {
      const base = viewOf(m).snapshot;
      if (!base) throw new Error("missing snapshot");
      return {
        snapshot: {
          ...base,
          engines: base.engines.map((e) =>
            e.engine === "codex"
              ? {
                  ...e,
                  servers: [
                    ...e.servers,
                    {
                      id: "fs",
                      name: "fs",
                      source: "user",
                      transport: "stdio",
                      target: "npx -y fs-mcp",
                      status: "connected",
                      removable: true,
                    },
                  ],
                }
              : e,
          ),
          divergences: [
            {
              name: "fs",
              engines: ["claude", "codex"],
              fields: ["env_keys", "env_values"],
              byEngine: {
                claude: {
                  transport: "stdio",
                  target: "npx -y fs-mcp",
                  envKeys: ["FS_KEY", "FS_ROOT"],
                  headerKeys: [],
                  valueGroup: { "env:FS_KEY": "A" },
                },
                codex: {
                  transport: "stdio",
                  target: "npx -y fs-mcp",
                  envKeys: ["FS_KEY"],
                  headerKeys: [],
                  valueGroup: { "env:FS_KEY": "B" },
                },
              },
              diffEnvKeys: ["FS_KEY"],
            },
          ],
        },
      };
    });

    expect(screen().getByText("Configuração diferente entre as CLIs: fs.")).toBeTruthy();
    expect(screen().getAllByText("Diverge")).toHaveLength(2);
    await click(screen().getAllByRole("button", { name: "Comparar" })[0] as Element);
    const dialog = screen().getByRole("dialog", { name: "fs está diferente entre as CLIs" });
    expect(within(dialog).getByText("Faltando variáveis: FS_ROOT")).toBeTruthy();
    expect(within(dialog).getByText("FS_KEY: versão A")).toBeTruthy();
    expect(within(dialog).getByText("FS_KEY: versão B")).toBeTruthy();

    await click(within(dialog).getByRole("button", { name: "Igualar nas outras CLIs" }));
    await settle(6);
    expect(screen().queryByRole("dialog", { name: "fs está diferente entre as CLIs" })).toBeNull();
    expect(screen().queryByText("Diverge")).toBeNull();
  });

  test("read-only user sees differences but cannot trigger sync", async () => {
    await open((m) => {
      const base = viewOf(m).snapshot;
      if (!base) throw new Error("missing snapshot");
      return {
        can: { turnOff: true, turnOn: false, write: false },
        snapshot: {
          ...base,
          divergences: [
            {
              name: "fs",
              engines: ["claude", "codex"],
              fields: ["command"],
              byEngine: {
                claude: { transport: "stdio", target: "npx -y fs-mcp", envKeys: [], headerKeys: [] },
                codex: { transport: "stdio", target: "uvx fs-mcp", envKeys: [], headerKeys: [] },
              },
            },
          ],
        },
      };
    });
    await click(screen().getByRole("button", { name: "Ver diferenças" }));
    const dialog = screen().getByRole("dialog", { name: "fs está diferente entre as CLIs" });
    expect(within(dialog).queryByRole("button", { name: "Igualar nas outras CLIs" })).toBeNull();
  });
});
