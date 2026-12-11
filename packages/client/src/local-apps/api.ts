import { ApiError, enc, type Requester } from "../api/http";
import type {
  LocalApp,
  LocalAppDocument,
  LocalAppRpcRequest,
  LocalAppRpcResponse,
  SaveLocalAppInput,
  UpdateLocalAppInput,
} from "./types";

const orgPath = (orgId: string) => `/api/app/organizations/${enc(orgId)}/local-apps`;
const appPath = (orgId: string, appId: string) => `${orgPath(orgId)}/${enc(appId)}`;

export interface LocalAppsApi {
  list(orgId: string): Promise<{ apps: LocalApp[] }>;
  get(orgId: string, appId: string): Promise<{ app: LocalApp }>;
  save(orgId: string, input: SaveLocalAppInput): Promise<{ app: LocalApp; created: boolean }>;
  update(orgId: string, appId: string, input: UpdateLocalAppInput): Promise<{ app: LocalApp }>;
  remove(orgId: string, appId: string): Promise<{ removed: true }>;
  restoreStarter(orgId: string, appId: string): Promise<{ app: LocalApp }>;
  document(orgId: string, appId: string, rev?: number): Promise<{ document: LocalAppDocument }>;
  rpc(orgId: string, appId: string, input: LocalAppRpcRequest): Promise<LocalAppRpcResponse>;
}

export function createLocalAppsApi(request: Requester): LocalAppsApi {
  return {
    list: (orgId) => request<{ apps: LocalApp[] }>(orgPath(orgId)),
    get: (orgId, appId) => request<{ app: LocalApp }>(appPath(orgId, appId)),
    save: (orgId, input) => request<{ app: LocalApp; created: boolean }>(orgPath(orgId), { json: input }),
    update: (orgId, appId, input) =>
      request<{ app: LocalApp }>(appPath(orgId, appId), { method: "PATCH", json: input }),
    remove: (orgId, appId) => request<{ removed: true }>(appPath(orgId, appId), { method: "DELETE" }),
    restoreStarter: (orgId, appId) => request<{ app: LocalApp }>(`${appPath(orgId, appId)}/restore`, { json: {} }),
    document: (orgId, appId, rev) =>
      request<{ document: LocalAppDocument }>(`${appPath(orgId, appId)}/document`, {
        query: rev !== undefined ? { rev } : undefined,
      }),
    rpc: async (orgId, appId, input) => {
      try {
        return await request<LocalAppRpcResponse>(`${appPath(orgId, appId)}/rpc`, { json: input });
      } catch (error) {
        if (error instanceof ApiError) {
          return { ok: false, error: { code: error.code, message: error.message } };
        }
        throw error;
      }
    },
  };
}
