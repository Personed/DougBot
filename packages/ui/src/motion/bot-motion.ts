/**
 * Avatar kit 0.3 motion math as pure UI-thread worklets (docs/adr/doug-0083-bot-alive.md,
 * docs/adr/doug-0084-avatar-motion.md).
 *
 * Mirrors the exact timing, breathing, blinking, wandering, thinking, working, asking hop, sleeping breath, and
 * 3.87 s celebration turn of `packages/ui/src/brand/talos-avatares.js` so the phone app (Skia + Reanimated) moves
 * with the same life as the web and Mac apps.
 *
 * Worklet invariants (verified by `apps/mobile/test/worklets-invariants.test.ts` and `ui-thread-guard.test.ts`):
 *  - Helpers are declared strictly before callers (no forward captures).
 *  - No non-literal default parameters.
 *  - Every numeric input and output is sanitized with `Number.isFinite` so `NaN` never reaches Reanimated or Skia.
 */
import type { EstadoDoKit, OlhoDoKit } from "../brand/talos-avatares.js";

/** Numeric code for `EstadoDoKit` so SharedValues carry numbers cleanly on the UI thread. */
export const ESTADO_CODE = {
  ok: 0,
  pensando: 1,
  trabalhando: 2,
  pedindo: 3,
  terminou: 4,
  dormindo: 5,
} as const;

/** Duration of the kit's celebration turn (`DONE_TURN_S` in `talos-avatares.js`). */
export const DONE_TURN_S = 3.87;

export interface BotMotionPose {
  /** Vertical offset in 0..100 kit units (negative lifts up). */
  lift: number;
  /** Roll angle in degrees. */
  roll: number;
  /** Horizontal scale (1 at rest). */
  sx: number;
  /** Vertical scale (1 at rest). */
  sy: number;
  /** Gaze X (-1..1). */
  gazeX: number;
  /** Gaze Y (-1..1). */
  gazeY: number;
  /** Blink closure (0 open .. 1 shut). */
  blink: number;
  /** Left eye squint (0..1). */
  squintL: number;
  /** Right eye squint (0..1). */
  squintR: number;
  /** Happy arc blend (0..1). */
  arc: number;
  /** Sleeping slit blend (0..1). */
  slit: number;
  /** Asking badge pulse (-1..1). */
  pulse: number;
}

export interface BotEyeRect {
  /** 0 = capsule/rect, 1 = happy arc stroke, 2 = sleep slit stroke, 3 = half-moon dome. */
  kind: 0 | 1 | 2 | 3;
  cx: number;
  cy: number;
  w: number;
  h: number;
  r: number;
  /** Rotation in radians (used for Doug's -5° pill). */
  rot: number;
  /** Curve endpoints for arc/slit strokes (`kind` 1 or 2). */
  x0: number;
  y0: number;
  qx: number;
  qy: number;
  x1: number;
  y1: number;
  strokeWidth: number;
}

// ── Helpers first (zero forward captures) ───────────────────────────────────────────────────────────────────────────

export function finiteOr(v: number, fallback: number): number {
  "worklet";
  return Number.isFinite(v) ? v : fallback;
}

export function clampRange(v: number, lo: number, hi: number): number {
  "worklet";
  const x = Number.isFinite(v) ? v : lo;
  return x < lo ? lo : x > hi ? hi : x;
}

export function smooth01(u: number): number {
  "worklet";
  const x = clampRange(u, 0, 1);
  return x * x * (3 - 2 * x);
}

