/*
 * Memória's constellation (docs/adr/doug-0055-redesign-vidro.md): each agent with what it learned, drawn smooth on
 * glass. Pure, for the web and the phone. Every position and every name's box is decided here, so no two names ever
 * overlap and none is cut at the edge: a name that finds no free place is left out of the sky (its memory still shows
 * on hover and in the lists).
 */
import type { Memory } from "../api/types";

/** How many memories the sky draws (the most used). */
export const SKY_MEMORIES = 60;
/** How many memories get a name on the sky besides the one picked (the most used that fit). */
export const SKY_NAMED = 6;
const DAY = 86_400_000;

export interface SkyAgent {
  id: string;
  /** The name as shown (already in display case). */
  name: string;
  x: number;
  y: number;
  count: number;
}

export interface SkyStar {
  id: string;
  agentId: string;
  x: number;
  y: number;
  /** The dot's radius, from how often it is used. */
  r: number;
  /** Used in the last day: lit in the brand's green. */
  recent: boolean;
  uses: number;
}

export interface SkyLabel {
  /** The memory's id, or `agent:<id>` for an agent's name. */
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MemorySky {
  /** The sky's height: the one given, or what a narrow sky's rows need. */
  height: number;
  agents: SkyAgent[];
  stars: SkyStar[];
  labels: SkyLabel[];
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Room kept from the sky's edges. */
const EDGE = 12;
/** Below this width the clusters go in two columns. */
export const SKY_NARROW = 560;
/** An agent's face: its radius, and the room its name takes under it. */
export const SKY_FACE = 18;
const NAME_GAP = 6;
const LABEL_H = 22;
const AGENT_LABEL_H = 18;
/** An agent's name is Space Grotesk 700 at 12 px: about 7 px a letter at most. */
const AGENT_CHAR = 7;
/** The first ring of memories: past the face and the name under it. */
const FIRST_RING = SKY_FACE + NAME_GAP + AGENT_LABEL_H + 12;

/** A name's box width at the sky's 12 px (Inter), measured close enough to never overlap: about 6.2 px a letter at most. */
export const labelWidth = (text: string, perChar = 6.2, pad = 18) => Math.ceil(text.length * perChar + pad);

const overlaps = (a: Box, b: Box, gap = 4) =>
  a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

const inside = (b: Box, width: number, height: number) =>
  b.x >= EDGE && b.y >= EDGE && b.x + b.width <= width - EDGE && b.y + b.height <= height - EDGE;

/** One line, shortened with an ellipsis. */
export const skyText = (text: string, max = 30) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

/** The memories the sky draws: live ones of known agents, the most used first. */
export function skyMemories(memories: Memory[], agentIds: ReadonlySet<string>): Memory[] {
  return memories
    .filter((m) => !m.archived && agentIds.has(m.agentId))
    .sort((a, b) => b.uses - a.uses || a.id.localeCompare(b.id))
    .slice(0, SKY_MEMORIES);
}

/**
 * Lays the sky out in a `width` × `height` box: the agents on an ellipse (one alone in the middle), each agent's
 * memories in rings around it, then the names, each placed where it touches nothing (agents' names first, then the
 * picked memory's, then the most used), or left out.
 */
export function memorySky(
  memories: Memory[],
  agents: readonly { id: string; name: string }[],
  options: { width: number; height: number; now?: number; picked?: string | null; text: (m: Memory) => string },
): MemorySky {
  const { width, now = Date.now(), picked = null } = options;
  let height = options.height;
  const known = new Map(agents.map((a) => [a.id, a]));
  const shown = skyMemories(memories, new Set(known.keys()));
  const byAgent = new Map<string, Memory[]>();
  for (const m of shown) byAgent.set(m.agentId, [...(byAgent.get(m.agentId) ?? []), m]);
  // The agent with the most memories first: it takes the top of the ellipse.
  const order = [...byAgent.keys()].sort(
    (a, b) => (byAgent.get(b)?.length ?? 0) - (byAgent.get(a)?.length ?? 0) || a.localeCompare(b),
  );
  const n = order.length;
  // Narrow (the phone's width): the clusters in a grid of two columns, the sky as tall as its rows need. Wide: on an
  // ellipse, in the height given.
  const narrow = width < SKY_NARROW && n > 1;
  const cols = narrow ? 2 : 1;
  const cellW = width / cols;
  const gridReach = Math.max(FIRST_RING, Math.min(120, cellW / 2 - EDGE - 6));
  const cellH = Math.round(gridReach * 2 + EDGE * 2 + 12);
  const rows = Math.ceil(n / cols);
  if (narrow) height = rows * cellH;
  const cx = width / 2;
  const cy = height / 2;
  const rx = n <= 1 ? 0 : Math.max(0, width / 2 - 120);
  const ry = n <= 1 ? 0 : Math.max(0, height / 2 - 70);
  const sky: MemorySky = { height, agents: [], stars: [], labels: [] };
  // How far an agent's memories may spread: half the way to its nearest neighbour, at most 120.
  const step = n > 1 ? (2 * Math.PI) / n : 0;
  const neighbour = n > 1 ? Math.hypot(rx * Math.sin(step / 2) * 2, ry * Math.sin(step / 2) * 2) / 2 : 110;
  const reach = narrow ? gridReach : Math.max(FIRST_RING, Math.min(120, neighbour - 14, height / 2 - EDGE - 8));
  const maxUses = Math.max(1, ...shown.map((m) => m.uses));
  order.forEach((agentId, i) => {
    const angle = -Math.PI / 2 + i * step;
    // A last row with one cluster sits in the middle.
    const row = Math.floor(i / cols);
    const alone = row === rows - 1 && n % cols === 1;
    const ax = narrow
      ? Math.round(alone ? width / 2 : cellW * ((i % cols) + 0.5))
      : Math.round(cx + rx * Math.cos(angle));
    const ay = narrow ? Math.round(cellH * (row + 0.5)) : Math.round(cy + ry * Math.sin(angle));
    const list = byAgent.get(agentId) ?? [];
    const nameWidth = labelWidth(known.get(agentId)?.name ?? "", AGENT_CHAR, 4);
    sky.agents.push({ id: agentId, name: known.get(agentId)?.name ?? "", x: ax, y: ay, count: list.length });
    // Rings 26 px apart from FIRST_RING out (clear of the face and its name), as many on each as its length holds at
    // 22 px a dot.
    let ring = 0;
    let placed = 0;
    while (placed < list.length) {
      const radius = Math.min(reach, FIRST_RING + ring * 26);
      const fits = Math.max(6, Math.floor(((ring === 0 ? 1.6 : 2) * Math.PI * radius) / 22));
      const here = list.slice(placed, placed + fits);
      // The first ring leaves the room under the face free for the agent's name; the others go all round.
      const gap = ring === 0 ? Math.asin(Math.min(1, (nameWidth / 2 + 10) / radius)) : 0;
      here.forEach((m, k) => {
        // Each ring turned half a step from the last, so the dots don't line up.
        const a =
          ring === 0
            ? Math.PI / 2 + gap + ((k + 0.5) / here.length) * (2 * Math.PI - 2 * gap)
            : -Math.PI / 2 + ((k + (ring % 2) * 0.5) / here.length) * 2 * Math.PI + i * 0.37;
        sky.stars.push({
          id: m.id,
          agentId,
          x: Math.round(Math.min(width - EDGE - 4, Math.max(EDGE + 4, ax + radius * Math.cos(a)))),
          y: Math.round(Math.min(height - EDGE - 4, Math.max(EDGE + 4, ay + radius * Math.sin(a)))),
          r: 2.5 + Math.round((m.uses / maxUses) * 3 * 2) / 2,
          recent: m.lastUsedAt !== null && now - new Date(m.lastUsedAt).getTime() < DAY,
          uses: m.uses,
        });
      });
      placed += here.length;
      ring += 1;
    }
  });

  // What a name may not cover: the faces and the dots.
  const taken: Box[] = [
    ...sky.agents.map((a) => ({ x: a.x - SKY_FACE, y: a.y - SKY_FACE, width: SKY_FACE * 2, height: SKY_FACE * 2 })),
    ...sky.stars.map((s) => ({ x: s.x - s.r, y: s.y - s.r, width: s.r * 2, height: s.r * 2 })),
  ];
  const put = (id: string, text: string, box: Box) => {
    taken.push(box);
    sky.labels.push({ id, text, ...box });
  };
  const free = (box: Box) => inside(box, width, height) && !taken.some((t) => overlaps(box, t));

  // Agents' names under their face, else over it.
  for (const a of sky.agents) {
    const w = labelWidth(a.name, AGENT_CHAR, 4);
    const under = { x: Math.round(a.x - w / 2), y: a.y + SKY_FACE + NAME_GAP, width: w, height: AGENT_LABEL_H };
    const over = { ...under, y: a.y - SKY_FACE - NAME_GAP - AGENT_LABEL_H };
    const box = [under, over].find(free);
    if (box) put(`agent:${a.id}`, a.name, box);
  }

  // Memories' names beside their dot: right, left, over, under; the picked one first, then the most used.
  const byId = new Map(shown.map((m) => [m.id, m]));
  const candidates = [
    ...(picked && byId.has(picked) ? [picked] : []),
    ...sky.stars
      .filter((s) => s.id !== picked)
      .sort((a, b) => b.uses - a.uses)
      .map((s) => s.id),
  ];
  let named = 0;
  for (const id of candidates) {
    if (named >= SKY_NAMED + (picked ? 1 : 0)) break;
    const star = sky.stars.find((s) => s.id === id);
    const memory = byId.get(id);
    if (!star || !memory) continue;
    const text = skyText(options.text(memory));
    const w = labelWidth(text);
    const gap = star.r + 6;
    const places: Box[] = [
      { x: star.x + gap, y: star.y - LABEL_H / 2, width: w, height: LABEL_H },
      { x: star.x - gap - w, y: star.y - LABEL_H / 2, width: w, height: LABEL_H },
      { x: star.x - w / 2, y: star.y - gap - LABEL_H, width: w, height: LABEL_H },
      { x: star.x - w / 2, y: star.y + gap, width: w, height: LABEL_H },
      // The picked one looks further out when its side is full: its name always shows if the sky has room for it.
      ...(id === picked
        ? [16, 32, 48, 64].flatMap((d) => [
            { x: star.x + gap + d, y: star.y - LABEL_H / 2, width: w, height: LABEL_H },
            { x: star.x - gap - w - d, y: star.y - LABEL_H / 2, width: w, height: LABEL_H },
            { x: star.x - w / 2, y: star.y - gap - LABEL_H - d, width: w, height: LABEL_H },
            { x: star.x - w / 2, y: star.y + gap + d, width: w, height: LABEL_H },
            { x: star.x + gap, y: star.y - LABEL_H / 2 - d, width: w, height: LABEL_H },
            { x: star.x + gap, y: star.y - LABEL_H / 2 + d, width: w, height: LABEL_H },
            { x: star.x - gap - w, y: star.y - LABEL_H / 2 - d, width: w, height: LABEL_H },
            { x: star.x - gap - w, y: star.y - LABEL_H / 2 + d, width: w, height: LABEL_H },
          ])
        : []),
    ].map((b) => ({ ...b, x: Math.round(b.x), y: Math.round(b.y) }));
    const box = places.find(free);
    if (box) {
      put(id, text, box);
      named += 1;
    }
  }
  return sky;
}

/** Whether any two boxes overlap (the sky's own check, for tests). */
export const anyOverlap = (boxes: readonly Box[]) =>
  boxes.some((a, i) => boxes.slice(i + 1).some((b) => overlaps(a, b, 0)));

/** The memories a search finds: the words in the line, the text or the agent's name. */
export function findMemories(memories: Memory[], q: string, nameOf: (agentId: string) => string): Memory[] {
  const words = q.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return memories.filter((m) => {
    if (m.archived) return false;
    const hay = `${m.summary ?? ""} ${m.text} ${nameOf(m.agentId)}`.toLocaleLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
