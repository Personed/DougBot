import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import {
  type ApiClient,
  renderEngineLabel,
  reviewWords,
  smpteCode,
  type VideoReview,
  type VideoReviewNoteInput,
  type VideoTemplateView,
  type VideoTimelineProject,
} from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { noteKindOf } from "@/components/video-review/TimelineStudio";
import { barsOf } from "@/components/video-review/WaveformCanvas";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * The review's timeline (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): an edit's tracks under the
 * monitor, a picked clip in the inspector with "Comentar este clipe" pinned to its stretch, the two-track stand-in when
 * no timeline was kept, and Sony's styles from the review list.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const REVIEW_ID = "31111111-2222-4333-8444-555555555555";
const pt = reviewWords("pt-BR");

const version = (n: number, hasTimeline = true): VideoReview["versions"][number] =>
  ({
    version: n,
    artifactId: `v${n}`,
    note: "",
    light: true,
    pages: [],
    source: false,
    editedBy: null,
    createdAt: "",
    hasTimeline,
  }) as VideoReview["versions"][number];

const review = (over: Partial<VideoReview> = {}): VideoReview => ({
  id: REVIEW_ID,
  medium: "video",
  title: "Reels de lançamento",
  client: "Padaria Exemplo",
  status: "in_review",
  version: 1,
  artifactId: "v1",
  cover: null,
  agent: { id: "agent-1", name: "Sony", handle: "sony" },
  channelId: ENG_ID,
  threadId: null,
  openNotes: 0,
  updatedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  brief: "Reels de 15 s.",
  links: [],
  versions: [version(1)],
  notes: [],
  decidedBy: null,
  decidedAt: null,
  ...over,
});

/** Sony's edit of a 15 s short: footage, lettering, effects, voice, SFX and music. */
const SONY_TIMELINE = {
  version: 1,
  fps: 30,
  durationMs: 15_000,
  resolution: { width: 1080, height: 1920 },
  styleName: "Edit Falando Premium",
  renderEngine: "compositor",
  audioMaster: { integratedLufs: -14, truePeakDbtp: -1.3 },
  tracks: [
    { id: "v3", code: "V3", name: "Letreiros", kind: "text" },
    { id: "v2", code: "V2", name: "Motion", kind: "motion" },
    { id: "v1", code: "V1", name: "Câmera A", kind: "video" },
    { id: "fx", code: "FX", name: "Efeitos", kind: "fx" },
    { id: "a1", code: "A1", name: "Voz", kind: "audio" },
    { id: "a2", code: "A2", name: "SFX", kind: "sfx" },
    { id: "a3", code: "A3", name: "Trilha", kind: "music" },
  ],
  clips: [
    {
      id: "c-foot",
      trackId: "v1",
      label: "Take 3 gancho",
      kind: "footage",
      startMs: 0,
      endMs: 6200,
      cutCheck: { silenceMs: 320, safe: true },
      transitionOut: { type: "whip", durationMs: 240, easing: "whip" },
    },
    {
      id: "c-text",
      trackId: "v3",
      label: "Lettering gancho",
      kind: "lettering",
      startMs: 400,
      endMs: 2800,
      text: { content: "Você está perdendo clientes", font: "Inter Tight", style: "bold", safeZoneOk: true },
    },
    {
      id: "c-fx",
      trackId: "fx",
      label: "Whip pan",
      kind: "adjustment",
      startMs: 5800,
      endMs: 6600,
      speedRamp: {
        points: [
          { offsetMs: 0, speed: 1 },
          { offsetMs: 400, speed: 3.5, easing: "whip" },
          { offsetMs: 800, speed: 0.5, easing: "smooth" },
        ],
      },
      camera: { move: "push in", fromScale: 1, toScale: 1.18, easing: "smooth", motionBlur: true, shutterAngle: 180 },
      effects: [{ name: "Directional blur", category: "blur", params: { amount: 40 } }],
    },
    {
      id: "c-voice",
      trackId: "a1",
      label: "Voz take 3",
      kind: "voice",
      startMs: 0,
      endMs: 6200,
      waveform: [0.1, 0.5, 0.9, 0.4, 0.2, 0.7, 0.3],
      cutCheck: { silenceMs: 320, safe: true },
    },
    {
      id: "c-sfx",
      trackId: "a2",
      label: "Whoosh",
      kind: "sfx",
      startMs: 5800,
      endMs: 6600,
      audio: { gainDb: -6, hitMs: 300, sourceFile: "whoosh-01.wav" },
    },
    {
      id: "c-music",
      trackId: "a3",
      label: "Trilha calma",
      kind: "music",
      startMs: 0,
      endMs: 15_000,
      audio: { duckingDb: -12, lufs: -24 },
    },
  ],
  markers: [{ id: "m1", atMs: 0, label: "Gancho", kind: "hook" }],
} as unknown as VideoTimelineProject;

