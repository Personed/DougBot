import type { BotSeed, LocalizedText, SkillSeed } from "./catalog";
import type { MarketplaceCategory } from "./types";

/**
 * Operations in the Marketplace (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-07): a whole team
 * installed in one click for one project. Its bots and skills are ordinary curated catalog entries (so each is also
 * importable alone and updates through the same three-way sync); the operation adds who leads, each member's place in
 * the project, its routines and the shared playbook every member reads.
 */

/** A routine a member gets on install: a cron read in the installer's time zone, and what the agent does then. */
export interface OperationRoutineSeed {
  name: LocalizedText;
  /** Five-field cron, e.g. `0 9 * * 1-5`. */
  cron: string;
  /** The routine's prompt. `{project}` is the project's name. */
  prompt: LocalizedText;
}

export interface OperationMemberSeed {
  /** The bot's slug among the catalog's bots. */
  bot: string;
  /** The handle's suffix after the project's slug (`pkms-gerente`): 2 to 12 lowercase letters. */
  key: string;
  /** The agent's name after the project's (`PKMS Gerente`). */
  title: LocalizedText;
  /** Exactly one member leads: the others report to it. */
  lead?: boolean;
  routines: OperationRoutineSeed[];
}

export interface OperationSeed {
  slug: string;
  name: LocalizedText;
  summary: LocalizedText;
  description: LocalizedText;
  category: MarketplaceCategory;
  tags: { pt: string[]; en: string[] };
  members: OperationMemberSeed[];
  /** Connector preset ids (`packages/engine/src/connectors/presets.ts`) the team works best with, in order. */
  connectors: string[];
  /**
   * How the team works together, pinned in every member's memory. `{project}` is the project's name and `{roster}`
   * the list of members, one line each (`- @pkms-gerente · Gerente: …`), filled on install.
   */
  playbook: LocalizedText;
}

/** What an operation brings besides its seeds: the bots and skills it needs, added to the catalog. */
export interface OperationPack {
  operations: readonly OperationSeed[];
  bots: readonly BotSeed[];
  skills: readonly SkillSeed[];
}
