import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "../src/api/http";
import { type ApiClient, type BlockState, createSnapshot, flushPendingBlock, keys, type Me } from "../src/index";
import { addPendingBlockWrite, type PendingBlockWrites } from "../src/lib/block-pending";

const me = {
  user: { id: "u1", name: "U", email: "u@example.com", image: null },
  organizations: [],
} as Me;
const block = (rev: number, state: Record<string, unknown> = {}): BlockState => ({
  id: "b1",
  version: 1,
  state,
  changes: {},
  rev,
});
const pendingKey = keys.blockPending("o1", "b1", 1);

function cache(pending: PendingBlockWrites) {
  const qc = new QueryClient();
  qc.setQueryData(keys.me, me);
  qc.setQueryData(pendingKey, pending);
  return qc;
}

function apiFor(
  run: (
    values: Record<string, unknown>,
    options?: { expectedRev?: number; clientRequestId?: string },
  ) => Promise<BlockState>,
) {
  const calls: { values: Record<string, unknown>; options?: { expectedRev?: number; clientRequestId?: string } }[] = [];
  const api = {
    artifacts: {
      setBlockState: async (
        _orgId: string,
        _id: string,
        _version: number,
        values: Record<string, unknown>,
        options?: { expectedRev?: number; clientRequestId?: string },
      ) => {
        calls.push({ values, options });
        return run(values, options);
      },
    },
  } as unknown as ApiClient;
  return { api, calls };
}

describe("flushPendingBlock", () => {
  test("sends a restored write with its clientRequestId and takes it out only after the answer", async () => {
    const qc = cache({ owner: "u1", writes: [{ id: "req-1", values: { price: 100 }, sending: true }] });
    const { api, calls } = apiFor(async () => block(2, { price: 100 }));

    expect(await flushPendingBlock(api, qc, "o1", "b1", 1)).toBe(false);

    expect(calls).toEqual([{ values: { price: 100 }, options: { clientRequestId: "req-1" } }]);
    expect(qc.getQueryData(pendingKey)).toEqual({ owner: "u1", writes: [] });
    expect(qc.getQueryData<BlockState>(keys.blockState("o1", "b1", 1))).toEqual(block(2, { price: 100 }));
  });

  test("a network failure keeps the same write and the retry reuses its clientRequestId", async () => {
    const qc = cache({ owner: "u1", writes: [{ id: "req-1", values: { price: 100 } }] });
    let offline = true;
    const { api, calls } = apiFor(async () => {
      if (offline) throw new TypeError("offline");
      return block(2, { price: 100 });
    });

    expect(await flushPendingBlock(api, qc, "o1", "b1", 1)).toBe(true);
    expect(qc.getQueryData(pendingKey)).toEqual({
      owner: "u1",
      writes: [{ id: "req-1", values: { price: 100 }, sending: true }],
    });

    offline = false;
    expect(await flushPendingBlock(api, qc, "o1", "b1", 1)).toBe(false);
    expect(calls.map((c) => c.options)).toEqual([{ clientRequestId: "req-1" }, { clientRequestId: "req-1" }]);
    expect(qc.getQueryData(pendingKey)).toEqual({ owner: "u1", writes: [] });
  });

  test("reopens after an acknowledged-but-unanswered edit and replays it once before the next edit", async () => {
    const qc = cache({ owner: "u1", writes: [{ id: "req-1", values: { price: 100 } }] });
    let saved: string | null = null;
    const store = {
      read: async () => saved,
      write: async (value: string) => {
        saved = value;
      },
      remove: async () => {
        saved = null;
      },
    };
    const snapshot = createSnapshot(qc, store, { saveAfterMs: 60_000 });
    const stop = snapshot.start();
    const receipts = new Map<string, BlockState>();
    let server = block(1);
    const { api, calls } = apiFor(async (values, options) => {
      const id = options?.clientRequestId ?? "";
      const receipt = receipts.get(id);
      if (receipt) return receipt;
      server = block(server.rev + 1, { ...server.state, ...values });
      receipts.set(id, server);
      if (id === "req-1") throw new TypeError("response lost after commit");
      return server;
    });
    try {
      expect(await flushPendingBlock(api, qc, "o1", "b1", 1)).toBe(true);
      qc.setQueryData<PendingBlockWrites>(
        pendingKey,
        (pending) => pending && addPendingBlockWrite(pending, "u1", { price: 110, count: 2 }, "req-2"),
      );

      // No visibility/background event and no explicit flush of the chat snapshot.
      const restarted = new QueryClient();
      const restored = createSnapshot(restarted, store);
      expect(await restored.restore()).toBe(true);
      expect(await flushPendingBlock(api, restarted, "o1", "b1", 1)).toBe(false);
      expect(calls.map((c) => [c.options?.clientRequestId, c.values])).toEqual([
        ["req-1", { price: 100 }],
        ["req-1", { price: 100 }],
        ["req-2", { price: 110, count: 2 }],
      ]);
      expect([...receipts.keys()]).toEqual(["req-1", "req-2"]);
      expect(server).toEqual(block(3, { price: 110, count: 2 }));
    } finally {
      stop();
      await snapshot.wipe();
    }
  });

  test("the server's refusal drops the write instead of retrying forever", async () => {
    const qc = cache({ owner: "u1", writes: [{ id: "req-1", values: { price: 100 }, sending: true }] });
    const { api } = apiFor(async () => {
      throw new ApiError(403, "forbidden", "Forbidden");
    });

    expect(await flushPendingBlock(api, qc, "o1", "b1", 1)).toBe(false);
    expect(qc.getQueryData(pendingKey)).toEqual({ owner: "u1", writes: [] });
  });

  test("writes go in order: a locked one first, then the edit made while it was away", async () => {
    const qc = cache({
      owner: "u1",
      writes: [
        { id: "req-1", values: { price: 100 }, sending: true },
        { id: "req-2", values: { price: 110 } },
      ],
    });
    const { api, calls } = apiFor(async (values) => block(2 + calls.length, values));

    expect(await flushPendingBlock(api, qc, "o1", "b1", 1)).toBe(false);
    expect(calls).toEqual([
      { values: { price: 100 }, options: { clientRequestId: "req-1" } },
      { values: { price: 110 }, options: { clientRequestId: "req-2" } },
    ]);
    expect(qc.getQueryData(pendingKey)).toEqual({ owner: "u1", writes: [] });
  });

  test("another account's write is not sent as me", async () => {
    const qc = cache({ owner: "u2", writes: [{ id: "req-1", values: { price: 100 }, sending: true }] });
    const { api, calls } = apiFor(async () => block(2));

    expect(await flushPendingBlock(api, qc, "o1", "b1", 1)).toBe(true);
    expect(calls).toEqual([]);
  });
});