const TEMPLATES = [
  {
    id: "edit-falando-premium",
    name: "Edit Falando Premium",
    summary: "Câmera virtual suave e cortes cravados na onda.",
    bestFor: "Pessoa falando para a câmera",
    aspect: "9:16",
    durationPreviewSec: 5,
    previewUrl: "/video-templates/edit-falando-premium.webp",
    skillSlug: "edit-falando",
    tags: ["Câmera virtual", "Motion blur", "Waveform"],
  },
  {
    id: "promo-lancamento",
    name: "Promo de Lançamento",
    summary: "Manifesto com texto cinético.",
    bestFor: "Lançamentos",
    aspect: "16:9",
    durationPreviewSec: 5,
    previewUrl: "/video-templates/promo-lancamento.webp",
    skillSlug: "promo",
    tags: ["Speed ramp"],
  },
] as unknown as VideoTemplateView[];

const go = async (r: VideoReview, timeline: VideoTimelineProject | null, path = `?tab=timeline`) => {
  const api = createFakeApi(seedState()) as ApiClient;
  const notes: VideoReviewNoteInput[] = [];
  const decisions: string[] = [];
  api.videoReviews = {
    list: async () => ({ reviews: [r] }),
    get: async () => r,
    videoUrl: () => "",
    pageUrl: () => "",
    source: async () => "",
    saveDesign: async () => r,
    addNote: async (_o, _r, input) => {
      notes.push(input);
      return r.notes[0] as VideoReview["notes"][number];
    },
    addVoiceNote: async () => r.notes[0] as VideoReview["notes"][number],
    deleteNote: async () => {},
    decide: async (_o, _r, input) => {
      decisions.push(input.decision);
      return r;
    },
    timeline: async () => ({ timeline }),
    templates: async () => ({ templates: TEMPLATES }),
  } as ApiClient["videoReviews"];
  await renderApp(`/org/${ORG_ID}/review/${REVIEW_ID}${path}`, { api });
  await settle(12);
  return { main: screen().getByRole("main"), notes, decisions };
};

const tracks = (main: HTMLElement) =>
  [...main.querySelectorAll(".vr-tl-row:not(.vr-tl-row--ruler) .vr-tl-head__code")].map((el) => el.textContent);

test("Sony's timeline shows every track by its code, the edit's facts and the summary", async () => {
  const { main } = await go(review(), SONY_TIMELINE);
  const m = within(main);
  expect(tracks(main)).toEqual(["V3", "V2", "V1", "FX", "A1", "A2", "A3"]);
  expect(m.getByText("1080×1920")).toBeTruthy();
  // In the toolbar and in the summary.
  expect(m.getAllByText("-14.0 LUFS · -1.3 dBTP")).toHaveLength(2);
  expect(m.getByText("Edit Falando Premium")).toBeTruthy();
  expect(m.getByText("Compositor de Motion")).toBeTruthy();
  expect(m.getByText("30 fps")).toBeTruthy();
  expect(m.getByText("00:00:00:00")).toBeTruthy();
  expect(m.getByRole("heading", { name: "Resumo da Timeline" })).toBeTruthy();
  // No stand-in line: the editor's own timeline is here.
  expect(main.querySelector(".vr-tl-banner")).toBeNull();
  // Audio clips carry their waveform, the SFX its hit, the FX its curve.
  expect(main.querySelectorAll(".vr-tl-row[data-kind='audio'] canvas.vr-wave").length).toBe(1);
  expect(main.querySelector(".vr-tl-clip__hit")).toBeTruthy();
  expect(main.querySelector(".vr-tl-row[data-kind='fx'] .vr-curve")).toBeTruthy();
});

