import type { BlockPart, BlockSpec, VideoTemplateAspect } from "@talos/ui/blocks/spec";
import type { ArtifactContent, ArtifactDeps } from "./artifacts";
import { createConversationArtifact } from "./artifacts";
import type { ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import { personCardPlace } from "./works";

/**
 * The editing styles an agent offers before it edits a video: each one a skill of the house's editors, with a moving
 * preview the web app serves from `apps/web/public/video-templates/` (made by `scripts/generate-video-templates.py`).
 * The agent shows them as a live block (ADR 0113) and the person's pick comes back as their own message.
 */

export type VideoTemplateLocale = "pt" | "en";

interface Localized {
  name: string;
  summary: string;
  bestFor: string;
}

export interface VideoTemplate {
  id: string;
  pt: Localized;
  en: Localized;
  aspect: VideoTemplateAspect;
  durationPreviewSec: number;
  previewUrl: string;
  /** The editing skill that makes it. */
  skillSlug: string;
  tags: readonly string[];
  techniques: {
    speedRamp: boolean;
    smooth: boolean;
    cameraMove: boolean;
    lettering: boolean;
    motionBlur: boolean;
    waveformCut: boolean;
  };
  defaults: { fps: number; resolution: string; targetLufs: number; truePeakDbtp: number };
}

const VERTICAL = { fps: 30, resolution: "1080x1920", targetLufs: -14, truePeakDbtp: -1 } as const;
const WIDE = { fps: 30, resolution: "1920x1080", targetLufs: -14, truePeakDbtp: -1 } as const;
const preview = (id: string) => `/video-templates/${id}.webp`;

export const VIDEO_TEMPLATES: readonly VideoTemplate[] = [
  {
    id: "edit-falando-premium",
    pt: {
      name: "Edit Falando Premium",
      summary: "Câmera virtual suave, lettering do começo ao fim e cortes cravados na onda.",
      bestFor: "Pessoa falando para a câmera, entrevistas e conteúdo de autoridade",
    },
    en: {
      name: "Premium Talking Head",
      summary: "Smooth virtual camera, lettering from start to end and cuts set on the waveform.",
      bestFor: "Someone talking to camera, interviews and authority content",
    },
    aspect: "9:16",
    durationPreviewSec: 5,
    previewUrl: preview("edit-falando-premium"),
    skillSlug: "edit-falando",
    tags: ["Câmera virtual", "Lettering", "Motion blur", "Waveform"],
    techniques: {
      speedRamp: false,
      smooth: true,
      cameraMove: true,
      lettering: true,
      motionBlur: true,
      waveformCut: true,
    },
    defaults: VERTICAL,
  },
  {
    id: "corte-live-viral",
    pt: {
      name: "Cortes de Live e Podcast",
      summary: "Os melhores trechos com gancho forte, legenda palavra a palavra e zoom no ritmo.",
      bestFor: "Lives, podcasts e entrevistas longas que viram shorts",
    },
    en: {
      name: "Live & Podcast Cuts",
      summary: "The best stretches with a strong hook, word by word captions and zooms on the beat.",
      bestFor: "Lives, podcasts and long interviews turned into shorts",
    },
    aspect: "9:16",
    durationPreviewSec: 5,
    previewUrl: preview("corte-live-viral"),
    skillSlug: "cortes-de-live",
    tags: ["Corte por onda", "Gancho", "Zoom dinâmico", "SFX"],
    techniques: {
      speedRamp: false,
      smooth: false,
      cameraMove: true,
      lettering: true,
      motionBlur: false,
      waveformCut: true,
    },
    defaults: VERTICAL,
  },
  {
    id: "edicao-3d-cinema",
    pt: {
      name: "Edição Premium 3D",
      summary: "Objetos 3D de vidro atrás da pessoa, câmera 3D e tipografia de cinema.",
      bestFor: "Anúncios, VSLs e vídeos de lançamento que precisam parecer caros",
    },
    en: {
      name: "3D Cinema Motion",
      summary: "Glass 3D objects behind the speaker, a 3D camera and cinema type.",
      bestFor: "Ads, VSLs and launch videos that must look expensive",
    },
    aspect: "9:16",
    durationPreviewSec: 5,
    previewUrl: preview("edicao-3d-cinema"),
    skillSlug: "edicao-premium-3d",
    tags: ["Objetos 3D", "Câmera 3D", "Motion blur", "Modal GPU"],
    techniques: {
      speedRamp: true,
      smooth: true,
      cameraMove: true,
      lettering: true,
      motionBlur: true,
      waveformCut: false,
    },
    defaults: VERTICAL,
  },
  {
    id: "tela-dividida-motion",
    pt: {
      name: "Tela Dividida Motion",
      summary: "Gráficos animados em cima e a pessoa embaixo, com o recorte passando da emenda.",
      bestFor: "Explicações com dados, aulas curtas e comparações",
    },
    en: {
      name: "Split Screen Motion",
      summary: "Motion graphics on top and the speaker below, the cut-out crossing the seam.",
      bestFor: "Explainers with data, short lessons and comparisons",
    },
    aspect: "9:16",
    durationPreviewSec: 5,
    previewUrl: preview("tela-dividida-motion"),
    skillSlug: "tela-dividida",
    tags: ["Tela dividida", "Recorte", "Motion gráfico", "Legenda"],
    techniques: {
      speedRamp: false,
      smooth: true,
      cameraMove: false,
      lettering: true,
      motionBlur: false,
      waveformCut: true,
    },
    defaults: VERTICAL,
  },
  {
    id: "motion-kinetic-type",
    pt: {
      name: "Motion Kinetic Type",
      summary: "Tipografia cinética palavra a palavra, cortes claro e escuro e speed ramp.",
      bestFor: "Manifestos, aberturas e explicações sem pessoa na tela",
    },
    en: {
      name: "Kinetic Type Motion",
      summary: "Word by word kinetic type, light and dark cuts and speed ramps.",
      bestFor: "Manifestos, openers and explainers with nobody on screen",
    },
    aspect: "16:9",
    durationPreviewSec: 5,
    previewUrl: preview("motion-kinetic-type"),
    skillSlug: "motion-premium-kinetic-type",
    tags: ["Kinetic type", "Speed ramp", "Smooth", "Motion blur"],
    techniques: {
      speedRamp: true,
      smooth: true,
      cameraMove: true,
      lettering: true,
      motionBlur: true,
      waveformCut: false,
    },
    defaults: WIDE,
  },
  {
    id: "editorial-papel",
    pt: {
      name: "Editorial Papel e Anotações",
      summary: "Textura de papel, recortes de foto e anotações à mão que se desenham na tela.",
      bestFor: "Histórias, notícias e conteúdo educativo com cara de revista",
    },
    en: {
      name: "Paper Editorial Motion",
      summary: "Paper texture, photo cut-outs and hand drawn notes that draw themselves.",
      bestFor: "Stories, news and educational content with a magazine feel",
    },
    aspect: "9:16",
    durationPreviewSec: 5,
    previewUrl: preview("editorial-papel"),
    skillSlug: "motion-editorial-papel",
    tags: ["Textura papel", "Recortes", "Anotação à mão", "Ritmo"],
    techniques: {
      speedRamp: false,
      smooth: true,
      cameraMove: true,
      lettering: true,
      motionBlur: false,
      waveformCut: false,
    },
    defaults: VERTICAL,
  },
  {
    id: "promo-lancamento",
    pt: {
      name: "Filme de Lançamento",
      summary: "A interface real em perspectiva, varreduras de luz e speed ramp de cinema.",
      bestFor: "Lançamento de produto, app ou recurso novo",
    },
    en: {
      name: "Product Launch Film",
      summary: "The real interface in perspective, light sweeps and cinema speed ramps.",
      bestFor: "Launching a product, an app or a new feature",
    },
    aspect: "16:9",
    durationPreviewSec: 5,
    previewUrl: preview("promo-lancamento"),
    skillSlug: "filme-de-lancamento",
    tags: ["Speed ramp", "Interface real", "Cinema", "Sound design"],
    techniques: {
      speedRamp: true,
      smooth: true,
      cameraMove: true,
      lettering: true,
      motionBlur: true,
      waveformCut: false,
    },
    defaults: WIDE,
  },
  {
    id: "depoimento-historia",
    pt: {
      name: "Depoimento e Documentário",
      summary: "Duas câmeras, cortes em J, cor de filme e um arco do começo ao fim.",
      bestFor: "Depoimentos de clientes, histórias e documentários curtos",
    },
    en: {
      name: "Testimonial & Doc",
      summary: "Two cameras, J-cuts, film color and an arc from start to end.",
      bestFor: "Client testimonials, stories and short documentaries",
    },
    aspect: "16:9",
    durationPreviewSec: 5,
    previewUrl: preview("depoimento-historia"),
    skillSlug: "depoimento-em-shorts",
    tags: ["Multi-câmera", "J-cut", "LUT", "Arco narrativo"],
    techniques: {
      speedRamp: false,
      smooth: true,
      cameraMove: false,
      lettering: true,
      motionBlur: false,
      waveformCut: true,
    },
    defaults: WIDE,
  },
];

export interface VideoTemplateView {
  id: string;
  name: string;
  summary: string;
  bestFor: string;
  aspect: VideoTemplateAspect;
  durationPreviewSec: number;
  previewUrl: string;
  skillSlug: string;
  tags: string[];
}

const localeOf = (locale: string | undefined): VideoTemplateLocale =>
  locale?.toLowerCase().startsWith("en") ? "en" : "pt";

const viewOf = (t: VideoTemplate, locale: VideoTemplateLocale): VideoTemplateView => ({
  id: t.id,
  ...t[locale],
  aspect: t.aspect,
  durationPreviewSec: t.durationPreviewSec,
  previewUrl: t.previewUrl,
  skillSlug: t.skillSlug,
  tags: [...t.tags],
});

/** Every style in one language: Portuguese unless English is asked for. */
export function listVideoTemplates(locale?: string): VideoTemplateView[] {
  const lang = localeOf(locale);
  return VIDEO_TEMPLATES.map((t) => viewOf(t, lang));
}

export const PRESENT_VIDEO_TEMPLATES_TOOL = "present_video_templates";

const TITLE: Record<VideoTemplateLocale, string> = { pt: "Estilos de edição", en: "Editing styles" };
const PROMPT: Record<VideoTemplateLocale, string> = {
  pt: "Escolha um estilo para o seu vídeo.",
  en: "Pick a style for your video.",
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The block a card of styles is: what the person reads, the styles and the agent's pick. */
export function videoTemplatesSpec(input: {
  templateIds?: readonly string[];
  recommended?: string;
  prompt?: string;
  allowReference?: boolean;
  locale?: string;
}): BlockSpec {
  const lang = localeOf(input.locale);
  const known = new Map(VIDEO_TEMPLATES.map((t) => [t.id, t]));
  const asked = (input.templateIds ?? []).filter((id, i, all) => all.indexOf(id) === i);
  const unknown = asked.filter((id) => !known.has(id));
  if (unknown.length > 0)
    throw new Error(`unknown template_ids: ${unknown.join(", ")} (known: ${[...known.keys()].join(", ")})`);
  const chosen = asked.length > 0 ? asked.map((id) => known.get(id) as VideoTemplate) : [...VIDEO_TEMPLATES];
  if (input.recommended && !chosen.some((t) => t.id === input.recommended))
    throw new Error(`recommended must be one of the templates shown: ${chosen.map((t) => t.id).join(", ")}`);
  const part: Extract<BlockPart, { type: "video_templates" }> = {
    type: "video_templates",
    prompt: input.prompt?.trim() || PROMPT[lang],
    ...(input.recommended ? { recommended: input.recommended } : {}),
    ...(input.allowReference === false ? { allowReference: false } : {}),
    items: chosen.map((t) => ({
      id: t.id,
      name: t[lang].name,
      summary: t[lang].summary,
      aspect: t.aspect,
      previewUrl: t.previewUrl,
      tags: [...t.tags],
    })),
  };
  return { parts: [part] };
}

const failed = (error: unknown): ToolOutput => ({
  content: `Failed: ${error instanceof Error ? error.message : String(error)}`,
  isError: true,
});

/**
 * `present_video_templates`: the styles as a live block under the agent's reply, the same way `show_block` puts one
 * there (`data.artifact`). No scope, like `show_block`: it only speaks in the agent's own conversation. Without the
 * artifacts' deps (a surface with no Drive) it offers nothing.
 */
export function createVideoTemplateToolSource(deps: ArtifactDeps | null): ToolSource {
  const ids = VIDEO_TEMPLATES.map((t) => t.id);
  const present: ToolDefinition = {
    name: PRESENT_VIDEO_TEMPLATES_TOOL,
    description:
      "Show the editing styles a video can be made in, as cards with a moving preview each, so the person picks one before you edit. Use it when someone sends a video or asks for an edit and hasn't named a style. Their pick, or that they'll send a reference video, reaches you as their next message: end your turn after it.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        template_ids: {
          type: "array",
          items: { type: "string", enum: ids },
          minItems: 1,
          maxItems: ids.length,
          description: "Which styles to show, in order. Leave out to show every one.",
        },
        recommended: { type: "string", enum: ids, description: "The style you recommend for this video" },
        prompt: {
          type: "string",
          maxLength: 400,
          description: "One short line over the cards, in the person's language",
        },
        allow_reference: {
          type: "boolean",
          description: "Offer to send a reference video instead (default true)",
        },
        locale: { type: "string", enum: ["pt", "en"], description: "The person's language (default pt)" },
      },
      additionalProperties: false,
    },
    describe: () => ({ title: "Show editing styles" }),
    async execute(input, ctx) {
      if (!deps) return failed(new Error("styles can't be shown here"));
      try {
        const lang = localeOf(str(input.locale));
        const spec = videoTemplatesSpec({
          templateIds: Array.isArray(input.template_ids) ? input.template_ids.map(String) : undefined,
          recommended: str(input.recommended) || undefined,
          prompt: str(input.prompt) || undefined,
          allowReference: input.allow_reference !== false,
          locale: lang,
        });
        const place = await personCardPlace(deps.db, ctx);
        const actor = {
          type: "agent" as const,
          agentId: ctx.agentId,
          channelId: place.channelId,
          threadId: place.threadId,
          runId: ctx.runId,
        };
        const content: Extract<ArtifactContent, { kind: "block" }> = { kind: "block", spec };
        const a = await createConversationArtifact(deps, actor, ctx.orgId, { title: TITLE[lang], content });
        return {
          content: `Showing the editing styles under your reply (block_id ${a.id}). It appears there by itself: write one short line around it, don't list the styles again, and end your turn. The person's pick reaches you as their next message.`,
          data: { artifact: { id: a.id, version: a.version, title: a.title } },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };
  return { name: "video-templates", tools: async () => (deps ? [present] : []) };
}