/** Deterministic FNV-1a seed from an agent's id/name (same hash as `hashString` in `talos-avatares.js`). */
export function botSeed(s: string): number {
  "worklet";
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic 0..1 pseudo-random value (`noise` in `talos-avatares.js`). */
export function botNoise(seed: number, n: number): number {
  "worklet";
  let h = ((seed | 0) ^ Math.imul(n | 0, 2654435761)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Natural periodic blinking, occasionally double (`blinkAt` in `talos-avatares.js`). */
export function botBlinkAt(seed: number, t: number): number {
  "worklet";
  if (!Number.isFinite(t)) return 0;
  const slot = Math.floor(t / 4.2);
  let closure = 0;
  for (let idx = 0; idx < 2; idx++) {
    const s = idx === 0 ? slot - 1 : slot;
    const start = s * 4.2 + 0.5 + botNoise(seed, s * 2) * 2.9;
    const u1 = (t - start) / 0.19;
    if (u1 > 0 && u1 < 1) {
      const c1 = Math.sin(Math.PI * u1);
      if (c1 > closure) closure = c1;
    }
    if (botNoise(seed, s * 2 + 1) > 0.8) {
      const u2 = (t - (start + 0.34)) / 0.19;
      if (u2 > 0 && u2 < 1) {
        const c2 = Math.sin(Math.PI * u2);
        if (c2 > closure) closure = c2;
      }
    }
  }
  return closure;
}

/** Smooth gaze wandering at rest (`wanderAt` in `talos-avatares.js`). */
export function botWanderAt(seed: number, t: number): { x: number; y: number } {
  "worklet";
  if (!Number.isFinite(t)) return { x: 0, y: 0 };
  const s = Math.floor(t / 1.9);
  const k0 = s - 1;
  const ax = botNoise(seed, 1000 + k0 * 3) < 0.4 ? 0 : (botNoise(seed, 1001 + k0 * 3) * 2 - 1) * 0.6;
  const ay = botNoise(seed, 1000 + k0 * 3) < 0.4 ? 0 : (botNoise(seed, 1002 + k0 * 3) * 2 - 1) * 0.35;
  const bx = botNoise(seed, 1000 + s * 3) < 0.4 ? 0 : (botNoise(seed, 1001 + s * 3) * 2 - 1) * 0.6;
  const by = botNoise(seed, 1000 + s * 3) < 0.4 ? 0 : (botNoise(seed, 1002 + s * 3) * 2 - 1) * 0.35;
  const e = smooth01((t - s * 1.9) / 0.16);
  return { x: ax + (bx - ax) * e, y: ay + (by - ay) * e };
}

/** Periodic energetic turn accent while working (`workTurn` in `talos-avatares.js`). */
export function botWorkTurn(seed: number, age: number): number {
  "worklet";
  if (!Number.isFinite(age) || age < 0) return -1;
  const first = 1.2 + 1.2 * botNoise(seed, 41);
  if (age < first) return -1;
  const n = Math.floor((age - first) / 7.5);
  for (let idx = 0; idx < 2; idx++) {
    const k = idx === 0 ? n : n - 1;
    if (k < 0) continue;
    const start = first + k * 7.5 + (k ? 1.5 * botNoise(seed, 60 + k) : 0);
    if (age >= start && age < start + 1.5) return age - start;
  }
  return -1;
}

/** Helper converting `EstadoDoKit` string to numeric code. */
export function estadoCodeOf(estado: EstadoDoKit): number {
  "worklet";
  if (estado === "pensando") return 1;
  if (estado === "trabalhando") return 2;
  if (estado === "pedindo") return 3;
  if (estado === "terminou") return 4;
  if (estado === "dormindo") return 5;
  return 0;
}

/** Helper converting `OlhoDoKit | "doug"` string to numeric code. */
export function olhoCodeOf(olho: OlhoDoKit | "doug"): number {
  "worklet";
  if (olho === "largo") return 1;
  if (olho === "ponto") return 2;
  if (olho === "meia") return 3;
  if (olho === "doug") return 4;
  return 0;
}

/**
 * Computes the avatar kit 0.3 pose at `time` seconds for state code `estadoCode` (`ESTADO_CODE`).
 * Pure worklet — runs directly on the UI thread with zero allocations beyond its return record.
 */
export function botPoseAt(
  estadoCode: number,
  seed: number,
  time: number,
  stateAge: number,
  reduced: boolean,
): BotMotionPose {
  "worklet";
  const tau = Math.PI * 2;
  const safeTime = finiteOr(time, 0);
  const safeSeed = finiteOr(seed, 1) | 0;
  const safeAge = Math.max(0, finiteOr(stateAge, safeTime));
  const t = reduced ? 0 : safeTime + botNoise(safeSeed, 7) * 10;

  // Base resting breath (`rest` with pace)
  const restPose = (pace: number): BotMotionPose => {
    const roll = reduced ? 0 : 1.6 * Math.sin((tau * t) / (5.3 * pace) + 2);
    const lift = reduced ? 0 : -0.45 * (1 - Math.cos((tau * t) / (3.4 * pace)));
    const breath = reduced ? 0 : Math.sin((tau * t) / (3.4 * pace) - Math.PI / 2);
    const w = reduced ? { x: 0, y: 0 } : botWanderAt(safeSeed, t);
    return {
      lift,
      roll,
      sx: 1 - 0.008 * breath,
      sy: 1 + 0.012 * breath,
      gazeX: w.x,
      gazeY: w.y,
      blink: reduced ? 0 : botBlinkAt(safeSeed, t),
      squintL: 0,
      squintR: 0,
      arc: 0,
      slit: 0,
      pulse: 0,
    };
  };

  // 1 = pensando
  if (estadoCode === 1) {
    const w41 = reduced ? 0 : Math.sin((tau * t) / 4.1);
    const w56 = reduced ? 0 : Math.sin((tau * t) / 5.6);
    const w31 = reduced ? 0 : Math.sin((tau * t) / 3.1);
    return {
      lift: reduced ? 0 : -0.5 * (1 - Math.cos((tau * t) / 5.2)),
      roll: -5 + 1.4 * w41,
      sx: 1,
      sy: 1,
      gazeX: 0.55 + 0.3 * w56,
      gazeY: -0.8,
      blink: reduced ? 0 : botBlinkAt(safeSeed, t * 0.7),
      squintL: 0.22,
      squintR: 0.32 + 0.1 * w31,
      arc: 0,
      slit: 0,
      pulse: 0,
    };
  }

  // 2 = trabalhando
  if (estadoCode === 2) {
    const beat = reduced ? 0 : Math.sin((tau * t) / 0.7);
    let roll = 3 + 0.6 * beat;
    let lift = reduced ? 0 : -0.3 * (0.5 + 0.5 * beat);
    const sy = 0.99 - 0.008 * beat;
    const sx = 1.005 + 0.005 * beat;
    let gazeX = reduced ? 0.2 : 0.95 * Math.sin((tau * t) / 1.7);
    let gazeY = 0.2;
    const blink = reduced ? 0 : botBlinkAt(safeSeed, t * 1.3);
    const into = reduced ? -1 : botWorkTurn(safeSeed, safeAge);
    if (into >= 0) {
      const e = 6.2 * into;
      const turn = tau * (1 - (1 + e) * Math.exp(-e));
      const swell = Math.sin(turn / 2);
      const fitas = clampRange(into / 0.16, 0, 1) * clampRange((1.5 - into) / 0.5, 0, 1);
      roll += 3 * swell;
      lift -= 1.2 * swell;
      const dartX = clampRange(gazeX * (1 - swell) - 0.85 * Math.sin(turn), -1, 1);
      gazeX = gazeX * (1 - fitas) + dartX * fitas;
      gazeY = 0.2 * (1 - fitas) + (0.2 * (1 - swell) - 0.3 * swell) * fitas;
    }
    return {
      lift,
      roll,
      sx,
      sy,
      gazeX,
      gazeY,
      blink,
      squintL: 0.75,
      squintR: 0.75,
      arc: 0,
      slit: 0,
      pulse: 0,
    };
  }

  // 3 = pedindo
  if (estadoCode === 3) {
    const p = restPose(1.1);
    const f = reduced ? 1 : (((t % 3.4) + 3.4) % 3.4) / 3.4;
    const pulo = f < 0.18 ? Math.sin((Math.PI * f) / 0.18) : 0;
    return {
      lift: p.lift - 2.4 * pulo,
      roll: p.roll,
      sx: p.sx - 0.018 * pulo,
      sy: p.sy + 0.035 * pulo,
      gazeX: 0,
      gazeY: -1,
      blink: p.blink,
      squintL: 0,
      squintR: 0,
      arc: 0,
      slit: 0,
      pulse: reduced ? 0 : Math.sin(safeTime * 4.2),
    };
  }

  // 4 = terminou (happy celebration hop over DONE_TURN_S = 3.87 s)
  if (estadoCode === 4) {
    const p = restPose(1.25);
    const length = 6.2 * (1 + 0.15 * botNoise(safeSeed, 31));
    const cycle = Math.floor(safeAge / length);
    const since = safeAge - cycle * length;
    let lift = p.lift;
    let sy = p.sy;
    let sx = p.sx;
    let roll = p.roll;
    if (!reduced && since < 3.87) {
      const swell = Math.sin((Math.PI * since) / 3.87);
      const way = cycle % 2 ? -1 : 1;
      lift -= 2.6 * swell;
      sy += 0.045 * swell;
      sx -= 0.02 * swell;
      // Playful celebration wobble matching the kit's celebration turn feel in 2D.
      roll += way * 8 * Math.sin((Math.PI * 2 * since) / 3.87) * swell;
    }
    return {
      lift,
      roll,
      sx,
      sy,
      gazeX: p.gazeX,
      gazeY: p.gazeY,
      blink: 0,
      squintL: 0,
      squintR: 0,
      arc: 1,
      slit: 0,
      pulse: 0,
    };
  }

  // 5 = dormindo
  if (estadoCode === 5) {
    const r = reduced ? 0 : Math.sin((tau * t) / 5.6 - Math.PI / 2);
    return {
      lift: 0,
      roll: 2.5,
      sx: 1 - 0.012 * r,
      sy: 1 + 0.02 * r,
      gazeX: 0,
      gazeY: 0,
      blink: 0,
      squintL: 0,
      squintR: 0,
      arc: 0,
      slit: 1,
      pulse: 0,
    };
  }

  // 0 = ok (rest)
  return restPose(1);
}

/**
 * Computes one eye's Skia-ready geometry in the face's local coordinate system (`rosto` space, or Doug head's 120 box).
 * Every returned field is guaranteed finite.
 */
export function botEyeGeometry(
  olhoCode: number,
  baseX: number,
  baseY: number,
  ek: number,
  pose: BotMotionPose,
  side: 0 | 1,
): BotEyeRect {
  "worklet";
  const k = finiteOr(ek, 1);
  const isDoug = olhoCode === 4;
  const mult = isDoug ? 1.1 : k;
  const gx = clampRange(pose.gazeX, -1, 1);
  const gy = clampRange(pose.gazeY, -1, 1);
  const cx = finiteOr(baseX, 60) + gx * 3.4 * mult;
  const cy = finiteOr(baseY, 66) + gy * 2.4 * mult;

  // Happy arc (`terminou`)
  if (pose.arc >= 0.5) {
    if (isDoug) {
      return {
        kind: 1,
        cx,
        cy,
        w: 0,
        h: 0,
        r: 0,
        rot: 0,
        x0: cx - 7.4,
        y0: cy + 4.4,
        qx: cx,
        qy: cy - 10.8,
        x1: cx + 7.4,
        y1: cy + 4.4,
        strokeWidth: 5.8,
      };
    }
    return {
      kind: 1,
      cx,
      cy,
      w: 0,
      h: 0,
      r: 0,
      rot: 0,
      x0: cx - 6 * k,
      y0: cy + 3 * k,
      qx: cx,
      qy: cy - 7 * k,
      x1: cx + 6 * k,
      y1: cy + 3 * k,
      strokeWidth: 4.4 * k,
    };
  }

  // Sleeping slit (`dormindo`)
  if (pose.slit >= 0.5) {
    if (isDoug) {
      return {
        kind: 0,
        cx,
        cy: cy + 1.3,
        w: 18,
        h: 6.8,
        r: 3.4,
        rot: 0,
        x0: 0,
        y0: 0,
        qx: 0,
        qy: 0,
        x1: 0,
        y1: 0,
        strokeWidth: 0,
      };
    }
    return {
      kind: 2,
      cx,
      cy,
      w: 0,
      h: 0,
      r: 0,
      rot: 0,
      x0: cx - 6 * k,
      y0: cy - 1 * k,
      qx: cx,
      qy: cy + 6 * k,
      x1: cx + 6 * k,
      y1: cy - 1 * k,
      strokeWidth: 4 * k,
    };
  }

  // Open / blinking / squinting eye
  const squint = side === 0 ? clampRange(pose.squintL, 0, 1) : clampRange(pose.squintR, 0, 1);
  const blink = clampRange(pose.blink, 0, 1);
  const open = Math.max(0.09, (1 - blink) * (1 - 0.4 * squint));

  // Style parameters matching `ESTILOS` in `talos-avatares.js`
  let baseW = 8;
  let baseH = 14;
  let wClosed = 11;
  let hClosed = 3.6;
  let giroDeg = 0;
  let desce = 0;
  if (olhoCode === 1) {
    // largo
    baseW = 14;
    baseH = 8;
    wClosed = 15;
    hClosed = 3.4;
  } else if (olhoCode === 2) {
    // ponto
    baseW = 10;
    baseH = 10;
    wClosed = 12;
    hClosed = 3.6;
  } else if (olhoCode === 3) {
    // meia
    baseW = 13;
    baseH = 11.1;
    wClosed = 13;
    hClosed = 3.6;
  } else if (olhoCode === 4) {
    // doug
    baseW = 11;
    baseH = 20.8;
    wClosed = 18;
    hClosed = 6.8;
    giroDeg = -5;
    desce = 1.3;
  }

  const full = smooth01((open - 0.72) / 0.28);
  // Half-moon eye (`meia`) when open
  if (olhoCode === 3 && full > 0.5) {
    const r = 7.3 * k;
    return {
      kind: 3,
      cx,
      cy,
      w: r * 2,
      h: r + 3.8 * k,
      r,
      rot: 0,
      x0: cx - r,
      y0: cy - 3.8 * k,
      qx: cx + r,
      qy: cy,
      x1: 0,
      y1: 0,
      strokeWidth: 0,
    };
  }

  const scale = isDoug ? 1 : k;
  const wMix = smooth01(open / 0.5);
  const w = (wClosed + (baseW - wClosed) * wMix) * scale;
  const h = Math.max(hClosed, baseH * open) * scale;
  const r = Math.min(w, h) / 2;
  const dy = desce * Math.min(1, (1 - open) / 0.3);
  const rot = (giroDeg * full * Math.PI) / 180;
  return {
    kind: 0,
    cx,
    cy: cy + dy,
    w,
    h,
    r,
    rot,
    x0: 0,
    y0: 0,
    qx: 0,
    qy: 0,
    x1: 0,
    y1: 0,
    strokeWidth: 0,
  };
}
