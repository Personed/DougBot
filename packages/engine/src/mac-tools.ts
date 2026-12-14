import { MAC_AUTOMATION_LIMITS, MAC_AUTOMATION_PROTOCOL, type MachineReplies, type PubSub } from "@talos/adapters";
import type { Database } from "@talos/db";
import { recordAudit } from "./audit";
import {
  checkDeviceUse,
  type DeviceComputer,
  deviceRequester,
  noteDeviceInUse,
  pickDevice,
  workspaceDevices,
} from "./device-resolve";
import { machineRule, mayUseDevice } from "./devices";
import { ToolOffError } from "./errors";
import { callWhenBack, type MachineCaller, MachineRequestError } from "./machine-hub";
import { MachineOfflineError, MachinePausedError } from "./machines";
import { machineScope } from "./right-hand-seats";
import { SANDBOX_SCOPE, SandboxUnavailableError } from "./sandbox";
import { MAX_RESULT_CHARS } from "./tools/gateway";
import { grantedScopeKeys, grantKey, toolAllowScope } from "./tools/scopes";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import { untrustedBlock } from "./untrusted";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export const MAC_TOOLS = ["mac_open_app", "mac_run_shortcut", "mac_applescript", "mac_clipboard"] as const;
export type MacToolName = (typeof MAC_TOOLS)[number];

export interface MacToolDeps {
  db?: Database;
  machines?: { hub: MachineCaller };
  pubsub?: PubSub;
}

const isConnectedMac = (c: DeviceComputer) => c.os === "darwin" && c.kind === "connected";

const macAutomationEnabled = (tools: { macAutomation?: boolean; desktop?: boolean } | undefined) =>
  tools?.macAutomation === true || (tools?.macAutomation === undefined && tools?.desktop === true);

