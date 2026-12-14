/** One piece of built-in knowledge every agent may load (docs/adr/doug-0162-default-agent-knowledge.md). */
export interface DefaultKnowledge {
  /** Its name for `load_skill`, a skill's slug: a workspace skill of the same slug takes its place. */
  slug: string;
  title: string;
  /** One line for the skills list and the CLI's skill folder (at most 300 characters). */
  description: string;
  /** Its few words inside `load_skill`'s description. */
  hint: string;
  /**
   * Also matched on the workspace's and the agent's standing words (the organization's context, the agent's role and
   * instructions), so a trade's guide is at hand in every run of a workspace of that trade (doug-0167).
   */
  standing?: boolean;
  /** Whether a conversation's words call for it: linear-time patterns only. */
  matches(text: string): boolean;
  /** The guide `load_skill` returns. */
  body: string;
  /** Files `read_skill_file` reads, by path. */
  files?: Readonly<Record<string, string>>;
}
