import {
  type ApiClient,
  ApiError,
  type LocalApp,
  type LocalAppDocument,
  type LocalAppRpcRequest,
  type LocalAppRpcResponse,
} from "@talos/client";
import { clone, type MockContext, MockNotFoundError } from "./context";

export interface FakeLocalAppEntry {
  app: LocalApp;
  versions: Record<number, { html: string; uses: string[]; sourceVersion: number | null; createdAt: string }>;
  state: Record<string, unknown>;
}

export interface FakeLocalApps {
  client: ApiClient["localApps"];
  entries: Map<string, FakeLocalAppEntry>;
  removedStarters: Set<string>;
  onRpc?: (
    orgId: string,
    appId: string,
    input: LocalAppRpcRequest,
  ) => Promise<LocalAppRpcResponse> | LocalAppRpcResponse;
}

const STARTERS: Array<{ id: string; name: string; html: string }> = [
  { id: "la_starter_ledger__", name: "Ledger", html: "<!doctype html><h1>Ledger Starter</h1>" },
  { id: "la_starter_cohorts_", name: "Cohort Studio", html: "<!doctype html><h1>Cohorts Starter</h1>" },
  { id: "la_starter_fleet___", name: "Fleet Telemetry", html: "<!doctype html><h1>Fleet Starter</h1>" },
  { id: "la_starter_bigtable", name: "BigTable", html: "<!doctype html><h1>BigTable Starter</h1>" },
];

