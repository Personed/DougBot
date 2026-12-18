import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, WhatsAppAccount, WhatsAppChat, WhatsAppMessage } from "@talos/client";
import { whatsappQueue } from "@talos/client/lib/whatsapp-shown";
import { act, cleanup, within } from "@testing-library/react";
import { atRule, builtCss, declarations, topLevel } from "./built-css";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/**
 * A contact's photo, video and voice message in the web conversation, as WhatsApp Web shows them: the voice message
 * plays from a real player (play, a wave to seek, its length), the photo and the video keep their own shape (a phone's
 * 9:16 stands tall), and the video plays in the bubble with its controls.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

const ACCOUNT_ID = "0193e0a0-0000-7000-8000-00000000a001";
const CHAT_ID = "0193e0a0-0000-7000-8000-00000000c001";

const account: WhatsAppAccount = {
  id: ACCOUNT_ID,
  label: "Comercial",
  status: "connected",
  phone: "5511911112222",
  pushName: "Zim",
  qr: null,
  people: [],
  agentId: null,
  instructions: "",
  agentOn: false,
  agentStyle: { waitSeconds: 8, pace: "natural", messages: 3, quietMinutes: 60 },
  teamDoug: false,
  mine: true,
  manage: true,
  createdAt: "2026-11-20T10:00:00.000Z",
};

const chat: WhatsAppChat = {
  id: CHAT_ID,
  phone: "5511933334444",
  name: "Marina",
  group: false,
  lastAt: "2026-11-21T10:03:00.000Z",
  lastText: "",
  lastKind: "audio",
  lastFromMe: false,
  unread: 0,
  agent: null,
  agentQuietUntil: null,
  agentNote: "",
};

const message = (
  id: string,
  kind: string,
  media: WhatsAppMessage["media"],
  at: string,
  over = {},
): WhatsAppMessage => ({
  id,
  chatId: CHAT_ID,
  fromMe: false,
  senderName: "Marina",
  senderPhone: "5511933334444",
  kind,
  body: "",
  replyToId: null,
  media,
  file: true,
  status: "read",
  sentByUserId: null,
  sentByAgentId: null,
  at,
  ...over,
});

const MESSAGES = [
  message("m-photo", "image", { mimeType: "image/jpeg", fileName: null, seconds: null }, "2026-11-21T10:01:00.000Z"),
  message("m-video", "video", { mimeType: "video/mp4", fileName: null, seconds: 12 }, "2026-11-21T10:02:00.000Z"),
  message("m-voice", "audio", { mimeType: "audio/ogg", fileName: null, seconds: 6 }, "2026-11-21T10:03:00.000Z", {
    wave: [10, 40, 80, 60, 20, 90, 30],
  }),
  // Sent "as a file" (an iPhone's documents): a photo, a video and a PDF.
  message(
    "m-doc-jpg",
    "document",
    { mimeType: "image/jpeg", fileName: "IMG_1.JPG", seconds: null },
    "2026-11-21T10:04:00.000Z",
  ),
  message(
    "m-doc-mov",
    "document",
    { mimeType: "video/quicktime", fileName: "IMG_2.MOV", seconds: null },
    "2026-11-21T10:05:00.000Z",
  ),
  message(
    "m-doc-pdf",
    "document",
    { mimeType: "application/pdf", fileName: "Proposta.pdf", seconds: null },
    "2026-11-21T10:06:00.000Z",
  ),
];

async function go(open: WhatsAppChat = chat, messages = MESSAGES) {
  const api = createFakeApi(seedState());
  const calls: Record<string, (...args: unknown[]) => Promise<unknown>> = {
    overview: async () => ({ on: true, manage: true, accounts: [account] }),
    chats: async () => ({ chats: [open], next: null }),
    messages: async () => ({ chat: open, messages, next: null }),
    stickers: async () => ({ stickers: [] }),
    read: async () => ({}),
  };
  // Anything else the page asks of the number answers quietly.
  (api as { whatsapp?: unknown }).whatsapp = new Proxy(calls, {
    get: (target, key: string) => target[key] ?? (async () => ({})),
  }) as unknown as ApiClient["whatsapp"];
  await renderApp(`/org/${ORG_ID}/whatsapp?account=${ACCOUNT_ID}&chat=${CHAT_ID}`, { api });
  await settle(10);
}

const bubbleOf = (id: string) => document.querySelector<HTMLElement>(`[data-message-id="${id}"], #wa-${id}`);

describe("WhatsApp media in the web conversation", () => {
  test("a voice message plays from a real player: play, a wave to seek along, and its length", async () => {
    await go();
    const voice = document.querySelector<HTMLElement>(".wa-bubble__voice");
    expect(voice).not.toBeNull();
    const player = within(voice as HTMLElement);
    expect(player.getByRole("button", { name: "Ouvir" })).toBeTruthy();
    const seek = player.getByRole("slider", { name: "Posição do áudio" });
    expect(seek.getAttribute("aria-valuemax")).toBe("6");
    expect(voice?.textContent).toContain("0:06");
    // Never the browser's bare <audio controls>, which a shrinking bubble squeezes to a "⋮".
    expect(document.querySelector("audio[controls]")).toBeNull();
  });

  test("the photo and the video are whole, in their own shape; the video plays in the bubble with its controls", async () => {
    await go();
    const photo = [...document.querySelectorAll<HTMLImageElement>(".wa-bubble__pic > img")].find((i) =>
      i.getAttribute("src")?.includes("/messages/m-photo/file"),
    );
    expect(photo).toBeTruthy();
    const video = [...document.querySelectorAll<HTMLVideoElement>("video.wa-bubble__video")].find((v) =>
      v.getAttribute("src")?.includes("/messages/m-video/file"),
    );
    expect(video?.hasAttribute("controls")).toBe(true);
    expect(video?.hasAttribute("playsinline")).toBe(true);
    expect(video?.getAttribute("preload")).toBe("metadata");
    expect(bubbleOf("m-video") ?? video).toBeTruthy();

    // The sheet: no square crop, no fixed 16:9 box, lengths (not a percentage of the shrinking bubble) for the most.
    const css = await builtCss("src/pages/whatsapp.css");
    const pic = declarations(css, ".wa-bubble__pic");
    const media = declarations(css, ".wa-bubble__pic>img");
    const clip = declarations(css, ".wa-bubble__video");
    expect(pic.some(([p]) => p === "aspect-ratio")).toBe(false);
    expect([...media, ...clip].some(([p]) => p === "aspect-ratio")).toBe(false);
    expect(media).toContainEqual(["object-fit", "contain"]);
    expect(media).toContainEqual(["height", "auto"]);
    expect(media).toContainEqual(["max-height", "420px"]);
    expect(media.find(([p]) => p === "max-width")?.[1]).not.toContain("%");
    const voice = declarations(css, ".wa-bubble__voice.ac-voice");
    expect(voice).toContainEqual(["width", "296px"]);
  });

  test("a photo and a video sent as documents show as WhatsApp shows them; a PDF stays a download", async () => {
    await go();
    const pictures = [...document.querySelectorAll<HTMLImageElement>(".wa-bubble__pic > img")].map((i) => i.src);
    expect(pictures.some((src) => src.includes("/messages/m-doc-jpg/file"))).toBe(true);
    const movie = [...document.querySelectorAll<HTMLVideoElement>("video.wa-bubble__video")].find((v) =>
      v.src.includes("/messages/m-doc-mov/file"),
    );
    expect(movie?.hasAttribute("controls")).toBe(true);
    const links = () => [...document.querySelectorAll<HTMLAnchorElement>("a.wa-bubble__file")];
    expect(links().map((a) => a.textContent)).toEqual([expect.stringContaining("Proposta.pdf")]);
    // A video this browser can't play is its download again, never "gone": the file is there.
    act(() => {
      movie?.dispatchEvent(new Event("error"));
    });
    await settle(2);
    expect(
      links().some((a) => a.textContent?.includes("IMG_2.MOV") && a.href.includes("/messages/m-doc-mov/file")),
    ).toBe(true);
  });
});

describe("the column's title", () => {
  test("a long number's name wraps across the column's whole width, the mark and the chevron glyphs of its lines: never cut", async () => {
    const css = await builtCss("src/pages/whatsapp.css");
    const title = declarations(topLevel(css), ".wa-side__number");
    // Rule 4 of ui-polish: as a row the mark held a column of its own and a long name was a sliver beside it, a word
    // a line. A block of words gives every line the column's width.
    expect(title.filter(([p]) => p === "display")).toEqual([["display", "block"]]);
    expect(title).toContainEqual(["width", "fit-content"]);
    expect(title).toContainEqual(["max-width", "100%"]);
    expect(title).toContainEqual(["overflow-wrap", "anywhere"]);
    // No ellipsis and no one-line name at any width: the name says which number this is.
    const name = declarations(css, ".wa-side__number-name");
    expect([...title, ...name].some(([p]) => ["text-overflow", "white-space", "overflow"].includes(p))).toBe(false);
    expect([...title, ...name].some(([p]) => p.endsWith("line-clamp"))).toBe(false);
    // The chevron stands in the name's own end, 8 after its last word, and takes no room in the line: it never starts
    // a line alone, whatever the width.
    expect(declarations(css, "button.wa-side__number > .wa-side__number-name")).toEqual([
      ["padding-inline-end", "calc(var(--space-2) + var(--control-icon-sm))"],
    ]);
    expect(declarations(css, ".wa-side__number > .ac-icon:last-child")).toContainEqual([
      "margin-inline-start",
      "calc(-1 * var(--control-icon-sm))",
    ]);
  });
});

describe("the conversation's header", () => {
  test("its controls sit beside the name only while it fits on one line there, else on a line of their own under it, from its edge", async () => {
    const css = await builtCss("src/pages/whatsapp.css");
    const wide = topLevel(css);
    const head = declarations(wide, ".wa-conv__head");
    expect(head).toContainEqual(["flex-wrap", "wrap"]);
    // The name's block starts from its own one-line width (the build writes `1 1 auto` as `auto`), so a name that
    // doesn't fit beside the controls sends them down and takes the row: never squeezed beside them, never broken
    // letter by letter (a narrow conversation beside the CRM panel).
    const face = declarations(wide, ".wa-conv__face");
    expect(face.filter(([p]) => p === "flex")).toEqual([["flex", "auto"]]);
    expect(face).toContainEqual(["min-width", "0"]);
    // The block grows to the row's end, so the controls need no auto margin: under the name they start at its edge.
    const controls = declarations(wide, ".wa-conv__actions");
    expect(controls).toContainEqual(["flex", "none"]);
    expect(controls).toContainEqual(["max-width", "100%"]);
    expect(controls.some(([p]) => p.startsWith("margin"))).toBe(false);
  });

  test("a long name wraps, on a phone too, its first line on the face's middle with the way back: never cut", async () => {
    const css = await builtCss("src/pages/whatsapp.css");
    const name = [".wa-conv__name", ".wa-conv__face.ac-mediarow>.wa-conv__name"].flatMap((s) => declarations(css, s));
    expect(name).toContainEqual(["overflow-wrap", "anywhere"]);
    // Rule 55 of ui-polish: no ellipsis and no one-line name at any width.
    expect(name.some(([p]) => p === "text-overflow" || p === "white-space" || p === "overflow")).toBe(false);
    // A name alone is the kit's MediaRow at the header's face: the first line of however many on the face's middle.
    expect(declarations(css, ".wa-conv__face.ac-mediarow")).toContainEqual(["--mediarow-face", "var(--conv-face)"]);
    const phone = atRule(css, "@media (max-width: 760px)");
    expect(declarations(phone, ".wa-conv__back")).toContainEqual([
      "margin-block-start",
      "calc((var(--conv-face) - var(--control-h-sm)) / 2)",
    ]);
    expect(declarations(phone, ".wa-conv__back")).toContainEqual(["align-self", "flex-start"]);
    // The way back and the name share the top row whatever the name's length, the controls take the row under them.
    expect(declarations(phone, ".wa-conv__face")).toContainEqual(["flex", "1 1 0"]);
    expect(declarations(phone, ".wa-conv__actions")).toContainEqual(["flex", "100%"]);
  });

  test("a name alone is a MediaRow with its face, a name with its number under it a face line", async () => {
    await go();
    const head = document.querySelector(".wa-conv__head") as HTMLElement;
    // Marina has a name and a number: the name's capitals start at the face's top, the number goes under them.
    const face = head.querySelector(".wa-conv__face") as HTMLElement;
    expect(face.className).toBe("wa-conv__face ac-faceline");
    expect(face.querySelector(".wa-conv__name")?.className).toBe("wa-conv__name ac-captop");
    expect(face.querySelector(".wa-conv__phone")?.textContent).toContain("93333-4444");
    cleanup();

    // A group has its name alone: the face in the MediaRow's face box, the name its head, no line under it.
    await go({ ...chat, group: true, phone: null, name: "Equipe de vendas" });
    const group = document.querySelector(".wa-conv__head .wa-conv__face") as HTMLElement;
    expect(group.className).toBe("wa-conv__face ac-mediarow");
    expect([...group.children].map((c) => c.className)).toEqual([
      "ac-mediarow__face",
      "wa-conv__name ac-mediarow__head",
    ]);
    expect(group.querySelector(".ac-mediarow__face > .ac-avatar")).not.toBeNull();
    expect(group.querySelector(".wa-conv__name")?.textContent).toBe("Equipe de vendas");
    expect(group.querySelector(".wa-conv__phone")).toBeNull();
  });
});

test("the selected number's handovers are separate from unread, missing and revoked data", () => {
  const first = { ...account, needsPersonCount: 0, unreadCount: 8 };
  const second = { ...account, id: "second", needsPersonCount: 3 };
  const overview = { on: true, manage: true, accounts: [first, second] };
  expect(whatsappQueue(overview)).toEqual({ account: account.id, count: 0 });
  expect(whatsappQueue(overview, "second")).toEqual({ account: "second", count: 3 });
  expect(whatsappQueue(overview, "revoked")).toBeNull();
  expect(whatsappQueue({ ...overview, accounts: [account] })).toBeNull();
  expect(whatsappQueue({ ...overview, accounts: [{ ...first, mine: false }] })).toBeNull();
  expect(whatsappQueue({ ...overview, on: false })).toBeNull();
  expect(whatsappQueue(undefined)).toBeNull();
});

test("only the last outgoing message spells out its actual receipt, even with a later reply", async () => {
  const sent = (id: string, status: WhatsAppMessage["status"], at: string) =>
    message(id, "text", null, at, { fromMe: true, body: id, status, file: false });
  await go(chat, [
    message("answer", "text", null, "2026-11-21T10:02:00.000Z", { body: "Obrigado", file: false }),
    sent("second", "delivered", "2026-11-21T10:01:30.000Z"),
    sent("first", "read", "2026-11-21T10:00:30.000Z"),
  ]);
  const labels = document.querySelectorAll(".wa-tick--last");
  expect(labels).toHaveLength(1);
  expect(labels[0]?.textContent).toContain("Entregue");
  expect(labels[0]?.getAttribute("role")).toBe("status");
});
