import { describe, expect, test } from "bun:test";
import { ptBR, resources } from "@talos/i18n";
import i18next from "i18next";
import { latestText, previewBody, searchHitText } from "../src/lib/message-body";

// A list's line of a wait says its date in the reader's language, as the chat does, never "renova Saturday às 7:26 AM".

const reader = async (lng: "pt-BR" | "en") => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng, resources: { "pt-BR": { translation: ptBR }, en: resources.en }, initAsync: false });
  return i18n.t;
};

const inThreeDays = new Date(Date.now() + 3 * 86_400_000).toISOString();
const weekday = (lng: string) =>
  new Intl.DateTimeFormat(lng, { weekday: "long" }).format(new Date(inThreeDays)).replace(/-feira$/, "");
const meta = { bodyCode: "provider_wait_daily_quota_key", bodyParams: { until: inThreeDays, provider: "Gemini" } };
const BODY = "This key's daily quota at Gemini is used up.";

describe("a quota wait's line in a list", () => {
  for (const [lng, other] of [
    ["pt-BR", "en"],
    ["en", "pt-BR"],
  ] as const) {
    test(`${lng}: the day is said in ${lng}`, async () => {
      const t = await reader(lng);
      for (const line of [
        previewBody(t, BODY, meta),
        latestText(t, { text: BODY, meta }) ?? "",
        searchHitText(t, { snippet: BODY, meta }),
      ]) {
        expect(line).toContain(weekday(lng));
        expect(line).not.toContain(weekday(other));
        if (lng === "pt-BR") expect(line).not.toMatch(/\b(AM|PM)\b/);
      }
    });
  }
});
