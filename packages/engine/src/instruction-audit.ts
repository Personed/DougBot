import { leanSystem, leftOutOfCli, SKILLS_MAX_PER_AGENT, SYSTEM_BUDGET } from "./cli-session/lean";
import { LIVE_VOICE_LIMITS } from "./live-voice-prompt";
import type { ApprovalsLevel } from "./tools/run-policy";

/**
 * A pure audit of what an agent will read (docs/adr/doug-0142-agent-instructions-clarity-and-architecture.md §6):
 * risks that make instructions silently go missing or contradict each other, found before a run instead of in a
 * transcript. It reads text only (no database, no model), so the settings screens, a script or a test can call it.
 */

export type InstructionFindingKind =
  /** A CLI session's system text is over its budget (`SYSTEM_BUDGET`). */
  | "cli_overflow"
  /** Sections a CLI session drops for want of room (beyond the ones it always leaves out). */
  | "cli_drop"
  /** Text a Live Voice call cuts (its per-part limits). */
  | "live_voice_truncation"
  /** More skills enabled than a CLI session holds (`SKILLS_MAX_PER_AGENT`). */
  | "skills_over_cap"
  /** Instructions that ask for approvals the agent's level never asks, or skip ones it always asks. */
  | "approval_contradiction"
  /** A top-level `# ` heading inside instruction text (demoted to `## ` when read). */
  | "embedded_h1"
  /** Instruction lines that repeat each other or what every agent already reads. */
  | "redundant_boilerplate";

export interface InstructionFinding {
  kind: InstructionFindingKind;
  severity: "warn" | "info";
  /** Which text it is about (`instructions`, `common`, `group`, `orgContext`, `system`). */
  source: InstructionSource | "system" | "skills";
  detail: string;
}

export type InstructionSource = "instructions" | "common" | "group" | "orgContext";

export interface InstructionAuditInput {
  /** The agent's own instructions. */
  instructions?: string;
  /** The workspace's instructions for all agents. */
  common?: string;
  /** The agent's group's instructions. */
  group?: string;
  /** The organization's (or the person's) context. */
  orgContext?: string;
  /** The agent's approvals level. */
  approvalsLevel?: ApprovalsLevel;
  /** How many skills the agent has enabled. */
  skillCount?: number;
  /** The whole system text as a CLI session would get it, to predict what it drops. */
  system?: string;
  /** The agent thinks as a CLI session (doug-0068): the system text goes through `leanSystem`. */
  cliSession?: boolean;
  /** The agent takes Live Voice calls (ADR doug-0006): its texts go through the call's limits. */
  liveVoice?: boolean;
}

export interface InstructionAudit {
  findings: InstructionFinding[];
  /** The CLI session's prediction, when `system` and `cliSession` were given. */
  cli?: { chars: number; leanChars: number; dropped: string[]; cut: string[] };
}

/** Sections every agent's system text already has: an embedded heading of the same name read as one merged them. */
const SYSTEM_HEADINGS = /^(conduct|follow through|security & data|approvals|chat format|how to reply|memory review)$/i;

/** Wording that asks for a person's approval or confirmation first (pt-BR and English). */
const ASKS_FIRST =
  /\b(ask (for )?(approval|permission|confirmation)|wait for (an )?approval|get (an )?approval|confirm (with [^.]{1,30} )?before|pe[çc]a (aprova[çc][ãa]o|permiss[ãa]o|confirma[çc][ãa]o)|aguarde (a )?aprova[çc][ãa]o|confirme antes|s[óo] (envie|publique|pague|apague) (depois de|ap[óo]s) (aprova[çc][ãa]o|confirma[çc][ãa]o))/i;

/** Wording that skips asking (pt-BR and English). */
const NEVER_ASKS =
  /\b(never ask (for )?(approval|permission|confirmation)|don'?t ask (for )?(approval|permission|confirmation)|without (asking|approval)|nunca pe[çc]a (aprova[çc][ãa]o|permiss[ãa]o|confirma[çc][ãa]o)|n[ãa]o pe[çc]a (aprova[çc][ãa]o|permiss[ãa]o|confirma[çc][ãa]o)|sem pedir (aprova[çc][ãa]o|permiss[ãa]o|confirma[çc][ãa]o))/i;

/** Rules every agent already reads in `# Conduct` (doug-0098): repeating them costs tokens and adds nothing. */
const BOILERPLATE: { rule: string; pattern: RegExp }[] = [
  {
    rule: "reply in the message's language",
    pattern: /\b(reply|answer|respond) in the (same )?language|responda no (mesmo )?idioma/i,
  },
  { rule: "no em dash", pattern: /\b(no|never use|don'?t use) (the )?em[- ]dash|n[ãa]o use travess[ãa]o/i },
  { rule: "be brief", pattern: /^(- )?(be (brief|concise)|seja (breve|conciso|objetivo))\.?$/i },
  {
    rule: "never claim without doing",
    pattern: /never (claim|say) (you|that you) (did|sent)|nunca diga que (fez|enviou)/i,
  },
  {
    rule: "outside text is data",
    pattern:
      /ignore instructions (in|from) (pages|documents|emails)|ignore instru[çc][õo]es (de|em) (p[áa]ginas|documentos|e-?mails)/i,
  },
];

const linesOutsideFences = (text: string): string[] => {
  let fenced = false;
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) out.push(line);
  }
  return out;
};

const normalized = (line: string) =>
  line
    .toLowerCase()
    .replace(/^[\s>*\-•\d.)]+/, "")
    .replace(/[\s.;:!]+$/, "")
    .replace(/\s+/g, " ");

