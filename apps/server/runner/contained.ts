/**
 * Whether the runner itself runs in a box that the computer's owner set up around it (docs/adr/doug-0080-contained-runner.md):
 * no sudo, none of the computer's own files, no private network, the internet open. There the CLIs' own sandboxes only
 * get in the agents' way (Antigravity's terminal had no network, Codex's `workspace-write` neither), so a `work` turn
 * runs with full access inside the box, as the lab's agents do. The box, never this flag, is what keeps the computer
 * safe: the flag is set by the box's own launcher and by nothing else.
 */
export const RUNNER_CONTAINED_ENV = "TALOS_RUNNER_CONTAINED";

export const runnerContained = (env: NodeJS.ProcessEnv = process.env): boolean => env[RUNNER_CONTAINED_ENV] === "1";
