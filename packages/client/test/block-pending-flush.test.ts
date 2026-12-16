import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "../src/api/http";
import { type ApiClient, type BlockState, flushPendingBlock, keys, type Me } from "../src/index";
import type { PendingBlockWrites } from "../src/lib/block-pending";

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
