import { cutText } from "./format";
import { maskCredentials } from "./tool-detail";
import type { ToolDefinition, ToolSource } from "./tools/types";

/**
 * The goal of the work (docs/adr/doug-0042-goal-of-the-work.md): before work of more than two steps, the agent writes
 * down what the person wants and how anyone would know it is done, one to three things one can check. The run keeps it
 * (`Transcript.goal`), the turn-end judge reads it beside what the run tried and delivered (`continuationVerdict`), and
 * a nudge to go on reminds it of the checks it set itself (`goalReminder`). The means stay hypotheses: the goal is the
 * end, the checks are the judge.
 */
export const SET_GOAL_TOOL = "set_goal";

/** A call of `set_goal`, by its name as a computer brain's bridge or the gateway records it. */
export const isSetGoal = (name: string) => name === SET_GOAL_TOOL || name.endsWith(`__${SET_GOAL_TOOL}`);

/** What the run aims at: the end in the person's words and the checks that tell it is reached. */
export interface RunGoal {
  goal: string;
  doneWhen: string[];
}

export const GOAL_MAX = 300;
export const CHECK_MAX = 200;
export const CHECKS_MAX = 3;

/** One line of plain text: no secret, no line breaks, cut to `max`. */
const lineOf = (raw: unknown, max: number) =>
  cutText(
    maskCredentials(typeof raw === "string" ? raw : "")
      .replace(/\s+/g, " ")
      .trim(),
    max,
  );

/** A goal as the run keeps it, or null when it has no end or no check. Checks repeated or empty are dropped. */
export function goalOf(raw: unknown): RunGoal | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as { goal?: unknown; done_when?: unknown; doneWhen?: unknown };
  const goal = lineOf(input.goal, GOAL_MAX);
  const list = Array.isArray(input.done_when) ? input.done_when : Array.isArray(input.doneWhen) ? input.doneWhen : [];
  const seen = new Set<string>();
  const doneWhen: string[] = [];
  for (const item of list) {
    const check = lineOf(item, CHECK_MAX);
    const key = check.toLowerCase();
    if (!check || seen.has(key)) continue;
    seen.add(key);
    doneWhen.push(check);
    if (doneWhen.length === CHECKS_MAX) break;
  }
  return goal && doneWhen.length > 0 ? { goal, doneWhen } : null;
}

/**
 * An agent's standing goal (docs/adr/doug-0162-agent-goal.md): the same shape as a run's, kept on the agent
 * (`agents.goal`). The Doug infers it from what the person already said when it proposes the agent; the person is never
 * asked for it and fills nothing. Null when the agent has none (made before, or by hand).
 */
export const agentGoalOf = (raw: unknown): RunGoal | null => goalOf(raw);

/** How a proposing tool asks for it: from the person's words, never a question to them. */
export const AGENT_GOAL_PROPERTIES = {
  goal: {
    type: "string",
    minLength: 1,
    maxLength: GOAL_MAX,
    description:
      "The result the person wants from this agent, one line in their language (the customer booked and confirmed; not the steps, like sending an email). Infer it from what they already said: never ask them for it.",
  },
  done_when: {
    type: "array",
    minItems: 1,
    maxItems: CHECKS_MAX,
    items: { type: "string", minLength: 1, maxLength: CHECK_MAX },
    description:
      "1 to 3 things one can check on the result that say its work is done (saved in the booking system and the customer got the confirmation), inferred the same way.",
  },
} as const;

/**
 * What the agent reads in every run, right after its instructions: what it is for and when its work counts as done.
 * Its own `set_goal` carries these checks into a run of its job, so the turn-end judge holds the reply to them; a
 * person's request for something else comes first.
 */
export function agentGoalBlock(g: RunGoal | null): string {
  if (!g) return "";
  return [
    "# Your goal",
    `What you are here for: ${g.goal}`,
    "Your work counts as done when:",
    ...g.doneWhen.map((c) => `- ${c}`),
    "When a request is this job's work of more than two steps, start it with set_goal carrying these checks, fitted to the request, and check each one before you say it's done. A person who asks for something else here comes first.",
  ].join("\n");
}

/** The goal as the turn-end judge reads it (`state.goal`). */
export const goalForJudge = (g: RunGoal) => ({ goal: g.goal, done_when: g.doneWhen });

/**
 * What a nudge to go on adds when the run set a goal: its own checks, so the next round works toward the one still
 * open instead of the last thing it did.
 */
export function goalReminder(g: RunGoal): string {
  return `Your goal here: ${g.goal}. You said it is done when:\n${g.doneWhen.map((c) => `- ${c}`).join("\n")}\nWork toward the check still open, and in your answer show each one met (what you opened, ran or compared), or say plainly which one couldn't be and why.`;
}

/**
 * `set_goal` (docs/adr/doug-0042-goal-of-the-work.md, mechanics in description per docs/adr/doug-0098-agent-communication-policy.md):
 * built in for every run with an id, routines included. It changes nothing outside the run (`self` in the run policy):
 * the goal goes back on the call's data and the run keeps it (`absorbToolData`).
 */
export function createGoalToolSource(): ToolSource {
  const tool: ToolDefinition = {
    name: SET_GOAL_TOOL,
    description:
      "Writes down, before work of more than two steps, what the person wants and how anyone would know it's done: 1 to 3 checks about the result itself (a file saved in the Drive, the email sent to Ana, the total matches the bank statement), never the steps you'll take. Treat each way of doing it as a try so when one fails you switch while the goal stays, and check each item before saying it's done. Never for a quick answer; call it again only when the person changes what they want.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        goal: { type: "string", minLength: 1, maxLength: GOAL_MAX, description: "What the person wants, in one line." },
        done_when: {
          type: "array",
          minItems: 1,
          maxItems: CHECKS_MAX,
          items: { type: "string", minLength: 1, maxLength: CHECK_MAX },
          description: "Things one can check on the result that say it's done.",
        },
      },
      required: ["goal", "done_when"],
      additionalProperties: false,
    },
    describe: () => ({ title: "Set the goal" }),
    async execute(input) {
      const goal = goalOf(input);
      if (!goal)
        return {
          content: "Not set: give the goal in one line and at least one thing one can check on the result.",
          isError: true,
        };
      return {
        content: `Goal set. Done when: ${goal.doneWhen.join("; ")}. Now do the work, and check each one before you say it's done.`,
        data: { goal },
      };
    },
  };
  return {
    name: "goal",
    async tools(ctx) {
      return ctx.runId ? [tool] : [];
    },
  };
}