test("a picked clip fills the inspector, and its comment is pinned to its stretch and tagged by its track", async () => {
  const { main, notes } = await go(review(), SONY_TIMELINE);
  const m = within(main);
  await act(async () => fireEvent.click(m.getByRole("button", { name: /^A1 · Voz take 3/ })));
  await settle(2);
  const side = within(m.getByRole("complementary", { name: "Inspetor do clipe" }));
  expect(side.getByRole("heading", { name: "Voz take 3" })).toBeTruthy();
  expect(side.getByText("Silêncio 320 ms · Corte limpo")).toBeTruthy();
  // Out and the duration, both 6.2 s at 30 fps.
  expect(side.getAllByText("00:00:06:06")).toHaveLength(2);
  await act(async () => fireEvent.click(side.getByRole("button", { name: "Comentar este clipe" })));
  await settle(2);
  const form = within(side.getByRole("form", { name: "Comentar este clipe" }));
  expect(form.getByText("Som/trilha")).toBeTruthy();
  fireEvent.change(form.getByRole("textbox", { name: "O que muda neste clipe?" }), {
    target: { value: "voz mais alta aqui" },
  });
  await act(async () => fireEvent.click(form.getByRole("button", { name: "Adicionar nota" })));
  await settle(4);
  expect(notes).toEqual([{ version: 1, atMs: 0, endMs: 6200, kind: "sound", body: "voz mais alta aqui" }]);
});

test("the effects clip shows its speed ramp, its camera move with motion blur, and the lettering its safe zone", async () => {
  const { main } = await go(review(), SONY_TIMELINE);
  const m = within(main);
  await act(async () => fireEvent.click(m.getByRole("button", { name: /^FX · Whip pan/ })));
  await settle(2);
  const side = within(m.getByRole("complementary", { name: "Inspetor do clipe" }));
  expect(side.getByRole("heading", { name: "Speed Ramp" })).toBeTruthy();
  expect(side.getByText("3.5×")).toBeTruthy();
  expect(side.getByText("0.5×")).toBeTruthy();
  expect(side.getByText("Motion blur 180°")).toBeTruthy();
  expect(side.getByText("Directional blur")).toBeTruthy();

  await act(async () => fireEvent.click(m.getByRole("button", { name: /^V3 · Lettering gancho/ })));
  await settle(2);
  expect(side.getByText("Você está perdendo clientes")).toBeTruthy();
  expect(side.getByText("Dentro da safe zone")).toBeTruthy();
  await act(async () => fireEvent.click(side.getByRole("button", { name: "Fechar o clipe" })));
  await settle(2);
  expect(m.getByRole("heading", { name: "Resumo da Timeline" })).toBeTruthy();
});

test("a track's switches mute its sound or hide its lane", async () => {
  const { main } = await go(review(), SONY_TIMELINE);
  const m = within(main);
  const mute = m.getByRole("button", { name: "Silenciar A3" });
  await act(async () => fireEvent.click(mute));
  await settle(2);
  expect(m.getByRole("button", { name: "Ouvir A3" }).getAttribute("aria-pressed")).toBe("true");
  await act(async () => fireEvent.click(m.getByRole("button", { name: "Esconder V2" })));
  await settle(2);
  expect(main.querySelector(".vr-tl-row[data-kind='motion']")?.hasAttribute("data-hidden")).toBe(true);
  // The safe zone draws over the monitor on request.
  expect(main.querySelector(".vr-tl-safe")).toBeNull();
  await act(async () => fireEvent.click(m.getByRole("button", { name: "Safe Zone 9:16" })));
  await settle(2);
  expect(main.querySelector(".vr-tl-safe")).toBeTruthy();
});

test("with no timeline kept, the video and its sound stand in as V1 and A1, and one line says why", async () => {
  const { main } = await go(review(), null);
  const m = within(main);
  expect(tracks(main)).toEqual(["V1", "A1"]);
  expect(m.getAllByText("Vídeo principal").length).toBeGreaterThan(0);
  expect(m.getAllByText("Áudio principal").length).toBeGreaterThan(0);
  expect(m.getByText(/Sem timeline detalhada ainda\. Mostrando vídeo e waveform do áudio\./)).toBeTruthy();
  // The sound reads from the file: a canvas, quiet until it is decoded.
  expect(main.querySelector(".vr-tl-row[data-kind='audio'] canvas.vr-wave")).toBeTruthy();
});

test("the detail page switches between Revisão and Timeline", async () => {
  const { main } = await go(review(), SONY_TIMELINE, "");
  const m = within(main);
  const tabs = within(m.getByRole("radiogroup", { name: "Visão" }));
  expect(m.getByRole("button", { name: "Aprovar" })).toBeTruthy();
  expect(main.querySelector(".vr-tl")).toBeNull();
  await act(async () => fireEvent.click(tabs.getByRole("radio", { name: /Timeline/ })));
  await settle(6);
  expect(main.querySelector(".vr-tl")).toBeTruthy();
  expect(main.querySelector(".vr-tab-dot")).toBeTruthy();
  await act(async () => fireEvent.click(tabs.getByRole("radio", { name: "Revisão" })));
  await settle(4);
  expect(main.querySelector(".vr-tl")).toBeNull();
});

