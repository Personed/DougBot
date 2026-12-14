/** The coding CLIs whose own MCP servers a computer lists (docs/adr/doug-0152-cli-mcps.md). */
export type CliMcpEngineId = "claude" | "codex" | "opencode";
export type CliMcpSourceId = "claude_ai" | "plugin" | "user" | "project";
export type CliMcpStatusId = "connected" | "needs_auth" | "failed" | "unchecked" | "disabled";
export type CliMcpTransportId = "stdio" | "http" | "sse";
export type CliMcpDiffFieldId =
  | "transport"
  | "command"
  | "args"
  | "url"
  | "url_query"
  | "env_keys"
  | "env_values"
  | "header_keys"
  | "header_values"
  | "disabled_in_file";
export type CliMcpDiffGroupId = "A" | "B" | "C";

export interface CliMcpServerView {
  id: string;
  name: string;
  source: CliMcpSourceId;
  transport: CliMcpTransportId;
  /** The command or address, with no secret in it. */
  target: string;
  status: CliMcpStatusId;
  error?: string;
  plugin?: string;
  authCommand?: string;
  manageUrl?: string;
  removable?: boolean;
}

export interface CliMcpEngineView {
  engine: CliMcpEngineId;
  installed: boolean;
  configPath?: string;
  servers: CliMcpServerView[];
  checkedAt?: string;
}

export interface CliMcpEngineConfigSummaryView {
  transport: CliMcpTransportId;
  target: string;
  envKeys: string[];
  headerKeys: string[];
  disabledInFile?: boolean;
  valueGroup?: Record<string, CliMcpDiffGroupId>;
}

export interface CliMcpDivergenceView {
  name: string;
  engines: CliMcpEngineId[];
  fields: CliMcpDiffFieldId[];
  byEngine: Partial<Record<CliMcpEngineId, CliMcpEngineConfigSummaryView>>;
  diffEnvKeys?: string[];
  diffHeaderKeys?: string[];
}

export interface CliMcpSnapshotView {
  supported: boolean;
  unsupportedReason?: "system_mode";
  platform?: string;
  engines: CliMcpEngineView[];
  divergences?: CliMcpDivergenceView[];
  at: string;
}

/** Why the list may be the last one kept. */
export type MachineMcpsState = "ready" | "outdated" | "offline" | "system_mode" | "error";

export type CliMcpDisabled = Partial<Record<CliMcpEngineId, string[]>>;

export interface MachineMcpsView {
  machine: { id: string; name: string; os: string; kind: string; online: boolean; pairedByMe: boolean };
  state: MachineMcpsState;
  snapshot: CliMcpSnapshotView | null;
  disabled: CliMcpDisabled;
  can: { turnOff: boolean; turnOn: boolean; write: boolean };
}

export interface AddCliMcpInput {
  name: string;
  engines: CliMcpEngineId[];
  transport: CliMcpTransportId;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface CliMcpWriteView {
  results: { engine: CliMcpEngineId; ok: boolean; error?: string }[];
  snapshot?: CliMcpSnapshotView;
}

export interface SyncCliMcpInput {
  name: string;
  fromEngine: CliMcpEngineId;
  toEngines: CliMcpEngineId[];
}