export function createFakeLocalApps(
  ctx: MockContext,
  record: (method: string, ...args: unknown[]) => void,
  artifacts: ApiClient["artifacts"],
): FakeLocalApps {
  const entries = new Map<string, FakeLocalAppEntry>();
  const removedStarters = new Set<string>();
  let seq = 1;

  const ensureStarters = () => {
    const iso = ctx.now().toISOString();
    for (const s of STARTERS) {
      if (removedStarters.has(s.id) || entries.has(s.id)) continue;
      entries.set(s.id, {
        app: {
          id: s.id,
          name: s.name,
          icon: null,
          sample: true,
          artifactId: null,
          channelId: null,
          threadId: null,
          agentId: null,
          agentName: null,
          ownerUserId: null,
          latestRev: 1,
          activeRev: 1,
          pinnedRev: null,
          versions: [{ rev: 1, sourceVersion: null, uses: [], createdAt: iso }],
          uses: [],
          chatExists: false,
          sourceExists: false,
          canChange: true,
          createdAt: iso,
          updatedAt: iso,
        },
        versions: { 1: { html: s.html, uses: [], sourceVersion: null, createdAt: iso } },
        state: {},
      });
    }
  };

  const getEntry = (appId: string): FakeLocalAppEntry => {
    ensureStarters();
    const found = entries.get(appId);
    if (!found) throw new MockNotFoundError("Mini-app not found");
    return found;
  };

  const fake: FakeLocalApps = {
    entries,
    removedStarters,
    client: {
      list: async (orgId) => {
        record("localApps.list", orgId);
        ensureStarters();
        const apps = [...entries.values()].map((e) => clone(e.app));
        return { apps };
      },
      get: async (orgId, appId) => {
        record("localApps.get", orgId, appId);
        return { app: clone(getEntry(appId).app) };
      },
      save: async (orgId, input) => {
        record("localApps.save", orgId, input);
        ensureStarters();
        const existing = [...entries.values()].find((e) => e.app.artifactId === input.artifactId);
        if (existing) return { app: clone(existing.app), created: false };
        const art = await artifacts.get(orgId, input.artifactId);
        const html =
          art.content.kind === "html"
            ? art.content.html
            : art.content.kind === "block" && art.content.html
              ? art.content.html
              : "";
        if (!html.trim()) {
          throw new ApiError(400, "local_app.not_html", "Only HTML pages and blocks can be saved as mini-apps");
        }
        const suffix = String(seq++).padStart(16, "0");
        const id = `la_${suffix}`;
        const iso = ctx.now().toISOString();
        const uses = "uses" in art.content && Array.isArray(art.content.uses) ? art.content.uses : ["state"];
        const [me, orgAgents] = await Promise.all([ctx.lookup.me(), ctx.lookup.agents(orgId)]);
        const agentName =
          art.createdBy.type === "agent" ? (orgAgents.find((a) => a.id === art.createdBy.id)?.name ?? null) : null;
        const app: LocalApp = {
          id,
          name: (input.name ?? art.title) || "Mini-app",
          icon: null,
          sample: false,
          artifactId: art.id,
          channelId: art.channelId,
          threadId: art.threadId,
          agentId: art.createdBy.type === "agent" ? art.createdBy.id : null,
          agentName,
          ownerUserId: me?.user.id ?? null,
          latestRev: 1,
          activeRev: 1,
          pinnedRev: null,
          versions: [{ rev: 1, sourceVersion: art.version, uses, createdAt: iso }],
          uses,
          chatExists: Boolean(art.channelId),
          sourceExists: true,
          canChange: true,
          createdAt: iso,
          updatedAt: iso,
        };
        entries.set(id, {
          app,
          versions: { 1: { html, uses, sourceVersion: art.version, createdAt: iso } },
          state: {},
        });
        return { app: clone(app), created: true };
      },
      update: async (orgId, appId, input) => {
        record("localApps.update", orgId, appId, input);
        const entry = getEntry(appId);
        if (input.name !== undefined) entry.app.name = input.name.trim() || entry.app.name;
        if (input.pinnedRev !== undefined) {
          entry.app.pinnedRev = input.pinnedRev;
          entry.app.activeRev = input.pinnedRev ?? entry.app.latestRev;
          entry.app.uses = entry.versions[entry.app.activeRev]?.uses ?? [];
        }
        entry.app.updatedAt = new Date().toISOString();
        return { app: clone(entry.app) };
      },
      remove: async (orgId, appId) => {
        record("localApps.remove", orgId, appId);
        const entry = getEntry(appId);
        entries.delete(appId);
        if (entry.app.sample) removedStarters.add(appId);
        return { removed: true };
      },
      restoreStarter: async (orgId, appId) => {
        record("localApps.restoreStarter", orgId, appId);
        removedStarters.delete(appId);
        ensureStarters();
        return { app: clone(getEntry(appId).app) };
      },
      document: async (orgId, appId, rev) => {
        record("localApps.document", orgId, appId, rev);
        const entry = getEntry(appId);
        const targetRev = rev ?? entry.app.activeRev;
        const ver = entry.versions[targetRev];
        if (!ver) throw new MockNotFoundError("Version not found");
        const doc: LocalAppDocument = {
          app: clone(entry.app),
          rev: targetRev,
          html: ver.html,
          uses: [...ver.uses],
          can: {
            state: !entry.app.sample,
            connectors: !entry.app.sample && ver.uses.some((u) => u !== "state"),
          },
        };
        return { document: doc };
      },
      rpc: async (orgId, appId, input) => {
        record("localApps.rpc", orgId, appId, input);
        if (fake.onRpc) return fake.onRpc(orgId, appId, input);
        const entry = getEntry(appId);
        if (entry.app.sample) {
          return { ok: false, error: { code: "forbidden", message: "Starter sample apps cannot run RPC" } };
        }
        const params = input.params ?? {};
        if (input.method === "talos/state/get") {
          return { ok: true, result: { value: entry.state[String(params.key ?? "")] ?? null } };
        }
        if (input.method === "talos/state/set") {
          entry.state[String(params.key ?? "")] = params.value;
          return { ok: true, result: { key: String(params.key ?? ""), saved: true } };
        }
        if (input.method === "talos/state/keys") {
          return { ok: true, result: { keys: Object.keys(entry.state).sort() } };
        }
        return { ok: false, error: { code: "unknown_method", message: `Unknown method ${input.method}` } };
      },
    },
  };
  return fake;
}
