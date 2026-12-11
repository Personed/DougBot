export interface LocalAppVersionSummary {
  rev: number;
  sourceVersion: number | null;
  uses: string[];
  createdAt: string;
}

export interface LocalApp {
  id: string;
  name: string;
  icon: string | null;
  sample: boolean;
  artifactId: string | null;
  channelId: string | null;
  threadId: string | null;
  agentId: string | null;
  agentName: string | null;
  ownerUserId: string | null;
  latestRev: number;
  activeRev: number;
  pinnedRev: number | null;
  versions: LocalAppVersionSummary[];
  uses: string[];
  chatExists: boolean;
  sourceExists: boolean;
  canChange: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LocalAppDocument {
  app: LocalApp;
  rev: number;
  html: string;
  uses: string[];
  can: {
    state: boolean;
    connectors: boolean;
  };
}

export interface SaveLocalAppInput {
  artifactId: string;
  name?: string;
}

export interface UpdateLocalAppInput {
  name?: string;
  pinnedRev?: number | null;
}

export interface LocalAppRpcRequest {
  method: string;
  params?: Record<string, unknown>;
  engaged?: boolean;
}

export type LocalAppRpcResponse =
  | { ok: true; result: unknown }
  | { ok: false; error: { code: string; message: string } };
