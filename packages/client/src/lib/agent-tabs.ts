/** Pure agent route tab, section, brain-screen constants and URL search validation (zero heavy imports). */

export const AGENT_TABS = [
  "overview",
  "instructions",
  "access",
  "memory",
  "files",
  "usage",
  "activity",
  "settings",
  "advanced",
] as const;
export type AgentTab = (typeof AGENT_TABS)[number];
export const isAgentTab = (v: unknown): v is AgentTab => AGENT_TABS.includes(v as AgentTab);

/** Configurações' sections, in order: "Quem pode editar" after "Quem pode falar" (ADR 0085 addendum of 2026-11-17). */
export const AGENT_SECTIONS = [
  "identity",
  "brain",
  "budget",
  "owner",
  "audience",
  "editors",
  "channels",
  "computer",
  "danger",
] as const;
export const EXTRA_AGENT_SECTIONS = ["ronda", "brakes", "twins", "media", "marketplace", "fallback"] as const;
export const ALL_AGENT_SECTIONS = [...AGENT_SECTIONS, ...EXTRA_AGENT_SECTIONS] as const;
export type AgentSection = (typeof ALL_AGENT_SECTIONS)[number];
export const isAgentSection = (v: unknown): v is AgentSection => ALL_AGENT_SECTIONS.includes(v as AgentSection);

/** The screens "Quem pensa" can open on from a link, past its first one (ADR 0032 §5, addendum 2026-11-10). */
export const BRAIN_SCREENS = ["model", "more", "switch"] as const;
export type BrainScreen = (typeof BRAIN_SCREENS)[number];
export const isBrainScreen = (v: unknown): v is BrainScreen => BRAIN_SCREENS.includes(v as BrainScreen);

/**
 * `?tab=settings&sec=brain` (unknown values are dropped; the old `sec=model` lands on "Quem pensa"), with `&brain=model`
 * (or `more`, `switch`) opening "Quem pensa" on that screen.
 * `?computer=1` opens the agent's computer; `?browser=1`, `?desktop=1` and `?terminal=1` are older links to it
 * (notifications, the Mac app's tray).
 */
export function agentSearch(search: Record<string, unknown>): {
  tab?: AgentTab;
  sec?: AgentSection;
  brain?: BrainScreen;
  computer?: 1;
} {
  const sec = search.sec === "model" ? "brain" : search.sec;
  const on = (v: unknown) => v === 1 || v === "1" || v === true;
  return {
    tab: isAgentTab(search.tab) ? search.tab : undefined,
    sec: isAgentSection(sec) ? sec : undefined,
    ...(sec === "brain" && isBrainScreen(search.brain) ? { brain: search.brain } : {}),
    ...([search.computer, search.browser, search.desktop, search.terminal].some(on) ? { computer: 1 as const } : {}),
  };
}
