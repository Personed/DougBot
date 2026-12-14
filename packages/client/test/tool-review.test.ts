import { expect, test } from "bun:test";
import { resources } from "@talos/i18n";
import i18next, { type TFunction } from "i18next";
import { toolName } from "../src/lib/tool-review";

const tFor = (lng: string) => {
  const instance = i18next.createInstance();
  void instance.init({ lng, fallbackLng: "en", resources, initAsync: false });
  return instance.t.bind(instance) as TFunction;
};

test("a tool's name in the language's word order: the verb last in ja and ko", () => {
  const parts = { verb: "get", words: ["campaign", "budget"] };
  expect(toolName(tFor("en"), parts, "campaign_budget_get")).toBe("Get campaign budget");
  expect(toolName(tFor("pt-BR"), parts, "campaign_budget_get")).toBe("Ver orçamento da campanha");
  expect(toolName(tFor("ja"), parts, "campaign_budget_get")).toBe("キャンペーンの 予算 取得");
  expect(toolName(tFor("ko"), parts, "campaign_budget_get")).toBe("캠페인 예산 조회");
});

test("an app among a tool's words is where it happens, said as the language says it, never one of its nouns", () => {
  const post = { verb: "post", words: ["instagram"] };
  // It read "Publicar instagram" (the owner's prints of 4 December 2026).
  expect(toolName(tFor("pt-BR"), post, "instagram_post")).toBe("Publicar no Instagram");
  expect(toolName(tFor("en"), post, "instagram_post")).toBe("Post on Instagram");
  expect(toolName(tFor("ja"), post, "instagram_post")).toBe("Instagramで投稿");
  // The rest of the words keep their own order; an app of two words is one name.
  expect(toolName(tFor("pt-BR"), { verb: "publish", words: ["instagram", "media"] }, "INSTAGRAM_PUBLISH_MEDIA")).toBe(
    "Publicar mídia no Instagram",
  );
  expect(toolName(tFor("pt-BR"), { verb: "list", words: ["google", "drive", "file"] }, "google_drive_list_file")).toBe(
    "Listar arquivos no Google Drive",
  );
  // Without an app among them, nothing changes.
  expect(toolName(tFor("pt-BR"), { verb: "send", words: ["message"] }, "send_message")).toBe("Enviar mensagem");
});
