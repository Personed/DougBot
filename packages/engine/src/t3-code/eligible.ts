import { isCoderRole } from "../coder-role";

/** Minimal agent attributes needed to decide whether T3 Code orchestration applies. */
export interface T3CoderAgentLike {
  handle: string;
  role?: string | null;
  houseTemplate?: string | null;
}

/**
 * Coding agents that drive T3 Code over MCP (`ADR doug-0137`): Junin (`@junin` or `houseTemplate === "junin"`)
 * plus any agent whose role matches the coding-workspace rule (`isCoderRole`).
 */
export function isT3CoderAgent(agent: T3CoderAgentLike | null | undefined): boolean {
  if (!agent) return false;
  if (agent.handle.trim().toLowerCase() === "junin") return true;
  if (agent.houseTemplate === "junin") return true;
  return isCoderRole(agent.role);
}