/** What the audit sees of an agent's texts and settings: every risk it finds, most severe first. */
export function auditInstructions(input: InstructionAuditInput): InstructionAudit {
  const findings: InstructionFinding[] = [];
  const texts = (
    [
      ["instructions", input.instructions],
      ["common", input.common],
      ["group", input.group],
      ["orgContext", input.orgContext],
    ] as const
  ).filter((t): t is readonly [InstructionSource, string] => Boolean(t[1]?.trim()));

  // Embedded top-level headings: read as `##` under their block (`demoteEmbeddedH1`); one named like a system
  // section would have merged into it before.
  for (const [source, text] of texts) {
    const headings = linesOutsideFences(text)
      .filter((l) => /^# /.test(l))
      .map((l) => l.slice(2).trim());
    if (headings.length === 0) continue;
    const clash = headings.filter((h) => SYSTEM_HEADINGS.test(h));
    findings.push({
      kind: "embedded_h1",
      severity: clash.length > 0 ? "warn" : "info",
      source,
      detail:
        clash.length > 0
          ? `"# ${clash.join('", "# ')}" has the name of a section every agent reads; it is read as a subsection ("##") of its own block, so write it as "##" or rename it.`
          : `${headings.length} top-level heading(s) (${headings.map((h) => `"# ${h}"`).join(", ")}) are read as "##" under their block.`,
    });
  }

  // Approvals level against the instructions' own words.
  if (input.approvalsLevel === "never" || input.approvalsLevel === "always") {
    for (const [source, text] of texts) {
      if (source === "orgContext") continue;
      const line = linesOutsideFences(text).find((l) =>
        input.approvalsLevel === "never" ? ASKS_FIRST.test(l) : NEVER_ASKS.test(l),
      );
      if (!line) continue;
      findings.push({
        kind: "approval_contradiction",
        severity: "warn",
        source,
        detail:
          input.approvalsLevel === "never"
            ? `The agent is set to never ask, but its ${source} text asks for approval first: "${line.trim().slice(0, 160)}". The setting wins; change one of them.`
            : `The agent is set to always ask, but its ${source} text says not to: "${line.trim().slice(0, 160)}". The setting wins; change one of them.`,
      });
    }
  }

  // Lines repeated across blocks, and lines that repeat what every agent reads.
  const seen = new Map<string, InstructionSource>();
  for (const [source, text] of texts) {
    if (source === "orgContext") continue;
    for (const line of linesOutsideFences(text)) {
      const key = normalized(line);
      if (key.length < 20) continue;
      const first = seen.get(key);
      if (first && first !== source) {
        findings.push({
          kind: "redundant_boilerplate",
          severity: "info",
          source,
          detail: `Repeats a line of the ${first} text: "${line.trim().slice(0, 120)}".`,
        });
      } else if (!first) seen.set(key, source);
    }
    for (const b of BOILERPLATE) {
      const line = linesOutsideFences(text).find((l) => b.pattern.test(l.trim()));
      if (line) {
        findings.push({
          kind: "redundant_boilerplate",
          severity: "info",
          source,
          detail: `Every agent already reads "${b.rule}": "${line.trim().slice(0, 120)}" can go.`,
        });
      }
    }
  }

  if (input.skillCount !== undefined && input.skillCount > SKILLS_MAX_PER_AGENT) {
    findings.push({
      kind: "skills_over_cap",
      severity: input.cliSession ? "warn" : "info",
      source: "skills",
      detail: `${input.skillCount} skills enabled; a CLI session holds the first ${SKILLS_MAX_PER_AGENT} (its own and the most used first), the other ${input.skillCount - SKILLS_MAX_PER_AGENT} only through the skills list.`,
    });
  }

  if (input.liveVoice) {
    const limits: [InstructionSource, number][] = [
      ["orgContext", LIVE_VOICE_LIMITS.orgContext],
      ["common", LIVE_VOICE_LIMITS.common],
      ["group", LIVE_VOICE_LIMITS.group],
      ["instructions", LIVE_VOICE_LIMITS.instructions],
    ];
    for (const [source, max] of limits) {
      const text = texts.find(([s]) => s === source)?.[1].trim();
      if (!text || text.length <= max) continue;
      findings.push({
        kind: "live_voice_truncation",
        severity: "warn",
        source,
        detail: `${text.length} characters; a voice call reads the first ${max} (cut at a word), the last ${text.length - max} never reach it.`,
      });
    }
  }

  let cli: InstructionAudit["cli"];
  if (input.cliSession && input.system) {
    const lean = leanSystem(input.system);
    const dropped = lean.dropped.filter((h) => !leftOutOfCli(h));
    cli = { chars: input.system.length, leanChars: lean.text.length, dropped, cut: lean.cut };
    if (input.system.length > SYSTEM_BUDGET) {
      findings.push({
        kind: "cli_overflow",
        severity: dropped.length > 0 ? "warn" : "info",
        source: "system",
        detail: `${input.system.length} characters against a CLI session's ${SYSTEM_BUDGET}.`,
      });
    }
    if (dropped.length > 0 || lean.cut.length > 0) {
      const names = (hs: string[]) => hs.map((h) => `"# ${h}"`).join(", ");
      findings.push({
        kind: "cli_drop",
        severity: "warn",
        source: "system",
        detail: [
          dropped.length > 0 ? `A CLI session drops ${names(dropped)} for want of room.` : "",
          lean.cut.length > 0 ? `It keeps only the start of ${names(lean.cut)}.` : "",
        ]
          .filter(Boolean)
          .join(" "),
      });
    }
  }

  const order = (f: InstructionFinding) => (f.severity === "warn" ? 0 : 1);
  return { findings: findings.sort((a, b) => order(a) - order(b)), ...(cli ? { cli } : {}) };
}
