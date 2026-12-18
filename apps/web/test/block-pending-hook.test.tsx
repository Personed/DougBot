import { afterEach, describe, expect, test } from "bun:test";
import {
  type ApiClient,
  ApiProvider,
  type BlockState,
  flushPendingBlock,
  keys,
  type Me,
  useBlockValues,
} from "@talos/client";
import { setupDom } from "@talos/ui/testing/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

setupDom();
afterEach(cleanup);

const me = {
  user: { id: "u1", name: "U", email: "u@example.com", image: null },
  organizations: [],
} as Me;
const blockKey = keys.blockState("o1", "b1", 1);
const pendingKey = keys.blockPending("o1", "b1", 1);
const block = (rev: number, state: Record<string, unknown> = { price: 90 }): BlockState => ({
  id: "b1",
  version: 1,
  state,
  changes: {},
  rev,
});
const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

function setup(offline = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(keys.me, me);
  qc.setQueryData(blockKey, block(1));
  let down = offline;
  const calls: { values: Record<string, unknown>; options?: { clientRequestId?: string } }[] = [];
  const api = {
    artifacts: {
      blockState: async () => qc.getQueryData<BlockState>(blockKey) ?? block(1),
      setBlockState: async (
        _orgId: string,
        _id: string,
        _version: number,
        values: Record<string, unknown>,
        options?: { clientRequestId?: string },
      ) => {
        calls.push({ values, options });
        if (down) throw new TypeError("offline");
        const old = qc.getQueryData<BlockState>(blockKey) ?? block(1);
        return { ...old, state: { ...old.state, ...values }, rev: old.rev + 1 };
      },
    },
  } as unknown as ApiClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <ApiProvider client={api}>{children}</ApiProvider>
    </QueryClientProvider>
  );
  return { qc, api, calls, wrapper, online: () => (down = false) };
}

describe("live block edits not confirmed yet", () => {
  test("an edit is shown at once, batched into one idempotent write, and cleared after the answer", async () => {
    const { qc, calls, wrapper } = setup();
    const view = renderHook(() => useBlockValues("o1", "b1", 1), { wrapper });
    await waitFor(() => expect(view.result.current.loaded).toBe(true));

    await act(async () => view.result.current.set({ price: 100 }));
    expect(view.result.current.state.price).toBe(100);
    expect(qc.getQueryData(pendingKey)).toMatchObject({ owner: "u1", writes: [{ values: { price: 100 } }] });

    await wait(300);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.values).toEqual({ price: 100 });
    expect(calls[0]?.options?.clientRequestId).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(qc.getQueryData(pendingKey)).toEqual({ owner: "u1", writes: [] }));
  });

  test("offline keeps the value on screen and in the cache; the same write goes when the network is back", async () => {
    const { qc, api, calls, wrapper, online } = setup(true);
    const view = renderHook(() => useBlockValues("o1", "b1", 1), { wrapper });
    await waitFor(() => expect(view.result.current.loaded).toBe(true));

    await act(async () => view.result.current.set({ price: 110 }));
    await wait(300);

    expect(calls).toHaveLength(1);
    expect(view.result.current.state.price).toBe(110);
    expect(qc.getQueryData(pendingKey)).toMatchObject({
      owner: "u1",
      writes: [{ values: { price: 110 }, sending: true }],
    });

    online();
    await act(async () => {
      expect(await flushPendingBlock(api, qc, "o1", "b1", 1)).toBe(false);
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.options?.clientRequestId).toBe(calls[0]?.options?.clientRequestId);
    expect(qc.getQueryData(pendingKey)).toEqual({ owner: "u1", writes: [] });
  });

  test("a write restored before the page opens is sent without another edit", async () => {
    const { qc, calls, wrapper } = setup();
    qc.setQueryData(pendingKey, {
      owner: "u1",
      writes: [{ id: "00000000-0000-4000-8000-000000000001", values: { price: 120 }, sending: true }],
    });

    renderHook(() => useBlockValues("o1", "b1", 1), { wrapper });

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      values: { price: 120 },
      options: { clientRequestId: "00000000-0000-4000-8000-000000000001" },
    });
  });
});
