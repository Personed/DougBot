import { Icon } from "@talos/ui";

const PALETTE = [
  { bg: "rgba(32, 165, 108, 0.14)", fg: "#1b8a5a", ring: "rgba(32, 165, 108, 0.28)" },
  { bg: "rgba(49, 130, 206, 0.14)", fg: "#2b6cb0", ring: "rgba(49, 130, 206, 0.28)" },
  { bg: "rgba(217, 119, 6, 0.14)", fg: "#b45309", ring: "rgba(217, 119, 6, 0.28)" },
  { bg: "rgba(139, 92, 246, 0.14)", fg: "#6d28d9", ring: "rgba(139, 92, 246, 0.28)" },
  { bg: "rgba(225, 29, 72, 0.14)", fg: "#be123c", ring: "rgba(225, 29, 72, 0.28)" },
  { bg: "rgba(13, 148, 136, 0.14)", fg: "#0f766e", ring: "rgba(13, 148, 136, 0.28)" },
] as const;

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
}

/** Deterministic squircle emblem for a Mini-App card or window header. */
export function LocalAppMark({
  appId,
  name,
  starter,
  size = 36,
}: {
  appId: string;
  name: string;
  starter?: boolean;
  size?: number;
}) {
  const tone = PALETTE[hashString(appId || name) % PALETTE.length] ?? PALETTE[0];
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "";
  return (
    <span
      className="la-mark"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        background: tone.bg,
        color: tone.fg,
        borderColor: tone.ring,
        fontSize: Math.max(12, Math.round(size * 0.44)),
      }}
    >
      {starter ? <Icon name="sparkle" size={size >= 36 ? 18 : 14} /> : initial || <Icon name="layers" size={16} />}
    </span>
  );
}
