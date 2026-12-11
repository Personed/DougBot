/**
 * A reviewed video's edit as a multi-track timeline (docs/adr/doug-0007-video-review.md), as the server answers it:
 * the same shape the engine checks in `video-timeline.ts` (`parseVideoTimeline`). Times are milliseconds.
 */

export type VideoTimelineTrackKind = "video" | "motion" | "text" | "fx" | "audio" | "sfx" | "music";
export type VideoTimelineClipKind =
  | "footage"
  | "broll"
  | "lettering"
  | "motion"
  | "3d"
  | "adjustment"
  | "voice"
  | "sfx"
  | "music";
export type VideoTimelineEffectCategory =
  | "color"
  | "blur"
  | "transform"
  | "transition"
  | "audio"
  | "3d"
  | "text"
  | "speed";
export type VideoTimelineMarkerKind = "cut" | "hook" | "beat" | "sfx" | "fx" | "note" | "chapter";
export type VideoTimelineEasing = "linear" | "ease" | "smooth" | "whip";
export type VideoTimelineRenderEngine = "modal" | "compositor" | "filmcraft" | "ffmpeg" | "blender" | "local";

export interface VideoTimelineTrack {
  id: string;
  /** The short code on the track's head (`V1`, `A2`). */
  code: string;
  name: string;
  kind: VideoTimelineTrackKind;
  muted?: boolean;
  locked?: boolean;
  hidden?: boolean;
}

export interface VideoTimelineSpeedPoint {
  /** Where in the clip, from its start. */
  offsetMs: number;
  /** 0.05..20. */
  speed: number;
  easing?: VideoTimelineEasing;
}

export interface VideoTimelineEffect {
  id?: string;
  name: string;
  category: VideoTimelineEffectCategory;
  params?: Record<string, string | number | boolean>;
}

export interface VideoTimelineTransition {
  type: string;
  durationMs: number;
  easing?: string;
}

export interface VideoTimelineClip {
  id: string;
  trackId: string;
  label: string;
  kind: VideoTimelineClipKind;
  startMs: number;
  endMs: number;
  sourceInMs?: number;
  sourceOutMs?: number;
  /** Loudness points, each 0..1. */
  waveform?: number[];
  speedRamp?: { points: VideoTimelineSpeedPoint[] };
  camera?: {
    move: string;
    fromScale?: number;
    toScale?: number;
    easing?: string;
    motionBlur?: boolean;
    shutterAngle?: number;
  };
  effects?: VideoTimelineEffect[];
  transitionIn?: VideoTimelineTransition;
  transitionOut?: VideoTimelineTransition;
  text?: { content: string; font?: string; style?: string; safeZoneOk?: boolean };
  audio?: { gainDb?: number; hitMs?: number; duckingDb?: number; lufs?: number; sourceFile?: string };
  /** The cut falls in a silence long enough not to eat a word. */
  cutCheck?: { silenceMs: number; safe: boolean; note?: string };
  notes?: string;
}

export interface VideoTimelineMarker {
  id: string;
  atMs: number;
  endMs?: number;
  label: string;
  kind: VideoTimelineMarkerKind;
}

export interface VideoTimelineProject {
  version: 1;
  /** 12..120. */
  fps: number;
  timebase?: { num: number; den: number };
  durationMs: number;
  resolution?: { width: number; height: number };
  /** The house template it started from, when one. */
  templateId?: string;
  styleName?: string;
  renderEngine?: VideoTimelineRenderEngine;
  audioMaster?: { integratedLufs?: number; truePeakDbtp?: number; speechLufs?: number; musicBedDb?: number };
  tracks: VideoTimelineTrack[];
  clips: VideoTimelineClip[];
  markers?: VideoTimelineMarker[];
}

/** A house template a timeline can start from (`GET …/video-templates`). */
export interface VideoTemplateView {
  id: string;
  name: string;
  summary?: string;
  description: string;
  bestFor?: string;
  aspect?: "9:16" | "16:9" | "1:1";
  durationPreviewSec?: number;
  previewUrl?: string;
  skillSlug?: string;
  tags?: string[];
  styleName?: string;
  renderEngine?: VideoTimelineRenderEngine;
  fps?: number;
  resolution?: { width: number; height: number };
  durationMs?: number;
  /** The template's own timeline, to start a version from. */
  timeline?: VideoTimelineProject;
}