test("worst case: a long title, 25 clips on one track and no notes still lays out", async () => {
  const many = {
    ...SONY_TIMELINE,
    clips: Array.from({ length: 25 }, (_, i) => ({
      id: `c${i}`,
      trackId: "v1",
      label: `Corte ${i + 1} com um nome muito longo que nunca cabe inteiro no clipe da timeline`,
      kind: "footage",
      startMs: i * 600,
      endMs: i * 600 + 580,
      cutCheck: { silenceMs: i % 2 ? 80 : 300, safe: i % 2 === 0 },
    })),
    markers: [],
  } as unknown as VideoTimelineProject;
  const title = "Reels de lançamento da coleção de verão com um título enorme que passa de uma linha inteira";
  const { main } = await go(review({ title }), many);
  const m = within(main);
  expect(m.getByRole("heading", { name: title })).toBeTruthy();
  expect(main.querySelectorAll(".vr-tl-row[data-kind='video'] .vr-tl-clip").length).toBe(25);
  expect(main.querySelectorAll(".vr-tl-clip[data-cut='warn']").length).toBe(12);
  expect(m.getByText("Nenhuma nota nesta versão ainda. Escolha um clipe e comente.")).toBeTruthy();
});

test("Sony's styles open from the review list with their previews, shape and techniques", async () => {
  const { main } = await go(review(), SONY_TIMELINE, "");
  cleanup();
  const api = createFakeApi(seedState()) as ApiClient;
  api.videoReviews = {
    ...api.videoReviews,
    list: async () => ({ reviews: [review()] }),
    templates: async () => ({ templates: TEMPLATES }),
  } as ApiClient["videoReviews"];
  expect(main).toBeTruthy();
  await renderApp(`/org/${ORG_ID}/review?view=list`, { api });
  await settle(10);
  const list = within(screen().getByRole("main"));
  await act(async () => fireEvent.click(list.getByRole("button", { name: "Estilos do Sony" })));
  await settle(6);
  const dialog = within(screen().getByRole("dialog", { name: "Estilos de edição do Sony" }));
  expect(dialog.getByText("Edit Falando Premium")).toBeTruthy();
  expect(dialog.getByText("9:16")).toBeTruthy();
  expect(dialog.getByText("16:9")).toBeTruthy();
  expect(dialog.getByText("Motion blur")).toBeTruthy();
  expect(dialog.getByRole("img", { name: "Prévia de Promo de Lançamento" })).toBeTruthy();
  expect(dialog.getByText(/Peça ao @sony em qualquer conversa/)).toBeTruthy();
});

test("the rules behind the screen: SMPTE, the engine's name, a clip's note kind and the waveform's bars", () => {
  expect(smpteCode(6400, 25)).toBe("00:00:06:10");
  expect(smpteCode(3_725_000, 30)).toBe("01:02:05:00");
  expect(renderEngineLabel(pt, "compositor")).toBe("Compositor de Motion");
  // Any engine the list doesn't know reads as the house's compositor, never by its own name.
  expect(renderEngineLabel(pt, "unknown-engine")).toBe("Compositor de Motion");
  expect(renderEngineLabel(pt, "blender")).toBe("Blender");
  expect(renderEngineLabel(pt, undefined)).toBeNull();
  const track = (kind: string) => ({ id: "t", code: "T", name: "T", kind }) as never;
  const clip = (over: object = {}) =>
    ({ id: "c", trackId: "t", label: "c", kind: "footage", startMs: 0, endMs: 1, ...over }) as never;
  expect(noteKindOf(clip(), track("sfx"))).toBe("sound");
  expect(noteKindOf(clip({ kind: "lettering" }), track("text"))).toBe("text");
  expect(noteKindOf(clip(), track("fx"))).toBe("motion");
  expect(noteKindOf(clip({ kind: "broll" }), track("video"))).toBe("broll");
  expect(noteKindOf(clip({ effects: [{ name: "LUT", category: "color" }] }), track("video"))).toBe("color");
  expect(noteKindOf(clip(), track("video"))).toBe("cut");
  // 1 s of envelope at 200 points a second, loud in its second half.
  const envelope = Array.from({ length: 200 }, (_, i) => (i < 100 ? 0.1 : 0.8));
  const bars = barsOf(envelope, 0, 1000, 4);
  expect(bars).toHaveLength(4);
  expect(Math.max(...bars)).toBe(1);
  expect((bars[0] ?? 0) < (bars[3] ?? 0)).toBe(true);
  expect(barsOf(envelope, 2000, 3000, 4)).toEqual([]);
});
