import { describe, expect, test } from "bun:test";
import {
  addPendingBlockWrite,
  emptyPendingBlockWrites,
  markPendingBlockWriteSending,
  pendingBlockValues,
  readPendingBlockWrites,
  removePendingBlockWrite,
} from "../src/lib/block-pending";

describe("pending live block writes", () => {
  test("edits merge into the write not sent yet, in order", () => {
    let pending = emptyPendingBlockWrites("u1");
    pending = addPendingBlockWrite(pending, "u1", { price: 90 }, "w1");
    pending = addPendingBlockWrite(pending, "u1", { price: 100, margin: 50 }, "w2");

    expect(pending.writes).toHaveLength(1);
    expect(pending.writes[0]).toEqual({ id: "w1", values: { price: 100, margin: 50 } });
    expect(pendingBlockValues(pending)).toEqual({ price: 100, margin: 50 });
  });

  test("a write already offered to the server is locked; a later edit is the next write", () => {
    let pending = addPendingBlockWrite(emptyPendingBlockWrites("u1"), "u1", { price: 100 }, "w1");
    pending = markPendingBlockWriteSending(pending, "w1");
    pending = addPendingBlockWrite(pending, "u1", { price: 110 }, "w2");

    expect(pending.writes).toEqual([
      { id: "w1", values: { price: 100 }, sending: true },
      { id: "w2", values: { price: 110 } },
    ]);
    expect(pendingBlockValues(pending)).toEqual({ price: 110 });
    expect(removePendingBlockWrite(pending, "w1").writes).toEqual([{ id: "w2", values: { price: 110 } }]);
  });

  test("another person's writes are never merged into mine", () => {
    const pending = addPendingBlockWrite(emptyPendingBlockWrites("u1"), "u1", { price: 100 }, "w1");
    expect(addPendingBlockWrite(pending, "u2", { price: 110 }, "w2")).toBe(pending);
  });

  test("only a complete snapshot shape comes back; corrupt writes drop out", () => {
    expect(
      readPendingBlockWrites({
        owner: "u1",
        writes: [
          { id: "w1", values: { price: 100 }, sending: true },
          { id: "", values: { price: 110 } },
          { id: "w2" },
          { id: "w3", values: [] },
          "bad",
        ],
      }),
    ).toEqual({ owner: "u1", writes: [{ id: "w1", values: { price: 100 }, sending: true }] });
    expect(readPendingBlockWrites(null)).toEqual({ owner: "", writes: [] });
  });
});
