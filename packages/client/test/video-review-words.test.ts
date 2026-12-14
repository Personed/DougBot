import { describe, expect, test } from "bun:test";
import { ApiError } from "../src/api/http";
import { reviewLinksIn, reviewWords, timecode, voiceFailure } from "../src/video-reviews/words";

const ORG = "0198a4b2-1111-7aaa-8bbb-123456789abc";
const R1 = "00148f70-2e9f-4ee2-a508-14b26906c861";
const R2 = "0198a4b2-2222-7aaa-8bbb-123456789abc";

describe("video review words", () => {
  test("a message's review links, each once, in order", () => {
    const body = `Pronto! https://talos.app/org/${ORG}/review/${R1} e a outra (https://talos.app/org/${ORG}/review/${R2}). De novo: https://talos.app/org/${ORG}/review/${R1}`;
    expect(reviewLinksIn(body)).toEqual([
      { orgId: ORG, reviewId: R1 },
      { orgId: ORG, reviewId: R2 },
    ]);
    expect(reviewLinksIn(`https://talos.app/org/${ORG}/review`)).toEqual([]);
    expect(reviewLinksIn(`https://talos.app/org/${ORG}/review/${R1}x`)).toEqual([]);
  });

  test("Portuguese for any pt, English otherwise", () => {
    expect(reviewWords("pt-BR").open).toBe("Revisar");
    expect(reviewWords("es").open).toBe("Review");
    expect(timecode(83_400)).toBe("1:23.4");
  });

  test("a refused voice note says why, in each language, and leaves other failures alone", () => {
    const refused = (code: string) => new ApiError(422, code, "x");
    const pt = reviewWords("pt-BR");
    expect(voiceFailure(pt, refused("video_review.no_words"))).toBe(pt.voiceNoWords);
    expect(voiceFailure(pt, refused("video_review.empty_note"))).toBe(pt.voiceEmpty);
    expect(voiceFailure(pt, refused("video_review.too_large"))).toBe(pt.voiceTooLong);
    expect(voiceFailure(reviewWords("en"), refused("video_review.no_speech"))).toBe(reviewWords("en").voiceOff);
    expect(pt.voiceNoWords).not.toBe(pt.failed);
    expect(voiceFailure(pt, refused("validation.failed"))).toBeNull();
    expect(voiceFailure(pt, new Error("net"))).toBeNull();
    expect(voiceFailure(pt, null)).toBeNull();
  });
});
