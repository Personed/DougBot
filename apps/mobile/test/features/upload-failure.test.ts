import { describe, expect, test } from "bun:test";
import { ApiError } from "@talos/client";
import type { TFunction } from "i18next";
import { uploadFailureDetail } from "../../src/features/chat/upload-failure";

const t = ((key: string) => key) as unknown as TFunction;

describe("why a conversation's file didn't go", () => {
  test("a server's refusal keeps its status and code", () => {
    const said = uploadFailureDetail(t, new ApiError(409, "storage.daily_full", "Today's uploads…"));
    expect(said).toContain("(409 · storage.daily_full)");
  });

  test("the phone's own error says what it was", () => {
    expect(uploadFailureDetail(t, new Error("Unsupported FormDataPart implementation"))).toBe(
      "Error: Unsupported FormDataPart implementation",
    );
  });

  test("nothing to say falls back to the words for an unknown error", () => {
    expect(uploadFailureDetail(t, undefined)).toBe("common.unknownError");
  });
});