function explainMacError(error: unknown, machineId: string, machineName: string): ToolOutput {
  if (error instanceof ToolOffError) {
    return { content: error.message, isError: true, data: { toolOff: error.toolOff } };
  }
  if (
    error instanceof MachineOfflineError ||
    error instanceof MachinePausedError ||
    error instanceof SandboxUnavailableError
  ) {
    return { content: error.message, isError: true };
  }
  if (error instanceof MachineRequestError) {
    if (error.code === "not_allowed") {
      const text =
        error.message ||
        `macOS automation is turned off on ${machineName}. Its owner can turn it on in Preferences › Tools.`;
      return { content: text, isError: true, data: { toolOff: { machineId, tool: "macAutomation" } } };
    }
    return { content: error.message, isError: true };
  }
  return { content: `Failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
}

/**
 * Native macOS automation tools (docs/adr/doug-0100-vps-to-mac-direct-bridge.md):
 * `mac_open_app`, `mac_run_shortcut`, `mac_applescript`, `mac_clipboard`.
 * Offered whenever a connected macOS computer accessible to the requester exists in the workspace.
 * Enforces `checkDeviceUse`, `machineScope`, `untrustedBlock` on external output, Tool Gateway approvals
 * (`mac_applescript` per target app and clipboard writes), and `audit_log`.
 */
export function createMacToolSource(deps: MacToolDeps): ToolSource {
  const hub = deps.machines?.hub;

  const accessibleMacs = async (ctx: ToolContext): Promise<DeviceComputer[]> => {
    const { computers } = await workspaceDevices(ctx.db, ctx.orgId);
    const macs = computers.filter(isConnectedMac);
    if (macs.length === 0) return [];
    const requester = await deviceRequester(ctx);
    if (!requester) return [];
    const out: DeviceComputer[] = [];
    for (const m of macs) {
      if (await mayUseDevice(ctx.db, ctx.orgId, requester, machineRule(m), { runId: ctx.runId })) {
        out.push(m);
      }
    }
    return out;
  };

  const resolveMac = async (
    ctx: ToolContext,
    asked: string,
    why: string,
  ): Promise<{ ok: true; computer: DeviceComputer; requester: string | null } | { ok: false; output: ToolOutput }> => {
    const { computers } = await workspaceDevices(ctx.db, ctx.orgId);
    let comp: DeviceComputer;
    if (asked.trim()) {
      const picked = pickDevice(computers, asked, "computer");
      if (!picked.ok) return { ok: false, output: { content: picked.message, isError: true } };
      comp = picked.item;
      if (!isConnectedMac(comp)) {
        return {
          ok: false,
          output: {
            content: `"${comp.name}" is not a connected macOS computer (${comp.os}). Native Mac tools only run on a connected Mac.`,
            isError: true,
          },
        };
      }
    } else {
      const mine = await accessibleMacs(ctx);
      if (mine.length === 0) {
        return {
          ok: false,
          output: { content: "No connected Mac is available for this request.", isError: true },
        };
      }
      if (mine.length > 1) {
        return {
          ok: false,
          output: {
            content: `More than one Mac is available (${mine.map((m) => `"${m.name}"`).join(", ")}). Name which one in \`computer\`.`,
            isError: true,
          },
        };
      }
      const only = mine[0];
      if (!only) {
        return {
          ok: false,
          output: { content: "No connected Mac is available for this request.", isError: true },
        };
      }
      comp = only;
    }
    const allowed = await checkDeviceUse(
      { db: ctx.db, ...(deps.pubsub ? { pubsub: deps.pubsub } : {}) },
      ctx,
      { kind: "computer", computer: comp },
      why,
    );
    if (!allowed.ok) return { ok: false, output: { content: allowed.message, isError: true } };
    return { ok: true, computer: comp, requester: allowed.requester };
  };

  const callMac = async <
    Op extends "mac.open_app" | "mac.run_shortcut" | "mac.applescript" | "mac.clipboard_read" | "mac.clipboard_write",
  >(
    ctx: ToolContext,
    computer: DeviceComputer,
    requester: string | null,
    label: string,
    op: Op,
    payload: Omit<Extract<Parameters<MachineCaller["call"]>[1], { op: Op }>, "op" | "agent">,
  ): Promise<MachineReplies[Op]> => {
    if (!hub) throw new Error("Connected computers are not available on this server.");
    const status = await hub.status(computer.id);
    if (!status || status.orgId !== ctx.orgId) throw new Error(`The Mac "${computer.name}" is no longer connected.`);
    if (!status.online) throw new MachineOfflineError(computer.name, computer.kind);
    if (status.protocol < MAC_AUTOMATION_PROTOCOL) {
      throw new Error(
        `The TALOS app on "${computer.name}" needs an update before native macOS automation can run there.`,
      );
    }
    if (!macAutomationEnabled(status.access?.tools)) {
      throw new ToolOffError(
        `macOS automation is turned off on "${computer.name}". Its owner can turn it on in Preferences › Tools.`,
        { machineId: computer.id, tool: "macAutomation" },
      );
    }
    const scope = await machineScope(hub, ctx, computer.id);
    await noteDeviceInUse(
      { db: ctx.db, ...(deps.pubsub ? { pubsub: deps.pubsub } : {}) },
      ctx,
      { kind: "computer", computer },
      requester,
      label,
    );
    return callWhenBack(
      hub,
      computer.id,
      () =>
        hub.call<Op>(
          computer.id,
          { op, agent: scope, ...payload } as Extract<Parameters<MachineCaller["call"]>[1], { op: Op }>,
          { signal: ctx.signal },
        ),
      ctx.signal,
    );
  };

  const computerProp = {
    computer: {
      type: "string",
      maxLength: 120,
      description: "Name of the connected Mac (from computer_status). Optional when only one Mac is available.",
    },
  } as const;

  const definitions: ToolDefinition[] = [
    {
      name: "mac_open_app",
      description:
        "Open a macOS application on a connected Mac, optionally passing a file path or URL to open in that app.",
      scope: SANDBOX_SCOPE,
      inputSchema: {
        type: "object",
        properties: {
          app: {
            type: "string",
            minLength: 1,
            maxLength: MAC_AUTOMATION_LIMITS.app,
            description: "Application name on macOS (e.g. 'Finder', 'Notes', 'Safari', 'Figma').",
          },
          url_or_file: {
            type: "string",
            maxLength: MAC_AUTOMATION_LIMITS.urlOrFile,
            description: "Optional URL or absolute file path to open with the app.",
          },
          ...computerProp,
        },
        required: ["app"],
        additionalProperties: false,
      },
      describe: (input) => ({
        title: `Open ${str(input.app) || "app"} on Mac`,
        ...(str(input.url_or_file) ? { detail: str(input.url_or_file).slice(0, 300) } : {}),
      }),
      async execute(input, ctx) {
        const app = str(input.app).trim();
        const urlOrFile = str(input.url_or_file).trim() || undefined;
        const resolved = await resolveMac(ctx, str(input.computer), `Open ${app}`);
        if (!resolved.ok) return resolved.output;
        try {
          const reply = await callMac(ctx, resolved.computer, resolved.requester, `Open ${app}`, "mac.open_app", {
            app,
            ...(urlOrFile ? { urlOrFile } : {}),
          });
          await recordAudit(ctx.db, {
            orgId: ctx.orgId,
            actor: { type: "agent", id: ctx.agentId },
            action: "mac.open_app",
            target: { type: "machine", id: resolved.computer.id },
            details: { app: reply.app, hasTarget: Boolean(urlOrFile), runId: ctx.runId ?? null },
          }).catch(() => undefined);
          return {
            content: `Opened "${reply.app}" on ${resolved.computer.name}.`,
            data: { machineId: resolved.computer.id, app: reply.app },
          };
        } catch (error) {
          return explainMacError(error, resolved.computer.id, resolved.computer.name);
        }
      },
    },
    {
      name: "mac_run_shortcut",
      description: "Run a macOS Shortcut by name on a connected Mac (with optional text input) and return its output.",
      scope: SANDBOX_SCOPE,
      readsOutside: true,
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            minLength: 1,
            maxLength: MAC_AUTOMATION_LIMITS.shortcut,
            description: "Exact name of the Shortcut in the Shortcuts app.",
          },
          input: {
            type: "string",
            maxLength: MAC_AUTOMATION_LIMITS.input,
            description: "Optional text input passed to the Shortcut.",
          },
          timeout_seconds: {
            type: "integer",
            minimum: 1,
            maximum: MAC_AUTOMATION_LIMITS.maxTimeoutSeconds,
          },
          ...computerProp,
        },
        required: ["name"],
        additionalProperties: false,
      },
      describe: (input) => ({
        title: `Run Shortcut "${str(input.name)}"`,
        ...(str(input.input) ? { detail: str(input.input).slice(0, 300) } : {}),
      }),
      async execute(input, ctx) {
        const name = str(input.name).trim();
        const textInput = typeof input.input === "string" ? input.input : undefined;
        const timeoutSeconds = typeof input.timeout_seconds === "number" ? input.timeout_seconds : undefined;
        const resolved = await resolveMac(ctx, str(input.computer), `Run Shortcut "${name}"`);
        if (!resolved.ok) return resolved.output;
        try {
          const reply = await callMac(
            ctx,
            resolved.computer,
            resolved.requester,
            `Shortcut "${name}"`,
            "mac.run_shortcut",
            {
              name,
              ...(textInput !== undefined ? { input: textInput } : {}),
              ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
            },
          );
          await recordAudit(ctx.db, {
            orgId: ctx.orgId,
            actor: { type: "agent", id: ctx.agentId },
            action: "mac.run_shortcut",
            target: { type: "machine", id: resolved.computer.id },
            details: { name, runId: ctx.runId ?? null },
          }).catch(() => undefined);
          const out = reply.output.trim();
          return {
            content: out
              ? `Shortcut "${name}" on ${resolved.computer.name} returned:\n${untrustedBlock(`shortcut ${name}`, out, MAX_RESULT_CHARS)}`
              : `Shortcut "${name}" on ${resolved.computer.name} finished with no output.`,
            data: { machineId: resolved.computer.id, name },
          };
        } catch (error) {
          return explainMacError(error, resolved.computer.id, resolved.computer.name);
        }
      },
    },
    {
      name: "mac_applescript",
      description:
        "Run an AppleScript on a connected Mac targeting a specific application. Always requires approval per target app before running.",
      scope: SANDBOX_SCOPE,
      sensitive: true,
      readsOutside: true,
      rememberTarget: (input) => {
        const app = str(input.app).trim().toLowerCase();
        return app ? `app:${app}` : null;
      },
      inputSchema: {
        type: "object",
        properties: {
          app: {
            type: "string",
            minLength: 1,
            maxLength: MAC_AUTOMATION_LIMITS.app,
            description: "Target macOS application automated by this script (e.g. 'Calendar', 'Notes', 'Finder').",
          },
          script: {
            type: "string",
            minLength: 1,
            maxLength: MAC_AUTOMATION_LIMITS.script,
            description: "AppleScript source to execute via osascript.",
          },
          timeout_seconds: {
            type: "integer",
            minimum: 1,
            maximum: MAC_AUTOMATION_LIMITS.maxTimeoutSeconds,
          },
          ...computerProp,
        },
        required: ["app", "script"],
        additionalProperties: false,
      },
      describe: (input) => ({
        title: `Run AppleScript for ${str(input.app) || "Mac app"}`,
        detail: str(input.script).slice(0, 600),
      }),
      async execute(input, ctx) {
        const app = str(input.app).trim();
        const script = str(input.script);
        const timeoutSeconds = typeof input.timeout_seconds === "number" ? input.timeout_seconds : undefined;
        const resolved = await resolveMac(ctx, str(input.computer), `Run AppleScript for ${app}`);
        if (!resolved.ok) return resolved.output;
        try {
          const reply = await callMac(
            ctx,
            resolved.computer,
            resolved.requester,
            `AppleScript (${app})`,
            "mac.applescript",
            {
              app,
              script,
              ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
            },
          );
          await recordAudit(ctx.db, {
            orgId: ctx.orgId,
            actor: { type: "agent", id: ctx.agentId },
            action: "mac.applescript",
            target: { type: "machine", id: resolved.computer.id },
            details: { app, scriptChars: script.length, runId: ctx.runId ?? null },
          }).catch(() => undefined);
          const out = [reply.output.trim(), reply.stderr ? `stderr:\n${reply.stderr.trim()}` : ""]
            .filter(Boolean)
            .join("\n");
          return {
            content: out
              ? `AppleScript (${app}) on ${resolved.computer.name}:\n${untrustedBlock(`applescript ${app}`, out, MAX_RESULT_CHARS)}`
              : `AppleScript (${app}) on ${resolved.computer.name} completed with no output.`,
            data: { machineId: resolved.computer.id, app },
          };
        } catch (error) {
          return explainMacError(error, resolved.computer.id, resolved.computer.name);
        }
      },
    },
    {
      name: "mac_clipboard",
      description:
        "Read or write plain text on a connected Mac's clipboard. Writing requires approval; reading returns untrusted clipboard text.",
      scope: SANDBOX_SCOPE,
      sensitive: true,
      readsOutside: true,
      asksNobody: (input) => str(input.action) === "read",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["read", "write"] },
          text: {
            type: "string",
            maxLength: MAC_AUTOMATION_LIMITS.clipboard,
            description: "Required when action is 'write': text to copy to the Mac clipboard.",
          },
          ...computerProp,
        },
        required: ["action"],
        additionalProperties: false,
      },
      describe: (input) => ({
        title: str(input.action) === "write" ? "Write to Mac clipboard" : "Read Mac clipboard",
        ...(str(input.action) === "write" ? { detail: str(input.text).slice(0, 300) } : {}),
      }),
      async execute(input, ctx) {
        const action = str(input.action);
        if (action !== "read" && action !== "write") {
          return { content: "action must be 'read' or 'write'.", isError: true };
        }
        const resolved = await resolveMac(
          ctx,
          str(input.computer),
          `${action === "write" ? "Write" : "Read"} clipboard`,
        );
        if (!resolved.ok) return resolved.output;
        try {
          if (action === "read") {
            const reply = await callMac(
              ctx,
              resolved.computer,
              resolved.requester,
              "Read clipboard",
              "mac.clipboard_read",
              {},
            );
            await recordAudit(ctx.db, {
              orgId: ctx.orgId,
              actor: { type: "agent", id: ctx.agentId },
              action: "mac.clipboard_read",
              target: { type: "machine", id: resolved.computer.id },
              details: { chars: reply.text.length, runId: ctx.runId ?? null },
            }).catch(() => undefined);
            return {
              content: reply.text
                ? `Clipboard on ${resolved.computer.name}${reply.truncated ? " (truncated)" : ""}:\n${untrustedBlock("mac clipboard", reply.text, MAX_RESULT_CHARS)}`
                : `Clipboard on ${resolved.computer.name} is empty.`,
              data: { machineId: resolved.computer.id, action: "read" },
            };
          }
          if (typeof input.text !== "string") {
            return { content: "text is required when action is 'write'.", isError: true };
          }
          const reply = await callMac(
            ctx,
            resolved.computer,
            resolved.requester,
            "Write clipboard",
            "mac.clipboard_write",
            { text: input.text },
          );
          await recordAudit(ctx.db, {
            orgId: ctx.orgId,
            actor: { type: "agent", id: ctx.agentId },
            action: "mac.clipboard_write",
            target: { type: "machine", id: resolved.computer.id },
            details: { bytes: reply.bytes, runId: ctx.runId ?? null },
          }).catch(() => undefined);
          return {
            content: `Copied ${reply.bytes} bytes to the clipboard on ${resolved.computer.name}.`,
            data: { machineId: resolved.computer.id, action: "write", bytes: reply.bytes },
          };
        } catch (error) {
          return explainMacError(error, resolved.computer.id, resolved.computer.name);
        }
      },
    },
  ];

  return {
    name: "mac",
    async tools(ctx) {
      if (!hub) return [];
      const keys = await grantedScopeKeys(ctx.db, ctx.orgId, ctx.agentId);
      const granted =
        keys.has(grantKey(null, SANDBOX_SCOPE)) || MAC_TOOLS.some((n) => keys.has(grantKey(null, toolAllowScope(n))));
      if (!granted) return [];
      const macs = await accessibleMacs(ctx);
      return macs.length > 0 ? definitions : [];
    },
  };
}
