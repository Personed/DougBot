/**
 * Opt-in Android QA only. The installed APK is unchanged: this adds a single editable block
 * to the screen harness's fictional Doug conversation, with an observable in-memory ACK.
 */
import type { BlockState } from "@talos/client";
import type { BlockSpec } from "@talos/ui/blocks/spec";
import { DM_DOUG, ME, ME_ID, ORG } from "./fixtures";
import { id } from "./kit";

const BLOCK_ID = id(975);
const TITLE = "QA Android Offline";
const LABEL = "QA Android Switch";
const ORG_ROUTE = `/api/app/organizations/${ORG}`;
const BLOCK_ROUTE = `${ORG_ROUTE}/blocks/${BLOCK_ID}/state`;
const spec = {
  parts: [{ type: "switch", name: "prepared", label: LABEL, value: false }],
} satisfies BlockSpec;
const agent = { type: "agent" as const, id: "a-doug" };

export function createAndroidOfflineFixture() {
  const createdAt = new Date().toISOString();
  const events: { requestId: string; prepared: boolean }[] = [];
  const acknowledgements = new Map<string, BlockState>();
  let socketOpens = 0;
  let state: BlockState = { id: BLOCK_ID, version: 1, state: { prepared: false }, changes: {}, rev: 1 };

  const answer = async (req: Request, path: string): Promise<Response | undefined> => {
    if (req.method === "GET") {
      if (path === "/_qa/android-offline")
        return Response.json({
          channelId: DM_DOUG,
          label: LABEL,
          rev: state.rev,
          prepared: state.state.prepared,
          events,
          socketOpens,
        });
      if (path === `${ORG_ROUTE}/channels/${DM_DOUG}/messages`)
        return Response.json({
          messages: [
            {
              id: id(976),
              channelId: DM_DOUG,
              threadId: null,
              author: agent,
              body: "Registro sintético para a validação offline.",
              mentionedAgentIds: [],
              agentRunId: null,
              meta: { artifacts: [{ id: BLOCK_ID, version: 1, title: TITLE, kind: "block" }] },
              createdAt,
            },
          ],
        });
      if (path === `${ORG_ROUTE}/artifacts/${BLOCK_ID}`)
        return Response.json({
          id: BLOCK_ID,
          kind: "block",
          title: TITLE,
          version: 1,
          shownVersion: 1,
          channelId: DM_DOUG,
          threadId: null,
          createdBy: agent,
          updatedBy: agent,
          createdAt,
          updatedAt: createdAt,
          canEdit: true,
          untrusted: false,
          inDrive: false,
          audience: { kind: "dm", with: agent },
          content: { kind: "block", spec },
        });
      if (path === BLOCK_ROUTE) return Response.json(state);
    }
    if (req.method !== "PUT" || path !== BLOCK_ROUTE) return;

    const body: { version?: unknown; clientRequestId?: unknown; values?: { prepared?: unknown } } | null = await req
      .json()
      .catch(() => null);
    const requestId = body?.clientRequestId;
    const prepared = body?.values?.prepared;
    if (body?.version !== 1 || typeof requestId !== "string" || !requestId || typeof prepared !== "boolean") {
      return Response.json(
        { error: { code: "fixture_write", message: "Expected switch value and request id." } },
        { status: 400 },
      );
    }
    events.push({ requestId, prepared });
    const prior = acknowledgements.get(requestId);
    if (prior) return Response.json(prior);

    state = {
      ...state,
      state: { prepared },
      changes: { prepared: { by: ME_ID, name: ME.user.name, at: new Date().toISOString() } },
      rev: state.rev + 1,
    };
    acknowledgements.set(requestId, state);
    return Response.json(state);
  };
  return {
    answer,
    websocketOpened() {
      socketOpens += 1;
    },
  };
}
