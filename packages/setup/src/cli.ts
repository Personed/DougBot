/**
 * `curl -fsSL https://talos.app/install | sh`: from an empty directory to a running TALOS, on this machine only
 * unless Tailscale or a public domain is chosen (docs/adr/doug-0044, addendum 2026-12-05).
 * Inside the app image (`docker run … <image> setup`) there is no Docker to drive, so it prepares the
 * directory and prints the commands that finish the job.
 */
import { spawn, spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import type { EventEmitter } from "node:events";
import {
  chmodSync,
  chownSync,
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, networkInterfaces, totalmem } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { type BoxCommands, boxSaid, parseBoxStatus, pastaRefused, settleBox, simpleBoxCommands } from "./box";
import { currentLang, detectLang, setLang, t } from "./lang";
import {
  APP_SERVICE,
  androidApkOf,
  announced,
  appImageOf,
  composeTakesUpstreamFallback,
  appOnThisMachine,
  appServiceOf,
  askableRequirements,
  COMPOSE_FILES,
  COMPOSE_URL,
  COMPUTER_PROBLEMS,
  COMPUTER_WAIT_S,
  type ComputerInstall,
  type ComputerPlan,
  certificateOutcome,
  certificateProblem,
  checkJevKey,
  checkRequirements,
  computerFiles,
  computerOffer,
  computerUpToDate,
  connectedConfig,
  DEFAULT_EMAIL_API_URL,
  DEFAULT_HOSTNAME,
  DEFAULT_TAG,
  decideComputer,
  decideTelemetry,
  dfAvailableMb,
  diagnoseAppLogs,
  diagnoseCompose,
  diagnoseDocker,
  diagnoseTailscaleLogs,
  diskNeededMb,
  diskProblem,
  dockerProblems,
  domainDnsProblem,
  domainProblem,
  dougTeamEnd,
  type EmailChoice,
  emailFromProblem,
  envEntries,
  envHeader,
  envValue,
  forgetDotEnv,
  GUIDE_URL,
  gigabytes,
  HOST_LAUNCHD_LABEL,
  HOST_TOKEN_FILE,
  hostState,
  httpUrlProblem,
  IMAGE,
  INSTALL_URL,
  ISSUES_URL,
  installedCommands,
  isComposeFile,
  isPublicAddress,
  isTailnetUrl,
  type JevChoice,
  jevStep,
  LEGACY_APP_SERVICE,
  LEGACY_COMPOSE_URL,
  lastLine,
  legacyEntries,
  linkEntries,
  localPublicAddress,
  MIN_COMPOSE,
  managedEntries,
  memoryEntries,
  type Network,
  namesUpstreamImage,
  networkOf,
  normalizeDomain,
  noSpaceProblem,
  type OnOff,
  type Options,
  OVERRIDE_MARK,
  onTailnet,
  operatorOverride,
  optionEnv,
  outOfSpace,
  outputLine,
  overrideFileOf,
  ownImageEntries,
  PROBLEMS,
  type Problem,
  parseOptions,
  plainStep,
  planSteps,
  portBusy,
  privateStart,
  qrCode,
  quoteEnvValue,
  REQUIREMENTS,
  type Requirement,
  type RequirementCheck,
  readTailscaleLogin,
  readTailscaleStatus,
  removeComputerCommand,
  requirementsCommand,
  requirementsMissingText,
  requirementsOutcome,
  resolveChoice,
  SENDER_DOMAIN_KEY,
  SIMPLE_HOME,
  SIMPLE_RUNNER_HOME,
  SIMPLE_TOKEN_FILE,
  SIMPLE_USER,
  SYSTEM_RUNNER_HOME,
  secretEntries,
  senderAt,
  senderBefore,
  senderFollows,
  senderFor,
  sentence,
  shortName,
  simpleModeWhy,
  smtpUrlProblem,
  sshTarget,
  sshTunnel,
  startsPrivately,
  stopCommand,
  type ThisMachine,
  TS,
  TYPESAFE_KEYS,
  tailnetHostname,
  tailscaleKeyEntries,
  tailscaleKeyProblem,
  tailscaleUpArgs,
  testflightOf,
  theEnd,
  upsertEnv,
  upstreamFolderProblem,
  versionAtLeast,
  wayBefore,
  wayIn,
  withNetworkProfile,
  withoutTailnet,
} from "./lib";
import { checkSmtp } from "./smtp";
import { createTerm, type ListStyle, type Spinner } from "./term";

const help = () =>
  t().help(
    GUIDE_URL,
    DEFAULT_TAG,
    DEFAULT_HOSTNAME,
    DEFAULT_EMAIL_API_URL,
    senderAt("example.com"),
    TYPESAFE_KEYS,
    SIMPLE_USER,
    REQUIREMENTS.join(", "),
  );

/** The runner's home for the person running the setup, as the computers' installer picks it. */
const RUNNER_HOME = process.env.AGENTES_RUNNER_HOME || join(homedir(), ".agentes-runner");

class SetupError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.error);
  }
}

type Result = { ok: boolean } & Record<string, unknown>;

type App = {
  health: { status?: string; version?: string } & Record<string, unknown>;
  firstRun: boolean;
  /** Why the server can't offer the Doug team for now (`GET /api/instance`'s `dougTeamUnavailable`). */
  dougTeam?: string;
  /** Where its texts stand (`houseTexts.state`); absent: a server never given the team, or an older one. */
  house?: string;
};

export async function main(argv: string[], context: { image?: boolean } = {}): Promise<number> {
  // Before anything is read or run: every `docker compose` below reads .env, never what it held when this started.
  forgetDotEnv(process.env, readOrNull(join(process.cwd(), ".env")));
  // Before anything is read or said, a refused option included.
  setLang(detectLang(argv, process.env));
  const parsed = parseOptions(argv, process.env);
  if ("error" in parsed) {
    if (argv.includes("--json") || /^(1|true|yes)$/i.test(optionEnv(process.env, "json")?.trim() ?? "")) {
      const result = { ok: false, check: "options", error: parsed.error, fix: t().options.seeHelp };
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      // In the installer's frame too, which the setup closes.
      const term = createTerm({ words: t().term });
      term.intro(t().ui.setupTitle, false);
      term.refuse(parsed.error);
      term.stop();
    }
    return 2;
  }
  const opts = parsed.options;
  if (opts.help) {
    console.log(help());
    return 0;
  }
  const ui = createUi(opts);
  let result: Result;
  try {
    result = await run(opts, ui, context.image === true);
  } catch (error) {
    // Anything unforeseen still ends as a check and a fix, so --json always answers.
    const problem =
      error instanceof SetupError
        ? error.problem
        : {
            check: "unexpected",
            error: (error as Error)?.message ?? String(error),
            fix: t().ui.unexpectedFix(ISSUES_URL),
          };
    ui.fail(problem);
    result = { ok: false, ...problem };
  } finally {
    ui.close();
  }
  // The setup speaks last, inside the installer's frame too: it closes the frame.
  if (!result.ok) ui.stop(ui.endingFailed || undefined);
  else {
    ui.gap();
    ui.end(ui.ending);
  }
  if (opts.json) {
    const steps = Array.isArray(result.nextSteps) ? { nextSteps: result.nextSteps.map(plainStep) } : {};
    process.stdout.write(`${JSON.stringify({ ...result, ...steps }, null, 2)}\n`);
  }
  return result.ok ? 0 : 1;
}

// ── A run stopped midway ────────────────────────────────────────────────────

/** What a run stopped now (Ctrl-C, a closed session) takes back, each saying what it says. */
const undos = new Set<() => string[]>();

const stopped = () => {
  const said = [...undos].flatMap((undo) => undo());
  undos.clear();
  return said;
};

/** The signals that end a run, with the exit code each leaves. */
const SIGNALS = [
  ["SIGHUP", 129],
  ["SIGINT", 130],
  ["SIGTERM", 143],
] as const;

let listening: (() => void) | null = null;

/** `undo` runs if the run is stopped before the returned function is called. */
function ifStopped(ui: Ui, undo: () => string[]): () => void {
  if (!listening) {
    const handlers = SIGNALS.map(([signal, code]) => {
      const stop = () => {
        ui.canceled();
        process.exit(code);
      };
      process.on(signal, stop);
      return () => process.off(signal, stop);
    });
    listening = () => {
      for (const off of handlers) off();
    };
  }
  undos.add(undo);
  return () => {
    undos.delete(undo);
    if (undos.size > 0) return;
    listening?.();
    listening = null;
  };
}

// ── Terminal ────────────────────────────────────────────────────────────────

type Ui = ReturnType<typeof createUi>;

interface AskOptions {
  /** Shown before what's typed, and before the answer once answered. */
  label?: string;
  description?: string[];
  initial?: string;
  placeholder?: string;
  /** Typed unseen, and never shown once answered. */
  secret?: boolean;
  /** An empty answer is an answer, shown as this once answered. */
  optional?: string;
  /** Without an answer: asked again on a terminal, this problem when piped. */
  missing?: Problem;
  validate?: (value: string) => string | null;
}

function createUi(opts: Options) {
  // With --json, stdout is for the result alone.
  const stream = opts.json ? process.stderr : process.stdout;
  const term = createTerm({ out: stream, words: t().term, stopping: stopped });
  /** A person at a terminal, who can be asked again and waited for. */
  const interactive = !opts.json && stream.isTTY === true && process.stdin.isTTY === true;
  /** Arrow-key questions where the terminal can draw them; typed lines otherwise. */
  const keys = !opts.json && term.interactive;

  let reader: ReturnType<typeof createInterface> | undefined;
  let lines: AsyncIterator<string> | undefined;
  /** The next line of stdin; someone typing at a terminal that can't draw the questions sees `prompt` first. */
  const readLine = async (prompt: string): Promise<string | null> => {
    if (process.stdin.isTTY) stream.write(prompt);
    if (!lines) {
      reader = createInterface({ input: process.stdin, terminal: false });
      lines = reader[Symbol.asyncIterator]();
    }
    const next = await lines.next();
    return next.done ? null : next.value;
  };
  /** Before a typed answer at a terminal that can't draw the question: the question itself. */
  const question = (title: string, lines: string[], style: ListStyle = "plain") => {
    if (process.stdin.isTTY) term.info(title, lines, style);
  };

  let wait: Spinner | null = null;
  let waiting = "";
  /** The spinner that is turning, taken: its last line is the caller's. */
  const ending = () => {
    const spinner = wait;
    wait = null;
    return spinner;
  };

  const ui = {
    interactive,
    /** Answers come from a terminal or from piped lines; never with --json, and not from a piped `tailscale status`. */
    canAsk: !opts.json && !opts.dryRun && opts.tailscaleStatus !== "-",
    /** The installer's frame is around this run: it showed the folder and Docker just before. */
    inherited: term.inherited,
    /** How a run that went well ends: "Done", or nothing when what's left is for the person to run. */
    ending: t().ui.done,
    /** How a run that failed ends where "Stopped" would deny what it just said (TALOS up, without its domain). */
    endingFailed: "",
    intro: () => term.intro(t().ui.setupTitle),
    gap: () => term.gap(),
    end: (text: string) => term.end(text),
    stop: (as?: string) => term.stop(as),
    note: (text: string) => term.text(text, true),
    /** A wait's spinner, or a new label on the one turning (a new label clears its detail). */
    wait(label: string, detail: string | null = null) {
      if (!wait) wait = term.spin(label, detail);
      else if (label !== waiting) wait.update(label, detail);
      else if (detail !== null) wait.update(null, detail);
      waiting = label;
    },
    /** The latest line of what the wait runs, under its spinner. */
    detail(line: string) {
      wait?.update(null, line);
    },
    ok(text: string, ...detail: string[]) {
      const spinner = ending();
      if (spinner) spinner.done(text, ...detail);
      else term.step(text, ...detail);
    },
    warn(text: string) {
      const spinner = ending();
      if (spinner) spinner.warn(text);
      else term.warn(text);
    },
    fail(problem: Problem) {
      const spinner = ending();
      if (spinner) spinner.fail(problem.error, problem.fix);
      else term.fail(problem.error, problem.fix);
    },
    /** Something to read or do, apart from what's around it (above a wait that is turning). */
    list(title: string, items: string[], style: ListStyle = "bullets") {
      term.gap();
      term.info(title, items, style);
      term.gap();
    },
    /** A title for the lines under it (commands, a QR code). */
    heading(title: string) {
      term.gap();
      term.info(title);
    },
    command: (text: string, label?: string) => term.command(text, label),
    qr(text: string) {
      // Light modules drawn on a forced dark background: right on dark and light terminals alike.
      term.qr(qrCode(text).split("\n"));
    },
    /** An answer; empty takes `initial`. Piped, a bad answer stops the setup: nobody is there to ask again. */
    async ask(title: string, o: AskOptions = {}): Promise<string> {
      term.gap();
      const validate = (v: string) => {
        const problem = o.validate?.(v);
        return problem ? sentence(problem) : null;
      };
      const answer = keys ? await term.ask(title, { ...o, validate }) : await typed();
      term.gap();
      return answer;

      async function typed() {
        question(title, o.description ?? []);
        for (;;) {
          const line = await readLine(`${o.label ?? title}${o.initial ? ` [${o.initial}]` : ""}: `);
          const answer = (line ?? "").trim() || o.initial || "";
          const problem = answer ? (o.validate?.(answer) ?? null) : o.missing ? t().ui.answerNeeded : null;
          if (!problem) {
            term.answered(
              title,
              answer || (o.optional ?? ""),
              o.label ? `${o.label}: ` : "",
              o.secret && answer !== "",
            );
            return answer;
          }
          if (!interactive || line === null) {
            throw new SetupError(
              !answer && o.missing
                ? o.missing
                : { check: "answer", error: `${title}: ${problem}`, fix: t().options.seeHelp },
            );
          }
          term.warn(sentence(problem));
        }
      }
    },
    async choose<T extends string>(title: string, items: { value: T; label: string }[], initial: T): Promise<T> {
      term.gap();
      const values = items.map((item) => item.value);
      let value: T;
      if (keys) value = await term.choose(title, items, initial);
      else {
        question(
          title,
          items.map((item) => item.label),
          "numbered",
        );
        const first = String(values.indexOf(initial) + 1);
        for (;;) {
          const line = await readLine(`${t().ui.choose} [${first}]: `);
          const chosen = resolveChoice((line ?? "").trim() || first, values);
          if (chosen) {
            value = chosen;
            break;
          }
          const problem = t().ui.chooseNumber(String(items.length));
          if (!interactive || line === null) {
            throw new SetupError({
              check: "answer",
              error: `${t().ui.choose}: ${problem}`,
              fix: t().options.seeHelp,
            });
          }
          term.warn(sentence(problem));
        }
        term.answered(title, items[values.indexOf(value)]?.label ?? value);
      }
      term.gap();
      return value;
    },
    /** Yes or no: `question` on the line of the answer, Enter takes `yes`. */
    async confirm(title: string, prompt: string, yes: boolean, description: string[] = []): Promise<boolean> {
      term.gap();
      let value: boolean;
      if (keys) value = await term.confirm(title, prompt, yes, description);
      else {
        question(title, description);
        for (;;) {
          const line = await readLine(`${prompt} ${yes ? t().ui.yesNoHint : t().ui.noYesHint} `);
          const answer = typedYesOrNo((line ?? "").trim(), yes);
          if (answer !== null) {
            value = answer;
            break;
          }
          if (!interactive || line === null) {
            throw new SetupError({ check: "answer", error: t().ui.answerYesNo(prompt), fix: t().options.seeHelp });
          }
          term.warn(t().ui.answerYesNoAgain);
        }
        term.answered(title, value ? t().term.yes : t().term.no, `${prompt} `);
      }
      term.gap();
      return value;
    },
    canceled: () => term.canceled(),
    close() {
      term.close();
      reader?.close();
    },
  };
  return ui;
}

/**
 * A typed yes or no; empty takes `yes`, null for anything else. "y" and "n" in every language, so answers piped by a
 * script hold on a computer in either; Portuguese takes "s", "sim" and "não" too.
 */
function typedYesOrNo(answer: string, yes: boolean): boolean | null {
  if (!answer) return yes;
  if (/^(y|yes)$/i.test(answer) || (currentLang() === "pt" && /^(s|sim)$/i.test(answer))) return true;
  if (/^(n|no)$/i.test(answer) || (currentLang() === "pt" && /^(não|nao)$/i.test(answer))) return false;
  return null;
}

// ── Docker ──────────────────────────────────────────────────────────────────

function docker(args: string[], timeoutMs?: number) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
    ...(timeoutMs ? { timeout: timeoutMs } : {}),
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
    return { code: -1, stdout: "", stderr: "" };
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** `docker`'s way, without blocking: a wait's spinner keeps turning while a probe takes its seconds. */
function exec(
  command: string,
  args: string[],
  timeoutMs?: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const timer = timeoutMs ? setTimeout(() => child.kill(), timeoutMs) : null;
    const done = (code: number) => {
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr });
    };
    const events = child as unknown as EventEmitter;
    events.on("error", (error: NodeJS.ErrnoException) => done(error.code === "ENOENT" ? -1 : 1));
    events.on("close", (code: number | null) => done(code ?? 1));
  });
}

function checkDocker(): { label: string } | { problem: Problem } {
  const problems = dockerProblems(process.platform);
  const server = docker(["version", "--format", "{{.Server.Version}}"]);
  if (server.code === -1) return { problem: problems.missing };
  if (server.code !== 0) return { problem: diagnoseDocker(server.stderr, process.platform) };
  const compose = docker(["compose", "version", "--short"]);
  if (compose.code !== 0) return { problem: problems.compose };
  const version = compose.stdout.trim().replace(/^v/, "");
  if (!versionAtLeast(version, MIN_COMPOSE)) return { problem: problems.composeOld(version) };
  return { label: t().docker.found(server.stdout.trim(), version) };
}

/** A command whose output is kept for a diagnosis, its latest line shown under the wait; `input` goes to its stdin. */
function streamed(
  ui: Ui,
  command: string,
  args: string[],
  input?: string,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    let output = "";
    let partial = "";
    const forward = (chunk: Buffer) => {
      output += chunk.toString();
      const lines = `${partial}${chunk.toString()}`.split(/\r\n|\r|\n/);
      partial = lines.pop() ?? "";
      const latest = lines.map(outputLine).filter(Boolean).pop();
      if (latest) ui.detail(latest);
    };
    child.stdout?.on("data", forward);
    child.stderr?.on("data", forward);
    child.stdin?.end(input);
    const events = child as unknown as EventEmitter;
    events.on("error", (error: Error) =>
      reject(new SetupError({ check: command, error: error.message, fix: t().docker.runAgain })),
    );
    events.on("close", (code: number | null) => resolve({ code, output }));
  });
}

/** A failed command's last lines, quiet, above what failed. */
function showTail(ui: Ui, output: string) {
  for (const line of output.trim().split("\n").slice(-12).map(outputLine).filter(Boolean)) ui.note(line);
}

/**
 * The app's image as published now, once a run: `up` alone downloads only an image Docker lacks, so a `:latest` kept
 * from an earlier try (or from the original project) would start again instead of TALOS's current one.
 */
let appPulled = false;
async function pullApp(ui: Ui): Promise<void> {
  if (appPulled) return;
  const { code, output } = await streamed(ui, "docker", ["compose", "pull", "--quiet", appService]);
  if (code !== 0) {
    showTail(ui, output);
    throw new SetupError(
      diagnoseCompose(output, process.platform) ?? {
        check: "compose",
        error: t().docker.upFailed(lastLine(output)),
        fix: t().docker.upFix,
      },
    );
  }
  appPulled = true;
}

/** `docker compose up -d`, its output kept for `diagnoseCompose`. */
async function composeUp(ui: Ui, services: string[] = []): Promise<void> {
  if (services.length === 0 || services.includes(appService)) await pullApp(ui);
  const { code, output } = await streamed(ui, "docker", [
    "compose",
    "up",
    "-d",
    "--quiet-pull",
    "--remove-orphans",
    ...services,
  ]);
  if (code === 0) return;
  showTail(ui, output);
  throw new SetupError(
    diagnoseCompose(output, process.platform) ??
      (/unhealthy|dependency failed/i.test(output) ? await whyUnhealthy() : null) ?? {
        check: "compose",
        error: t().docker.upFailed(lastLine(output)),
        fix: t().docker.upFix,
      },
  );
}

/** Compose only says a container is unhealthy: why is in its log, or in a disk too full to write one. */
async function whyUnhealthy(): Promise<Problem | null> {
  if (outOfSpace(await logsOf("postgres"))) return noSpaceProblem(process.platform);
  const problem = diagnoseAppLogs(await logsOf(appService), appService, process.platform);
  if (problem) return problem;
  const free = await dockerFreeMb();
  return free !== null && free < 500 ? noSpaceProblem(process.platform) : null;
}

/**
 * The free space on Docker's own disk, as a container sees it: the same on Linux and in the virtual machine a Mac's or
 * Windows' Docker runs in. Through the updater's small image, which the start downloads anyway; null when it can't say.
 */
async function dockerFreeMb(images?: string[]): Promise<number | null> {
  const probe = (images ?? (await composeImages())).find((ref) => /(^|\/)docker:[^/]*cli/.test(ref));
  if (!probe) return null;
  const run = await exec(
    "docker",
    ["run", "--rm", "--network", "none", "--entrypoint", "df", probe, "-Pk", "/"],
    600_000,
  );
  if (outOfSpace(run.stderr)) return 0;
  return run.code === 0 ? dfAvailableMb(run.stdout) : null;
}

const composeImages = async () => {
  const listed = await exec("docker", ["compose", "config", "--images"], 30_000);
  return listed.code === 0
    ? listed.stdout
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
    : [];
};

/** Before a download that wouldn't fit: only where images are missing, so a machine that has them is never stopped. */
async function checkDiskSpace(ui: Ui) {
  const images = await composeImages();
  const missing: string[] = [];
  for (const ref of images) {
    if ((await exec("docker", ["image", "inspect", "--format", "{{.Id}}", ref], 30_000)).code !== 0) missing.push(ref);
  }
  const need = diskNeededMb(missing);
  if (!need) return;
  ui.wait(t().disk.checking);
  const free = await dockerFreeMb(images);
  if (free !== null && free < need) throw new SetupError(diskProblem(free, need, process.platform));
  if (free !== null) ui.ok(t().disk.free(gigabytes(free)));
}

const logsOf = async (service: string, lines = 80) =>
  (await exec("docker", ["compose", "logs", "--no-color", "--no-log-prefix", "--tail", String(lines), service])).stdout;

const inTailscale = (args: string[], timeoutMs = 20_000) =>
  exec("docker", ["compose", "exec", "-T", "tailscale", "tailscale", ...args], timeoutMs);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Health, and whether an account exists yet, asked inside the app's container whatever port it's published on. */
const APP_PROBE = `const p = process.env.PORT || 3000;
const get = (path) => fetch("http://127.0.0.1:" + p + path).then((r) => r.json());
Promise.all([get("/api/health"), get("/api/app/auth-config"), get("/api/instance").catch(() => ({}))]).then(
  ([health, auth, instance]) =>
    console.log(JSON.stringify({ health, firstRun: auth.firstRun, dougTeam: instance.dougTeamUnavailable, house: instance.houseTexts?.state })),
  () => process.exit(1),
);`;

/** The app's service in the compose file this run uses (`appServiceOf`): set once the file is there. */
let appService = APP_SERVICE;

/** Waits for /api/health, and for `until`; `notYet` is the failure when the app answers but `until` never holds. */
async function waitForApp(timeoutS: number, until: (app: App) => boolean = () => true, notYet?: Problem): Promise<App> {
  const deadline = Date.now() + timeoutS * 1000;
  for (;;) {
    let healthy = false;
    const probe = await exec("docker", ["compose", "exec", "-T", appService, "bun", "-e", APP_PROBE], 20_000);
    if (probe.code === 0) {
      try {
        const app = JSON.parse(probe.stdout) as App;
        healthy = app.health.status === "ok";
        if (healthy && until(app)) return app;
      } catch {
        // Not answering JSON yet.
      }
    } else {
      const problem = diagnoseAppLogs(await logsOf(appService), appService, process.platform);
      if (problem) throw new SetupError(problem);
    }
    if (Date.now() > deadline) {
      throw new SetupError(
        healthy && notYet
          ? notYet
          : {
              check: "app.health",
              error: t().app.healthError(String(timeoutS)),
              fix: t().app.healthFix(appService),
            },
      );
    }
    await sleep(2000);
  }
}

// ── The setup ───────────────────────────────────────────────────────────────

type Env = { read(): string | null; save(content: string): void };

async function run(opts: Options, ui: Ui, image: boolean): Promise<Result> {
  const dir = process.cwd();
  const envPath = join(dir, ".env");
  let content = existsSync(envPath) ? readFileSync(envPath, "utf8") : null;
  const env: Env = {
    read: () => content,
    save(next) {
      try {
        writeFileSync(envPath, next, { mode: 0o600 });
        chmodSync(envPath, 0o600);
      } catch (error) {
        throw new SetupError({
          check: "env",
          error: t().ui.envWriteError(t().ui.envIn(dir), (error as Error).message),
          fix: t().ui.envWriteFix,
        });
      }
      content = next;
    },
  };

  ui.intro();
  if (opts.tailscaleStatus) return finishFromStatus(opts, ui, env);

  const composeFile: string | null = COMPOSE_FILES.find((name) => existsSync(join(dir, name))) ?? null;
  const found = [content !== null ? ".env" : null, composeFile].filter(Boolean).join(t().ui.and);
  // Inside the installer's frame, the folder and Docker were its last lines.
  if (found) ui.note(t().ui.found(found, dir));
  else if (!ui.inherited) ui.note(t().ui.settingUp(dir));
  // The original project's folder stays as it is: before any question, and before .env is written.
  if (composeFile && namesUpstreamImage(readOrNull(join(dir, composeFile)))) {
    throw new SetupError(upstreamFolderProblem(dir));
  }

  const mac = process.platform === "darwin";
  const machine: ThisMachine = {
    platform: process.platform,
    arch: process.arch,
    memory: totalmem(),
    root: process.getuid?.() === 0,
    systemd: existsSync("/run/systemd/system"),
    bpf: /\+BPF_FRAMEWORK\b/.test(spawnSync("systemctl", ["--version"], { encoding: "utf8" }).stdout ?? ""),
    apt: spawnSync("sh", ["-c", "command -v apt-get"], { stdio: "ignore" }).status === 0,
    connected:
      connectedConfig(readOrNull(join(mac ? RUNNER_HOME : SYSTEM_RUNNER_HOME, "config.json"))) ||
      (!mac && connectedConfig(readOrNull(join(SIMPLE_RUNNER_HOME, "config.json")))),
  };
  const offer = computerOffer(machine, content, image, dir);
  // --computer yes where it can't be (as a user other than root on Linux, say) stops before Docker or any question.
  if (opts.computer === "yes" && "problem" in offer) throw new SetupError(offer.problem);

  // Docker before any question: without it nothing below can run.
  const dockerCheck = image ? null : checkDocker();
  if (dockerCheck && "problem" in dockerCheck && !opts.dryRun) throw new SetupError(dockerCheck.problem);
  if (dockerCheck && "label" in dockerCheck && !ui.inherited) ui.ok(dockerCheck.label);
  // A sign-in's container an earlier run left behind (killed, a lost session): its link would still add this server.
  if (dockerCheck && "label" in dockerCheck && !opts.dryRun) await exec("docker", removeLogin(), 30_000);
  // Another program on 3000, often the original project installed beside this one: TALOS takes the next free port
  // instead of failing at `docker compose up` (docs/adr/doug-0044, addendum 2026-12-08).
  const hostPort = image ? null : await freeHostPort(content, composeFile);
  if (hostPort) ui.note(t().ui.portMoved(hostPort));

  // A dry run asks nothing: it lists what the real run would ask.
  const ask = ui.canAsk;
  const listQuestions = opts.dryRun && !opts.json && opts.tailscaleStatus !== "-";
  const questions: string[] = [];
  const current = networkOf(content);
  // This machine alone needs no account anywhere, so nothing stands between a first run and a server that's up. A
  // Tailscale key given without --network says Tailscale (docs/adr/doug-0044, addendum 2026-12-05).
  const byDefault: Network = current ?? (opts.tailscaleKey ? "tailscale" : "local");
  if (listQuestions && !opts.network) {
    questions.push(t().plan.reach(byDefault));
  }
  const network: Network =
    opts.network ??
    (ask
      ? await ui.choose<Network>(
          t().ui.reach,
          [
            { value: "tailscale", label: t().ui.reachTailscale },
            { value: "domain", label: t().ui.reachDomain },
            { value: "local", label: t().ui.reachLocal },
            // Last, so that piped answers 1 to 3 mean the same whatever the .env holds.
            ...(current === "proxy"
              ? [{ value: "proxy" as const, label: t().ui.reachProxy(String(envValue(content, "PUBLIC_URL"))) }]
              : []),
          ],
          byDefault,
        )
      : byDefault);

  const entries: Record<string, string> = secretEntries(content);
  const newSecrets = Object.keys(entries);
  Object.assign(entries, memoryEntries(content, machine.memory));
  // A compose file from before the TALOS name made this install: its names stay (`legacyEntries`).
  const legacy = composeFile !== null && appServiceOf(readOrNull(join(dir, composeFile))) === LEGACY_APP_SERVICE;
  Object.assign(entries, legacyEntries(content, legacy));
  Object.assign(entries, ownImageEntries(content));
  const composeContent = composeFile ? readOrNull(join(dir, composeFile)) : null;
  if (composeTakesUpstreamFallback(composeContent, content)) entries.TALOS_IMAGE = IMAGE;
  if (hostPort) entries.HOST_PORT = hostPort;
  const hostname = opts.hostname ?? tailnetHostname(content, legacy);
  const port = hostPort ?? (envValue(content, "HOST_PORT") || "3000");
  // What people reach it by now, put back if a domain's certificate or Tailscale doesn't come.
  const before = wayBefore(content);
  // Tailscale chosen where it isn't the way in yet: a run stopped from here says how to go on without it.
  const newTailscale = network === "tailscale" && !onTailnet(content);
  let trial: Trial | null = null;
  const settled =
    newTailscale && !opts.dryRun ? ifStopped(ui, () => leaveTailscale(opts, env, trial, before)) : () => {};
  let tailscale: "given" | "env" | "joined" | "ask" | "missing" = "missing";
  let domain: string | null = null;

  if (network === "tailscale") {
    // Written down even when it is the default: the compose file's own default is the old name, kept for servers
    // that joined under it before the setup wrote one.
    if (opts.hostname || !envValue(content, "TS_HOSTNAME")) entries.TS_HOSTNAME = hostname;
    tailscale = opts.tailscaleKey
      ? "given"
      : envValue(content, "TS_AUTHKEY")
        ? "env"
        : isTailnetUrl(envValue(content, "PUBLIC_URL"))
          ? "joined"
          : ask || listQuestions
            ? "ask"
            : "missing";
    let key = opts.tailscaleKey ?? null;
    if (tailscale === "ask" && ask) {
      // A person at a terminal can sign in with a link instead, once Tailscale runs (`signInByLink`).
      const byLink = ui.interactive && !image && opts.start;
      tailscaleSteps(ui, hostname, byLink);
      key = await ui.ask(byLink ? t().tailscale.askKeyOrLink : t().tailscale.askKey, {
        secret: true,
        placeholder: byLink ? t().tailscale.enterIsLink : "tskey-auth-…",
        ...(byLink ? { optional: t().tailscale.withLink } : { missing: noKey(opts) }),
        validate: tailscaleKeyProblem,
      });
    }
    if (key) Object.assign(entries, tailscaleKeyEntries(key, opts.tailscaleTag, envValue(content, "TS_EXTRA_ARGS")));
    if (tailscale === "missing" && !opts.dryRun) throw new SetupError(noKey(opts));
  } else if (network === "domain") {
    const missing = { check: "domain", error: t().ui.domainMissing, fix: t().ui.domainMissingFix };
    // Asked again even with one in .env, which Enter keeps: a domain typed wrong, whose certificate never came, is
    // changed by running the setup again.
    const kept = envValue(content, "DOMAIN") || null;
    domain = opts.domain ?? null;
    if (!domain && listQuestions) questions.push(t().plan.domain);
    if (!domain && ask) {
      const record = t().ui.domainRecord(t().certificate.thisAddress(await publicAddress()));
      const answer = await ui.ask(t().ui.domainAsk, {
        label: t().ui.domainLabel,
        placeholder: "chat.example.com",
        ...(kept ? { initial: kept } : {}),
        description: [...(kept ? [t().ui.domainKept(kept)] : []), record, t().ui.domainPorts],
        missing,
        validate: (v) => domainProblem(normalizeDomain(v)),
      });
      domain = normalizeDomain(answer);
    }
    domain ??= kept;
    if (!domain && !opts.dryRun) throw new SetupError(missing);
  }
  const way = wayIn(hostPort ? upsertEnv(content ?? "", { HOST_PORT: hostPort }) : content, network, domain);
  Object.assign(entries, way.entries);
  const stop = stopCommand(content, way.profile);

  const preset = emailPreset(opts, content);
  if (listQuestions && preset === null) questions.push(t().plan.email);
  const email = await emailEntries(opts, ui, preset, content, network, domain, entries);
  const sender = senderFollows({ content, network, domain, given: opts.emailFrom, asked: entries.EMAIL_FROM });
  Object.assign(entries, sender.entries);
  // Put back with the way in where this run's domain doesn't go live: nobody verified a sender at it.
  const senderWas = senderBefore(content);

  const files = computerFiles(mac, homedir(), RUNNER_HOME, !("problem" in offer) && offer.simple);
  const asked = listQuestions ? questions : null;
  const computer = await chooseComputer(opts, ui, {
    offer,
    content,
    installed: installedCommands(readOrNull(files.service)),
    server: appOnThisMachine(content),
    tokenFile: join(dir, HOST_TOKEN_FILE),
    questions: asked,
    entries,
  });
  const checks =
    computer.state === "on"
      ? checkRequirements({
          mac: computer.mac,
          simple: computer.simple,
          arch: process.arch,
          exists: existsSync,
          home: homedir(),
          refused: pastaRefused(),
        })
      : [];
  const requirements = await chooseRequirements(opts, ui, checks, asked);
  const telemetry = await chooseTelemetry(opts, ui, content, asked, entries);
  // Checked with TypeSafe before anything is written: a key it refuses stops the setup here.
  const jev = await jevStep({ flag: opts.typesafeKey, content, dryRun: opts.dryRun, check: (key) => checkJevKey(key) });
  if ("problem" in jev) throw new SetupError(jev.problem);
  Object.assign(entries, jev.entries);
  // A managed install's (doug-0055): written before the app's first start, so only the owner link makes the owner.
  Object.assign(entries, managedEntries(content, opts));
  if (jev.said?.ok) ui.ok(jev.said.text);
  else if (jev.said) ui.warn(jev.said.text);
  const choices: Choices = { computer, requirements, telemetry: telemetry.value, jev: jev.value };

  const plan = planSteps({
    docker: dockerCheck && "problem" in dockerCheck ? `${dockerCheck.problem.error} ${dockerCheck.problem.fix}` : null,
    questions,
    envExists: content !== null,
    newSecrets,
    network,
    publicUrl: { now: envValue(content, "PUBLIC_URL"), next: way.entries.PUBLIC_URL ?? null },
    stop,
    hostname,
    tailscale,
    domain,
    email,
    computer,
    requirements: { present: checks.filter((c) => c.present).map((c) => c.id), install: requirements },
    telemetry,
    jev: jev.value,
    compose: composeFile,
    start: opts.start,
    image,
  });
  if (opts.ownerClaim) {
    // With the owner link's hash in .env the server has no first run to guard: it goes live on its domain at once.
    const tunnel = plan.indexOf(t().plan.owner);
    if (tunnel >= 0) plan.splice(tunnel, 1);
    plan.push(t().plan.ownerClaim);
  }
  if (opts.invite) plan.push(t().plan.invite);
  if (opts.operatorPort) {
    const published = envValue(content, "OPERATOR_API_TOKEN") ? t().plan.operatorKept : t().plan.operatorMade;
    plan.push(published(opts.operatorPort, overrideFileOf(composeFile ?? "docker-compose.yml")));
  }
  if (opts.dryRun) {
    ui.list(t().plan.title, plan);
    ui.ending = "";
    return { ok: true, dryRun: true, network, ...results(choices), plan };
  }

  const wanted = upsertEnv(withNetworkProfile(content ?? envHeader(), way.profile), entries);
  // A Tailscale that isn't the way in yet is tried before .env says it.
  if (newTailscale && opts.start && !image) trial = tailscaleTrial(env, wanted);
  else env.save(wanted);
  const written = Object.keys(entries).filter(
    (key) => key !== "TS_EXTRA_ARGS" && key !== SENDER_DOMAIN_KEY && !(trial && TAILSCALE_WAY.includes(key)),
  );
  ui.ok(written.length ? t().ui.envWritten(written.join(", ")) : t().ui.envKept);
  if (sender.moved) ui.ok(t().ui.senderMoved(String(entries.EMAIL_FROM), sender.moved));
  else if (sender.kept) ui.note(t().ui.senderKept(sender.kept, String(domain)));
  const tokenFile = join(dir, HOST_TOKEN_FILE);
  if (computer.state === "on") {
    // Written again each run, from .env: the server reads the token there, the agents' computer here.
    saveSecret(tokenFile, envValue(env.read(), "HOST_COMPUTER_TOKEN") ?? "");
  } else if (computer.state === "off" && computer.wasOn) {
    rmSync(tokenFile, { force: true });
    ui.note(t().computer.removing);
    // The offer's `simple` is false where it ends in a problem (not root, say): the machine itself says which it is.
    const simple = !mac && !machine.bpf;
    const { command } = computerFiles(mac, homedir(), RUNNER_HOME, simple);
    ui.command(removeComputerCommand({ mac, simple, root: Boolean(machine.root), command }));
  }

  await ensureComposeFile(ui, dir, composeFile, network);
  appService = appServiceOf(readOrNull(join(dir, composeFile ?? "docker-compose.yml")));
  if (opts.operatorPort) publishOperator(ui, dir, composeFile ?? "docker-compose.yml", opts.operatorPort, env.read());

  if (image || !opts.start) return printCommands(opts, ui, image, network, domain, content, stop, choices);
  ui.gap();
  await checkDiskSpace(ui);
  if (network === "domain") {
    // Before anything is taken down: a domain that can't go live leaves the way in of before untouched.
    try {
      await checkDomain(ui, domain as string);
    } catch (error) {
      putBack(ui, env, before, senderWas);
      throw error;
    }
  }
  if (stop) {
    const command = stop.join(" ");
    ui.wait(t().ui.removing(command));
    const removed = await exec("docker", stop, 120_000);
    if (removed.code !== 0) {
      throw new SetupError({
        check: "compose",
        error: t().ui.removeError(command, removed.stderr.trim().split("\n").pop() ?? ""),
        fix: t().ui.removeFix(command),
      });
    }
    ui.ok(t().ui.removed(command));
  }
  if (network === "tailscale") return startTailscale(opts, ui, env, choices, trial, before, settled);
  if (network === "domain") return startDomain(opts, ui, domain as string, env, choices, before, senderWas);
  ui.wait(t().app.starting, t().app.startingDetail);
  await composeUp(ui);
  const app = await waitForApp(opts.timeout);
  ui.ok(t().app.up(app.health.version ?? ""));
  return finish(ui, network, envValue(env.read(), "PUBLIC_URL") ?? `http://localhost:${port}`, app, null, choices);
}

/** The way in and the sender of before a run whose domain didn't go live, where there were any. */
function putBack(ui: Ui, env: Env, before: Record<string, string> | null, senderWas: Record<string, string> | null) {
  if (!before && !senderWas) return;
  const from = envValue(env.read(), "EMAIL_FROM");
  env.save(upsertEnv(env.read() ?? "", { ...before, ...senderWas }));
  if (senderWas?.EMAIL_FROM && senderWas.EMAIL_FROM !== from) ui.note(t().ui.senderBack(senderWas.EMAIL_FROM));
}

/**
 * How long the end waits for a server still opening the Doug team before saying it didn't: past the half minute a
 * registration at talos.app may take where a firewall swallows it.
 */
const DOUG_TEAM_WAIT_S = 35;

/** The app once it is done opening the Doug team, or waited for long enough. */
async function dougTeamNow(app: App): Promise<App> {
  let now = app;
  const deadline = Date.now() + DOUG_TEAM_WAIT_S * 1000;
  while (now.dougTeam === "opening" && Date.now() < deadline) {
    await sleep(2000);
    now = await waitForApp(DOUG_TEAM_WAIT_S).catch(() => now);
  }
  return now;
}

/** What this run decided beyond the way in, carried to the end. */
interface Choices {
  computer: ComputerPlan;
  /** What the run installs for the agents (`--requirements`). */
  requirements: Requirement[];
  telemetry: OnOff;
  jev: JevChoice;
  /** What became of the agents' computer's box, once the computer was set up. */
  box?: ReturnType<typeof boxSaid>;
}

const results = (c: Choices) => ({
  computer: c.computer.state,
  requirements: c.requirements,
  telemetry: c.telemetry,
  jev: c.jev,
});

/**
 * `--operator-port`: the compose override that publishes the operator API on this machine's loopback (doug-0055).
 * Written again only when it changes; an override the setup didn't write is the person's own, and stays.
 */
function publishOperator(ui: Ui, dir: string, composeFile: string, port: string, content: string | null) {
  const name = overrideFileOf(composeFile);
  const file = join(dir, name);
  const inside = envValue(content, "OPERATOR_API_PORT") || "3001";
  const body = operatorOverride(port, inside, appService);
  const now = readOrNull(file);
  if (now === body) return;
  if (now !== null && !now.startsWith(OVERRIDE_MARK)) {
    throw new SetupError({
      check: "compose.override",
      error: t().ui.overrideError(name),
      fix: t().ui.overrideFix(`127.0.0.1:${port}:${inside}`, appService),
    });
  }
  writeFileSync(file, body);
  ui.ok(t().ui.override(name, port));
}

/** A file readable by its owner only, like .env. */
function saveSecret(file: string, content: string) {
  try {
    writeFileSync(file, content, { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch (error) {
    throw new SetupError({
      check: "env",
      error: t().ui.envWriteError(file, (error as Error).message),
      fix: t().ui.envWriteFix,
    });
  }
}

/** A yes/no question's answer: asked on a terminal, listed in a dry run's plan, else its default. */
async function yesOrNo(ui: Ui, questions: string[] | null, listed: string, yes: boolean, ask: () => Promise<boolean>) {
  if (questions) {
    questions.push((yes ? t().plan.unlessYes : t().plan.unlessNo)(listed));
    return yes;
  }
  return ui.canAsk ? ask() : yes;
}

/** The agents' computer, as `decideComputer` says: this machine, by default where it can be. */
async function chooseComputer(
  opts: Options,
  ui: Ui,
  c: Omit<Parameters<typeof decideComputer>[0], "answers" | "computer" | "commands"> & {
    /** A dry run's list: the questions go there, and their defaults are taken. */
    questions: string[] | null;
    entries: Record<string, string>;
  },
): Promise<ComputerPlan> {
  const answers: { on?: boolean; commands?: boolean } = {};
  for (;;) {
    const next = decideComputer({ ...c, computer: opts.computer, commands: opts.computerCommands, answers });
    if ("problem" in next) throw new SetupError(next.problem);
    if ("plan" in next) {
      Object.assign(c.entries, next.entries);
      if (next.plan.state === "skipped") ui.note(t().computer.skipped(next.plan.why));
      return next.plan;
    }
    const mac = !("problem" in c.offer) && c.offer.mac;
    const simple = !("problem" in c.offer) && c.offer.simple;
    const words = t().computer;
    if (next.ask === "computer") {
      const why = !mac && !("problem" in c.offer) && c.offer.why ? [c.offer.why] : [];
      const what = mac ? words.thisMac : words.thisMachine;
      answers.on = await yesOrNo(
        ui,
        c.questions,
        simple ? words.listedSimple(what, SIMPLE_USER) : words.listed(what),
        next.yes,
        () =>
          ui.confirm(
            words.title,
            mac ? words.askMac : simple ? words.askSimple : words.ask,
            next.yes,
            mac ? [words.whyMac] : simple ? [...simpleModeWhy(), ...why] : [words.why, ...why],
          ),
      );
    } else {
      answers.commands = await yesOrNo(ui, c.questions, words.commandsListed, next.yes, () =>
        ui.confirm(words.commandsTitle, words.commandsAsk, next.yes, [words.commandsWhy]),
      );
    }
  }
}

/**
 * What the agents need here (`checkRequirements`): what's there is said, and the missing ones the computer's own
 * installer doesn't bring are asked about together, yes by default (`--requirements` answers all; without a terminal, yes).
 */
async function chooseRequirements(
  opts: Options,
  ui: Ui,
  checks: RequirementCheck[],
  questions: string[] | null,
): Promise<Requirement[]> {
  if (checks.length === 0) return [];
  const askable = askableRequirements(checks);
  if (opts.requirements) return askable.filter((c) => opts.requirements?.includes(c.id)).map((c) => c.id);
  const present = announced(checks.filter((c) => c.present));
  if (present.length && !questions) ui.ok(t().requirements.present(present.map(shortName).join(", ")));
  if (askable.length === 0) return [];
  const all = askable.map((c) => c.id);
  // One question for the lot: five in a row ask a person what nobody knows to answer apart.
  const listed = t().requirements.listed(askable.map((c) => c.label).join(", "));
  const yes = await yesOrNo(ui, questions, listed, true, () =>
    ui.confirm(
      t().requirements.title,
      t().requirements.ask,
      true,
      askable.map((c) => `· ${c.label}`),
    ),
  );
  return yes ? all : [];
}

/** The usage statistics, as `decideTelemetry` says: asked once, then .env keeps `TELEMETRY=on|off`. */
async function chooseTelemetry(
  opts: Options,
  ui: Ui,
  content: string | null,
  questions: string[] | null,
  entries: Record<string, string>,
): Promise<{ value: OnOff; kept: boolean }> {
  const first = decideTelemetry({ ...(opts.telemetry ? { flag: opts.telemetry } : {}), content });
  const decision = first.ask
    ? decideTelemetry({
        content,
        answer: await yesOrNo(ui, questions, t().telemetry.listed, true, () =>
          ui.confirm(t().telemetry.title, t().telemetry.ask, true, [t().telemetry.text.join(" ")]),
        ),
      })
    : first;
  Object.assign(entries, decision.entries);
  return { value: decision.value, kept: decision.kept };
}

function tailscaleSteps(ui: Ui, hostname: string, byLink: boolean) {
  const words = t().tailscale;
  ui.list(words.introTitle, [words.intro(hostname)], "plain");
  if (byLink) {
    ui.list(words.twoWays, [words.byLink, words.byKey(TS.keys)], "bullets");
    return;
  }
  ui.list(
    words.console,
    [words.consoleDns(TS.dns), (ui.interactive ? words.consoleKeys : words.consoleKeysFlag)(TS.keys)],
    "numbered",
  );
}

/** No key where nobody can sign in with a link: said with the way to install without Tailscale, since nothing started. */
function noKey(opts: Options): Problem {
  const { check, error, fix } = PROBLEMS.keyMissing;
  return { check, error, fix: `${fix} ${t().tailscale.orLocal(setupCommand(opts, "--network local"))}` };
}

function emailPreset(opts: Options, content: string | null): EmailChoice | "set" | null {
  if (opts.email) return opts.email;
  if (opts.smtpUrl) return "smtp";
  if (opts.emailApiKey) return "api";
  return envValue(content, "SMTP_URL") || envValue(content, "MILLIONSEND_API_KEY") ? "set" : null;
}

async function emailEntries(
  opts: Options,
  ui: Ui,
  preset: EmailChoice | "set" | null,
  content: string | null,
  network: Network,
  domain: string | null,
  entries: Record<string, string>,
): Promise<EmailChoice | "set"> {
  const choice: EmailChoice | "set" =
    preset ??
    (ui.canAsk
      ? await ui.choose(
          t().ui.email,
          [
            { value: "skip", label: t().ui.emailSkip },
            { value: "smtp", label: t().ui.emailSmtp },
            { value: "api", label: t().ui.emailApi },
          ],
          "skip",
        )
      : "skip");
  // One kept in .env is only said: a run that updates the server never stops on it.
  const kept = choice === "set" ? envValue(content, "SMTP_URL") : null;
  if (kept && !opts.dryRun && smtpUrlProblem(kept) === null) {
    const problem = await testSmtp(ui, kept);
    if (problem) ui.warn(t().smtp.kept(problem.error, problem.fix));
  }
  if (choice === "skip" || choice === "set" || opts.dryRun) return choice;
  const value = (given: string | undefined, flag: string, question: string, o: AskOptions) => {
    const missing = { check: "email", error: t().ui.emailMissing(question, choice), fix: t().ui.pass(flag) };
    if (given) return Promise.resolve(given);
    if (!ui.canAsk) throw new SetupError(missing);
    return ui.ask(question, { ...o, missing });
  };
  if (choice === "smtp") {
    let url = await value(opts.smtpUrl, "--smtp-url", t().ui.smtpUrl, {
      secret: true,
      validate: smtpUrlProblem,
    });
    // Taken only once the server answers and takes the sign-in; asked again, or left for later, where someone can answer.
    for (;;) {
      const problem = await testSmtp(ui, url);
      if (!problem) break;
      if (!ui.interactive) throw new SetupError({ ...problem, fix: `${problem.fix} ${t().smtp.skipFix}` });
      ui.fail(problem);
      url = await ui.ask(t().smtp.again, { secret: true, optional: t().smtp.skipped, validate: smtpUrlProblem });
      if (!url) return "skip";
    }
    entries.SMTP_URL = url;
  } else {
    entries.MILLIONSEND_API_KEY = await value(opts.emailApiKey, "--email-api-key", t().ui.apiKey, { secret: true });
    const url =
      opts.emailApiUrl ??
      (ui.canAsk
        ? await ui.ask(t().ui.apiAddress, { initial: DEFAULT_EMAIL_API_URL, validate: httpUrlProblem })
        : null);
    if (url && url !== DEFAULT_EMAIL_API_URL) entries.MILLIONSEND_API_URL = url;
  }
  // A sender .env already has stays as written. Without one, mail goes out as ping@ the server's own host, which no
  // provider verifies for a ts.net name or localhost.
  if (!envValue(content, "EMAIL_FROM")) {
    const fallback = senderFor(network, domain);
    entries.EMAIL_FROM = await value(
      opts.emailFrom ?? (ui.canAsk ? undefined : fallback),
      "--email-from",
      t().ui.sender,
      {
        placeholder: senderAt("example.com"),
        validate: emailFromProblem,
        ...(fallback ? { initial: fallback } : {}),
      },
    );
  }
  return choice;
}

async function testSmtp(ui: Ui, url: string): Promise<Problem | null> {
  ui.wait(t().smtp.testing);
  const problem = await checkSmtp(url);
  if (!problem) ui.ok(t().smtp.passed);
  return problem;
}

async function ensureComposeFile(ui: Ui, dir: string, file: string | null, network: Network) {
  const service = network === "tailscale" ? "tailscale" : network === "domain" ? "caddy" : null;
  const content = file ? readFileSync(join(dir, file), "utf8") : null;
  if (file && (!service || new RegExp(`^ {2}${service}:`, "m").test(content ?? ""))) return;
  if (file) {
    const outdated = {
      check: "compose",
      error: t().ui.outdatedError(file, String(service)),
      fix: t().ui.outdatedFix(COMPOSE_URL),
    };
    if (!ui.interactive) throw new SetupError(outdated);
    const yes = await ui.confirm(outdated.error, t().ui.outdatedAsk, true);
    if (!yes) throw new SetupError(outdated);
  }
  ui.wait(t().ui.downloading(file ?? "docker-compose.yml"));
  const download = async (url: string) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.text();
    if (!isComposeFile(body)) throw new Error(t().ui.notCompose);
    return body;
  };
  let body: string;
  try {
    body = await download(COMPOSE_URL).catch(async (primaryError) => {
      try {
        return await download(LEGACY_COMPOSE_URL);
      } catch {
        throw primaryError;
      }
    });
  } catch (error) {
    throw new SetupError({
      check: "compose.download",
      error: t().ui.composeError((error as Error).message),
      fix: t().ui.composeFix(COMPOSE_URL),
    });
  }
  // Over the outdated file itself: Compose keeps reading a compose.yaml next to a newer docker-compose.yml.
  writeFileSync(join(dir, file ?? "docker-compose.yml"), body);
  ui.ok(t().ui.downloaded(file ?? "docker-compose.yml"));
}

/** Inside the image, or with --no-start: the commands that finish the job. */
function printCommands(
  opts: Options,
  ui: Ui,
  image: boolean,
  network: Network,
  domain: string | null,
  content: string | null,
  stop: string[] | null,
  choices: Choices,
): Result {
  const port = envValue(content, "HOST_PORT") || "3000";
  // Inside the image there is no locale to read: a language asked for by name goes on to the next command.
  const language = opts.lang ? ` --lang ${opts.lang}` : "";
  const setup = `docker run --rm -i --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ${appImageOf(content)} setup${language}`;
  const words = t().ui;
  const start =
    image && network === "tailscale"
      ? [
          words.startTailscale,
          words.writeAddress(
            `docker compose exec -T tailscale tailscale status --json | ${setup} --tailscale-status -`,
          ),
          words.startWithAddress,
        ]
      : image && network === "domain"
        ? [
            "docker compose up -d",
            ...privateStart({ domain: domain as string, port, ssh: sshTarget(process.env) }).steps,
            words.thenDomain(String(domain)),
          ]
        : [
            "docker compose up -d",
            ...(image ? [] : [choices.computer.state === "on" ? words.againComputer : words.again]),
          ];
  const commands = [...(stop ? [words.stopCommand(stop.join(" "))] : []), ...start];
  ui.list(words.commandsTitle, commands, "numbered");
  ui.ending = "";
  return { ok: true, network, started: false, ...results(choices), nextSteps: commands };
}

/** The .env lines that make Tailscale the way in, and what joins it. */
const TAILSCALE_WAY = ["COMPOSE_PROFILES", "DOMAIN", "TS_AUTHKEY", "TS_EXTRA_ARGS"];

type Trial = Env & { keep(): void; drop(): void };

/**
 * A Tailscale that isn't the way in yet, tried before .env says it: Compose reads its lines from the environment,
 * where they win over the file, and the file gets them (`keep`) once this server is on the tailnet. A run stopped
 * before that leaves nothing the next one would take as chosen (docs/adr/doug-0044, addendum 2026-12-05).
 */
function tailscaleTrial(env: Env, wanted: string): Trial {
  const exported = TAILSCALE_WAY.map((key) => [key, process.env[key]] as const);
  let pending: Record<string, string> | null = {};
  const trial: Trial = {
    read: () => (pending ? upsertEnv(env.read() ?? "", pending) : env.read()),
    save(next) {
      if (!pending) return env.save(next);
      const file = env.read();
      const lines: Record<string, string> = {};
      for (const [key, value] of envEntries(next)) {
        if (TAILSCALE_WAY.includes(key)) {
          pending[key] = value;
          process.env[key] = value;
        } else if (value !== envValue(file, key)) lines[key] = value;
      }
      env.save(upsertEnv(file ?? envHeader(), lines));
    },
    keep() {
      if (!pending) return;
      const all = trial.read() as string;
      trial.drop();
      env.save(all);
    },
    drop() {
      pending = null;
      for (const [key, value] of exported) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    },
  };
  trial.save(wanted);
  return trial;
}

/** `trial`: Tailscale wasn't the way in before this run, so one that doesn't come up leaves TALOS up without it. */
async function startTailscale(
  opts: Options,
  ui: Ui,
  env: Env,
  choices: Choices,
  trial: Trial | null,
  before: Record<string, string> | null,
  /** Called once a stopped run has nothing of Tailscale's left to take back. */
  settled: () => void,
): Promise<Result> {
  let up: { app: App; url: string; keyExpiry: string | null };
  try {
    up = await bringUpTailscale(opts, ui, trial ?? env, () => trial?.keep());
  } catch (error) {
    if (!(error instanceof SetupError) || !trial) throw error;
    trial.drop();
    return withoutTailscale(opts, ui, env, choices, before, error.problem, settled);
  }
  settled();
  return finish(ui, "tailscale", up.url, up.app, up.keyExpiry, choices);
}

/** From Tailscale's container to TALOS answering at its tailnet address; `joined` once the server is on it. */
async function bringUpTailscale(opts: Options, ui: Ui, env: Env, onJoined: () => void) {
  if (ui.interactive && !envValue(env.read(), "TS_AUTHKEY") && !isTailnetUrl(envValue(env.read(), "PUBLIC_URL"))) {
    await signInByLink(opts, ui, env);
  }
  ui.wait(t().tailscale.starting);
  await composeUp(ui, ["tailscale"]);
  const joined = await joinTailnet(opts, ui, env);
  ui.ok(t().tailscale.joined(new URL(joined.url).host));
  savePublicUrl(ui, env, joined.url);
  onJoined();

  ui.wait(t().app.starting, t().app.startingDetail);
  await composeUp(ui);
  const tailnet = await joinTailnet(opts, ui, env);
  // A new TS_HOSTNAME is set only once the node is back on the tailnet under its old name.
  if (tailnet.url !== joined.url) {
    ui.ok(t().tailscale.renamed(new URL(tailnet.url).host));
    savePublicUrl(ui, env, tailnet.url);
    ui.wait(t().app.starting);
    await composeUp(ui);
  }
  const host = new URL(tailnet.url).host;
  await ensureServe(opts, ui, env, host);
  await waitForCertificate(opts, ui, host);
  ui.ok(t().tailscale.certificateReady);
  ui.wait(t().app.waiting);
  const app = await waitForApp(opts.timeout);
  ui.ok(t().app.up(app.health.version ?? ""));
  return { app, url: tailnet.url, keyExpiry: tailnet.keyExpiry };
}

/** Tailscale's containers: the sign-in's own, and the service. */
const tailscaleRemovals = () => [removeLogin(), ["compose", "--profile", "tailscale", "rm", "-sf", "tailscale"]];

/** Tailscale given up with the run (Ctrl-C): what it started goes, .env says the way in of before, and how to go on. */
function leaveTailscale(opts: Options, env: Env, trial: Trial | null, before: Record<string, string> | null): string[] {
  if (trial) {
    trial.drop();
    for (const args of tailscaleRemovals()) docker(args, 60_000);
    env.save(withoutTailnet(env.read() ?? "", before));
  }
  const words = t().tailscale;
  return before && !before.COMPOSE_PROFILES?.includes("tailscale")
    ? [words.canceledBefore(setupCommand(opts))]
    : [words.canceledWithout(setupCommand(opts, "--network local"))];
}

/**
 * A Tailscale that didn't come up (nobody signed in, a refused key, a certificate that never came): its containers go,
 * .env gets the way in of before or this machine alone, TALOS and the agents' computer are set up, and the screen ends
 * on what failed and how to try again. `withoutDomain`'s way, for Tailscale.
 */
async function withoutTailscale(
  opts: Options,
  ui: Ui,
  env: Env,
  choices: Choices,
  before: Record<string, string> | null,
  problem: Problem,
  settled: () => void,
): Promise<Result> {
  ui.warn(t().tailscale.goingOn(problem.error));
  for (const args of tailscaleRemovals()) await exec("docker", args, 120_000);
  env.save(withoutTailnet(env.read() ?? "", before));
  settled();
  ui.wait(t().app.starting, t().app.startingDetail);
  await composeUp(ui);
  const app = await waitForApp(opts.timeout);
  ui.ok(t().app.up(app.health.version ?? ""));
  const port = envValue(env.read(), "HOST_PORT") || "3000";
  const url = envValue(env.read(), "PUBLIC_URL") || `http://localhost:${port}`;
  const network: Network = networkOf(env.read()) ?? "local";
  const result = await finish(ui, network, url, app, null, choices);
  ui.fail(problem);
  const words = t().tailscale;
  const here =
    network === "local"
      ? words.upHere(url, sshTunnel(new URL(url).port || "80", sshTarget(process.env)))
      : words.upBefore(url);
  const again = words.again(
    setupCommand(opts, `--network tailscale${ui.interactive ? "" : " --tailscale-key tskey-auth-…"}`),
  );
  ui.list(words.laterTitle, [here, again], "plain");
  // One ending, not two: it just said TALOS is up, so it doesn't close with "Stopped".
  ui.endingFailed = words.endsWithout;
  return { ...result, ok: false, ...problem, fix: `${problem.fix} ${plainStep(again)}` };
}

/** The installer's command that runs the setup again in this folder with `flags`. */
function setupCommand(opts: Options, flags = ""): string {
  const lang = opts.lang ? ` --lang ${opts.lang}` : "";
  return `curl -fsSL ${INSTALL_URL} | sh -s -- --dir ${quoteEnvValue(process.cwd())}${lang} ${flags}`.trimEnd();
}

/** PUBLIC_URL is the address Tailscale gives; the key goes, since the state volume keeps the node logged in. */
function savePublicUrl(ui: Ui, env: Env, url: string) {
  const current = env.read() ?? "";
  env.save(upsertEnv(current, { PUBLIC_URL: url, ...(envValue(current, "TS_AUTHKEY") ? { TS_AUTHKEY: "" } : {}) }));
  ui.ok(`.env: PUBLIC_URL=${url}`);
}

const LOGIN_CONTAINER = "talos-tailscale-login";
const removeLogin = () => ["rm", "-f", LOGIN_CONTAINER];
const LOGIN_SOCKET = "--socket=/tmp/tailscaled.sock";

/**
 * Joins the tailnet with Tailscale's sign-in link instead of a key, on the node's state volume. In a container of its
 * own: the service's entrypoint gives `tailscale up` 60 seconds, then restarts with another link, which nobody who
 * still has to make an account can beat.
 */
async function signInByLink(opts: Options, ui: Ui, env: Env) {
  const failed = (why: string): SetupError =>
    new SetupError({
      check: "tailscale.login",
      error: t().tailscale.linkError(why),
      fix: t().tailscale.linkFix(TS.keys),
    });
  ui.wait(t().tailscale.gettingLink);
  await exec("docker", ["compose", "stop", "tailscale"], 60_000);
  await exec("docker", removeLogin(), 30_000);
  // Stopped from here, the container would live on with a sign-in link that still adds this server.
  const gone = ifStopped(ui, () => {
    docker(removeLogin(), 30_000);
    return [];
  });
  const run = ["compose", "run", "-d", "--rm", "--no-deps", "--name", LOGIN_CONTAINER, "--entrypoint", "tailscaled"];
  const daemon = ["tailscale", "--tun=userspace-networking", "--statedir=/var/lib/tailscale", LOGIN_SOCKET];
  const inside = ["exec", LOGIN_CONTAINER, "tailscale", LOGIN_SOCKET];
  try {
    const started = await exec("docker", [...run, ...daemon], 300_000);
    if (started.code !== 0) throw failed(lastLine(started.stderr));
    const minutes = Math.max(15, Math.ceil(opts.timeout / 60));
    const deadline = Date.now() + minutes * 60_000;
    const linkBy = Date.now() + 60_000;
    let asked = false;
    let shown = "";
    for (;;) {
      const status = await exec("docker", [...inside, "status", "--json"], 20_000);
      const login = readTailscaleLogin(status.stdout);
      if (login.kind === "in") break;
      if (login.kind === "login" && !asked) {
        asked = true;
        const up = tailscaleUpArgs(
          envValue(env.read(), "TS_HOSTNAME") || DEFAULT_HOSTNAME,
          envValue(env.read(), "TS_EXTRA_ARGS"),
        );
        await exec("docker", ["exec", "-d", ...inside.slice(1), ...up], 20_000);
      }
      if (login.kind === "login" && login.url && login.url !== shown) {
        shown = login.url;
        ui.ok(t().tailscale.linkReady);
        ui.heading(t().tailscale.linkHeading);
        ui.command(login.url);
        ui.gap();
        ui.qr(login.url);
        ui.note(t().tailscale.linkNote);
        ui.wait(t().tailscale.waitingSignIn(String(minutes)));
      }
      if (!shown && Date.now() > linkBy) {
        throw failed(lastLine((await exec("docker", ["logs", "--tail", "5", LOGIN_CONTAINER], 20_000)).stderr));
      }
      if (Date.now() > deadline) {
        throw new SetupError({
          check: "tailscale.login",
          error: t().tailscale.nobodySignedIn(String(minutes)),
          fix: t().tailscale.newLinkFix,
        });
      }
      await sleep(2000);
    }
    ui.ok(t().tailscale.signedIn);
  } finally {
    await exec("docker", ["stop", LOGIN_CONTAINER], 30_000);
    await exec("docker", removeLogin(), 30_000);
    gone();
  }
}

/** Waits for the tailnet; on a terminal, a refused or missing key is asked for again, or a sign-in link given. */
async function joinTailnet(opts: Options, ui: Ui, env: Env): Promise<{ url: string; keyExpiry: string | null }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await waitForTailnet(opts, ui, Boolean(envValue(env.read(), "TS_AUTHKEY")));
    } catch (error) {
      if (!(error instanceof SetupError) || error.problem.check !== "tailscale.key" || !ui.interactive || attempt > 3) {
        throw error;
      }
      ui.fail(error.problem);
      const key = await ui.ask(t().tailscale.askNewKeyOrLink, {
        secret: true,
        placeholder: t().tailscale.enterIsLink,
        optional: t().tailscale.withLink,
        validate: tailscaleKeyProblem,
      });
      const current = env.read() ?? "";
      const extra = envValue(current, "TS_EXTRA_ARGS");
      if (key) env.save(upsertEnv(current, tailscaleKeyEntries(key, opts.tailscaleTag, extra)));
      else {
        env.save(upsertEnv(current, linkEntries(current, extra)));
        await signInByLink(opts, ui, env);
      }
      ui.wait(t().tailscale.starting);
      await composeUp(ui, ["tailscale"]);
    }
  }
}

async function waitForTailnet(
  opts: Options,
  ui: Ui,
  hasKey: boolean,
): Promise<{ url: string; keyExpiry: string | null }> {
  // A person switching a setting on or approving the server gets time to find the page.
  const deadline = Date.now() + (ui.interactive ? Math.max(opts.timeout, 900) : opts.timeout) * 1000;
  let said = "";
  for (;;) {
    const status = await inTailscale(["status", "--json"]);
    const state = status.code === 0 ? readTailscaleStatus(status.stdout) : null;
    if (state?.kind === "ready") return state;
    // A tailnet setting someone can switch on while this waits; without a terminal, say it at once.
    const setting = state?.kind === "problem" ? state.problem : null;
    if (setting && !ui.interactive) throw new SetupError(setting);
    const logged = setting ? null : diagnoseTailscaleLogs(await logsOf("tailscale"), opts.tailscaleTag);
    // The log keeps what an earlier try said: HTTPS off is a setting the status reads again, and waits for.
    const later = ui.interactive && logged !== null && logged !== "approval" && logged.check === PROBLEMS.https.check;
    if (logged && logged !== "approval" && !later) throw new SetupError(logged);
    if (state?.kind === "waiting" && state.reason === "login" && !hasKey) throw new SetupError(PROBLEMS.keyMissing);
    const approval = (state?.kind === "waiting" && state.reason === "approval") || logged === "approval";
    // What a person has to do goes above the spinner, once; the spinner says what it waits for.
    const words = t().tailscale;
    const note = setting
      ? { title: setting.error, lines: [setting.fix, words.settingGoesOn], label: words.waitingSetting }
      : approval
        ? { title: words.waitingApproval, lines: [words.approvalStep(TS.machines)], label: words.waitingApproval }
        : null;
    ui.wait(note?.label ?? words.waitingJoin);
    if (note && note.title !== said) {
      ui.list(note.title, note.lines, "plain");
      said = note.title;
    }
    if (Date.now() > deadline) {
      throw new SetupError(
        setting ??
          (approval
            ? PROBLEMS.approval
            : {
                check: "tailscale.timeout",
                error: words.joinTimeout,
                fix: words.joinTimeoutFix,
              }),
      );
    }
    await sleep(2000);
  }
}

/**
 * The HTTPS proxy comes from the compose file's serve config, applied once the node knows its name. A node
 * that joined while HTTPS was still off in the tailnet may hold an empty one: a restart applies it again.
 */
async function ensureServe(opts: Options, ui: Ui, env: Env, host: string) {
  const served = async () => (await inTailscale(["serve", "status", "--json"])).stdout.includes(`"${host}:443"`);
  if (await served()) return;
  ui.wait(t().tailscale.applyingProxy);
  await exec("docker", ["compose", "restart", "tailscale"], 60_000);
  await joinTailnet(opts, ui, env);
  for (let i = 0; i < 10 && !(await served()); i++) await sleep(2000);
  if (!(await served())) {
    throw new SetupError({
      check: "tailscale.serve",
      error: t().tailscale.serveError,
      fix: t().tailscale.serveFix,
    });
  }
}

/** Asks Tailscale for the certificate the HTTPS proxy serves, so the first visit doesn't wait for it. */
async function waitForCertificate(opts: Options, ui: Ui, host: string) {
  ui.wait(t().tailscale.gettingCertificate(host));
  const deadline = Date.now() + opts.timeout * 1000;
  for (;;) {
    // The certificate alone, to stdout: the private key is never written anywhere.
    const cert = await inTailscale(["cert", "--cert-file", "-", host], Math.max(5_000, deadline - Date.now()));
    if (cert.code === 0 && cert.stdout.includes("BEGIN CERTIFICATE")) return;
    if (Date.now() > deadline) {
      throw new SetupError({
        check: "tailscale.cert",
        error: t().tailscale.certificateError(host, cert.stderr.trim().split("\n").pop() ?? ""),
        fix: t().tailscale.certificateFix(TS.dns),
      });
    }
    await sleep(3000);
  }
}

const portTaken = (port: number) =>
  new Promise<boolean>((resolve) => {
    const probe = createServer();
    (probe as unknown as NodeJS.EventEmitter).once("error", (error: NodeJS.ErrnoException) =>
      resolve(error.code === "EADDRINUSE"),
    );
    probe.listen(port, () => probe.close(() => resolve(false)));
  });

/**
 * The port TALOS takes when .env sets none and another program holds 3000, the first free one above it; null keeps
 * 3000. This folder's own app holding it (a second run) keeps its port.
 */
async function freeHostPort(content: string | null, composeFile: string | null): Promise<string | null> {
  if (envValue(content, "HOST_PORT") || !(await portTaken(3000))) return null;
  if (composeFile) {
    const ours = await exec("docker", ["compose", "ps", "-q", "--status", "running"], 20_000);
    if (ours.code === 0 && ours.stdout.trim()) return null;
  }
  for (let port = 3001; port < 3100; port++) if (!(await portTaken(port))) return String(port);
  return null;
}

let known: Promise<string | null> | undefined;

/**
 * This server's public address, to point a domain at: as talos.app, which the installer already downloads from,
 * sees it (the only way behind NAT), else what the machine itself shows. Asked once a run, only for a domain.
 */
const publicAddress = () => {
  known ??= (async () => {
    try {
      const response = await fetch(`${INSTALL_URL}/ip`, { signal: AbortSignal.timeout(4000) });
      const body = (await response.text()).trim();
      if (response.ok && isPublicAddress(body)) return body;
    } catch {
      // Offline, or an older talos.app: what the machine shows.
    }
    return localPublicAddress(process.env, networkInterfaces());
  })();
  return known;
};

/**
 * What stops a domain from ever going live, said before the person is sent to make the account through a tunnel to
 * it: a name that doesn't resolve, and ports 80 and 443 another program holds. Without a person, only said.
 */
async function checkDomain(ui: Ui, domain: string) {
  const problems: Problem[] = [];
  const addresses = await lookup(domain, { all: true }).catch(() => []);
  if (addresses.length === 0) problems.push(domainDnsProblem(domain, await publicAddress()));
  const ours = await exec("docker", ["compose", "ps", "-q", "caddy"], 20_000);
  if (!ours.stdout.trim()) {
    for (const port of [80, 443]) {
      if (await portTaken(port)) problems.push(portBusy(String(port), process.platform));
    }
  }
  const [first] = problems;
  if (!first) {
    ui.ok(t().domain.points(domain, addresses.map((a) => a.address).join(", ")));
    return;
  }
  if (ui.interactive) throw new SetupError(first);
  for (const problem of problems) ui.warn(`${problem.error} ${problem.fix}`);
}

async function startDomain(
  opts: Options,
  ui: Ui,
  domain: string,
  env: Env,
  choices: Choices,
  before: Record<string, string> | null,
  senderWas: Record<string, string> | null,
): Promise<Result> {
  const url = `https://${domain}`;
  if (startsPrivately(env.read(), domain)) {
    const port = envValue(env.read(), "HOST_PORT") || "3000";
    const { steps } = privateStart({ domain, port, ssh: sshTarget(process.env) });
    ui.wait(t().app.startingPrivately, t().app.startingDetail);
    await composeUp(ui);
    const app = await waitForApp(opts.timeout);
    ui.ok(t().app.upHere(app.health.version ?? ""));
    if (app.firstRun) {
      if (!ui.interactive) {
        const again = choices.computer.state === "on" ? t().domain.againComputer : t().domain.again;
        const next = [...steps, again(domain)];
        ui.list(t().domain.nextTitle, next, "numbered");
        ui.ending = "";
        return {
          ok: true,
          network: "domain",
          stage: "owner",
          url: `http://localhost:${port}`,
          ...results(choices),
          nextSteps: next,
        };
      }
      ui.list(t().domain.createFirst(domain), steps, "numbered");
      // A person has to open the tunnel and sign up: longer than any service gets to start.
      const minutes = Math.max(30, Math.ceil(opts.timeout / 60));
      ui.wait(t().domain.waitingAccount(String(minutes)));
      await waitForApp(minutes * 60, (a) => !a.firstRun, {
        check: "domain.owner",
        error: t().domain.noAccount(String(minutes)),
        fix: t().domain.noAccountFix(domain),
      });
      ui.ok(t().domain.accountCreated);
    }
  }
  // The certificate first, the address after: PUBLIC_URL is the only origin the app accepts, so a domain written
  // before it answers would close the tunnel too, and leave nobody a way in.
  const live = envValue(env.read(), "PUBLIC_URL") === url;
  ui.wait(t().domain.waiting(url));
  try {
    await composeUp(ui);
    if (!live) await composeUp(ui, ["caddy"]);
    await waitForApp(opts.timeout);
    await waitForCaddy(opts, ui, domain);
  } catch (error) {
    // A domain that was already live stays as it was: there is nothing earlier to go back to.
    if (!(error instanceof SetupError) || live) throw error;
    return withoutDomain(opts, ui, env, choices, before, senderWas, error.problem);
  }
  if (!live) {
    env.save(upsertEnv(withNetworkProfile(env.read() ?? "", "https"), { PUBLIC_URL: url }));
    ui.ok(t().domain.live(url));
    ui.wait(t().app.starting);
    await composeUp(ui);
  }
  const app = await waitForApp(opts.timeout);
  return finish(ui, "domain", url, app, null, choices);
}

/** Waits for https://<domain> to answer with its certificate; the failure says why, from Caddy's own log. */
async function waitForCaddy(opts: Options, ui: Ui, domain: string) {
  const url = `https://${domain}`;
  const deadline = Date.now() + opts.timeout * 1000;
  for (;;) {
    let failure = "";
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(10_000) });
      if (response.ok) break;
    } catch (error) {
      failure = String((error as { cause?: unknown }).cause ?? error);
    }
    if (Date.now() > deadline) {
      const outcome = certificateOutcome(await logsOf("caddy", 400), domain);
      // Behind some routers a server can't open its own public address: Caddy's certificate is the proof, got now
      // or kept from before (then its log says nothing of it).
      if (outcome === "obtained" || (outcome === "unknown" && (await caddyHolds(domain)))) {
        ui.warn(t().domain.notFromHere(url));
        return;
      }
      const why = outcome === "unknown" && /ENOTFOUND|EAI_AGAIN/.test(failure) ? "dns" : outcome;
      throw new SetupError(certificateProblem(domain, why, await publicAddress()));
    }
    await sleep(3000);
  }
  ui.ok(t().domain.answers(url));
}

/** Whether Caddy's own storage has a certificate of this domain. */
async function caddyHolds(domain: string) {
  const file = `${domain}.crt`;
  const found = await exec(
    "docker",
    ["compose", "exec", "-T", "caddy", "sh", "-c", 'ls /data/caddy/certificates/*/"$1"/"$1".crt', "sh", domain],
    20_000,
  );
  return found.code === 0 && found.stdout.includes(file);
}

/**
 * A domain that didn't go live: Caddy goes, the way in of before comes back (or this machine alone, where there was
 * none), the agents' computer is still set up, and the reason is the last thing on the screen.
 */
async function withoutDomain(
  opts: Options,
  ui: Ui,
  env: Env,
  choices: Choices,
  before: Record<string, string> | null,
  senderWas: Record<string, string> | null,
  problem: Problem,
): Promise<Result> {
  ui.warn(t().domain.goingBack);
  await exec("docker", ["compose", "--profile", "https", "rm", "-sf", "caddy"], 120_000);
  putBack(ui, env, before, senderWas);
  await composeUp(ui);
  const app = await waitForApp(opts.timeout);
  const port = envValue(env.read(), "HOST_PORT") || "3000";
  const url = before?.PUBLIC_URL ?? `http://localhost:${port}`;
  const network: Network = before ? (networkOf(env.read()) ?? "local") : "local";
  const result = await finish(ui, network, url, app, null, choices);
  ui.fail(problem);
  // One ending, not two: it just said TALOS is up, so it doesn't close with "Stopped".
  ui.endingFailed = t().domain.endsWithout;
  return { ...result, ok: false, ...problem };
}

/** Inside the image: `tailscale status --json` on stdin (or in a file) gives the address for .env. */
async function finishFromStatus(opts: Options, ui: Ui, env: Env): Promise<Result> {
  const raw = readFileSync(opts.tailscaleStatus === "-" ? "/dev/stdin" : (opts.tailscaleStatus as string), "utf8");
  const state = readTailscaleStatus(raw);
  if (state.kind === "problem") throw new SetupError(state.problem);
  if (state.kind === "waiting") {
    throw new SetupError(
      state.reason === "approval"
        ? PROBLEMS.approval
        : {
            check: "tailscale.join",
            error: t().tailscale.notYet,
            fix: t().tailscale.notYetFix,
          },
    );
  }
  if (env.read() === null) {
    throw new SetupError({
      check: "env",
      error: t().tailscale.noEnvError,
      fix: t().tailscale.noEnvFix,
    });
  }
  if (opts.dryRun) {
    const written = envValue(env.read(), "TS_AUTHKEY") ? t().tailscale.statusPlanKey : t().tailscale.statusPlan;
    const plan = [written(state.url)];
    ui.list(t().plan.title, plan);
    ui.ending = "";
    return { ok: true, dryRun: true, network: "tailscale", plan };
  }
  savePublicUrl(ui, env, state.url);
  return finish(ui, "tailscale", state.url, null, state.keyExpiry, null, [t().tailscale.statusStart]);
}

/** A file's text, or null when it can't be read. */
function readOrNull(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** A file's text from `offset` on, or its last 256 KB; "" when it can't be read. */
function readFrom(file: string, offset: number | null) {
  try {
    const size = statSync(file).size;
    const start = offset ?? Math.max(0, size - 256 * 1024);
    const fd = openSync(file, "r");
    try {
      const bytes = Buffer.alloc(Math.max(0, size - start));
      readSync(fd, bytes, 0, bytes.length, start);
      return bytes.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
}

const succeeds = (command: string, args: string[]) =>
  spawnSync(command, args, { stdio: "ignore", timeout: 10_000 }).status === 0;

/**
 * The agents' computer, once TALOS answers: the server's installer for it, then up to
 * `COMPUTER_WAIT_S` for its first answer to the server, read from its own log. Not answering yet is a
 * warning: it keeps trying on its own. One kept from an earlier run is left alone while it's up to date.
 */
/**
 * Simple mode's user (`SIMPLE_USER`): made when missing (no sudo, no password), its services kept running without a
 * login (`loginctl enable-linger`), and given its own copy of the token. Returns its uid.
 */
async function prepareSimpleUser(): Promise<number> {
  const idOf = (flag: string) => Number(spawnSync("id", [flag, SIMPLE_USER], { encoding: "utf8" }).stdout.trim());
  if (!succeeds("id", ["-u", SIMPLE_USER])) {
    const made = await exec("useradd", ["-m", "-d", SIMPLE_HOME, "-s", "/bin/bash", SIMPLE_USER], 30_000);
    if (made.code !== 0) {
      throw new SetupError({
        check: "computer.user",
        error: t().computer.userError(SIMPLE_USER, lastLine(made.stderr)),
        fix: t().computer.userFix(SIMPLE_USER),
      });
    }
  }
  const uid = idOf("-u");
  const gid = idOf("-g");
  const linger = await exec("loginctl", ["enable-linger", SIMPLE_USER], 30_000);
  const bus = `/run/user/${uid}/bus`;
  for (let i = 0; i < 30 && !existsSync(bus); i++) await sleep(500);
  if (linger.code !== 0 || !existsSync(bus)) {
    throw new SetupError({
      check: "computer.user",
      error: t().computer.servicesError(SIMPLE_USER, lastLine(linger.stderr) || t().computer.noBus(bus)),
      fix: t().computer.servicesFix,
    });
  }
  writeFileSync(SIMPLE_TOKEN_FILE, readFileSync(join(process.cwd(), HOST_TOKEN_FILE)), { mode: 0o600 });
  chmodSync(SIMPLE_TOKEN_FILE, 0o600);
  chownSync(SIMPLE_TOKEN_FILE, uid, gid);
  return uid;
}

async function setUpComputer(
  ui: Ui,
  computer: Extract<ComputerPlan, { state: "on" }>,
  /** Left holding only the requirements really installed, which is what the run's result says. */
  choices: Pick<Choices, "requirements" | "box">,
) {
  const { requirements } = choices;
  const words = t().computer;
  const what = computer.mac ? words.thisMac : words.thisMachine;
  const files = computerFiles(computer.mac, homedir(), RUNNER_HOME, computer.simple);
  // Its unit's journal on Linux (the user unit's in simple mode), its log file on a Mac: since a time or an offset,
  // or the latest lines.
  const unit = computer.simple ? [`_SYSTEMD_USER_UNIT=${files.unit}.service`] : ["-u", files.unit];
  const log = async (since: { at: number; offset: number } | null) =>
    files.log
      ? readFrom(files.log, since ? since.offset : null)
      : (
          await exec(
            "journalctl",
            [...unit, "-o", "cat", "--no-pager", ...(since ? ["--since", `@${since.at}`] : ["-n", "1000"])],
            10_000,
          )
        ).stdout;
  let script: string | null = null;
  const installer = async () => {
    if (script !== null) return script;
    try {
      const response = await fetch(computer.install.script, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      script = await response.text();
      return script;
    } catch (error) {
      throw new SetupError({
        check: "computer.install",
        error: words.downloadError(computer.install.script, (error as Error).message),
        fix: words.downloadFix,
      });
    }
  };
  // What the agents need, first: as root on Linux, whatever mode they run in; for this user on a Mac.
  if (requirements.length) {
    ui.wait(words.installing(requirements.join(", ")), words.installingDetail);
    const has = (name: string) => succeeds("sh", ["-c", `command -v ${name}`]);
    const apt = computer.mac || has("apt-get");
    const run = await streamed(ui, "sh", ["-s", "--", "--requirements", requirements.join(",")], await installer());
    if (run.code !== 0) {
      showTail(ui, run.output);
      throw new SetupError({
        check: "computer.requirements",
        error: words.installError(lastLine(run.output)),
        fix: words.installFix(requirementsCommand(computer.install, requirements)),
      });
    }
    // The installer ends well even where it could only name a package: only what's really here is announced.
    const after = checkRequirements({
      mac: computer.mac,
      simple: computer.simple,
      arch: process.arch,
      exists: existsSync,
      home: homedir(),
      refused: computer.simple && pastaRefused(),
    });
    const outcome = requirementsOutcome(requirements, after);
    choices.requirements = outcome.installed;
    // The box isn't announced here: what is installed says nothing of whether it comes up (`reportBox`).
    const installed = announced(outcome.installed);
    const missing = announced(outcome.missing);
    if (installed.length) ui.ok(words.installed(installed.join(", ")));
    if (missing.length) ui.warn(requirementsMissingText(missing, apt));
  }
  if (computer.kept) {
    ui.wait(words.checking(what));
    // The same file under either name: the one this computer's runner has.
    const served = await fetch(`${computer.install.server}/runner/${basename(files.bundle)}`, {
      signal: AbortSignal.timeout(30_000),
    })
      .then((response) => (response.ok ? response.text() : null))
      .catch(() => null);
    const running = computer.mac
      ? succeeds("launchctl", ["print", `gui/${process.getuid?.() ?? 0}/${HOST_LAUNCHD_LABEL}`])
      : computer.simple
        ? succeeds("systemctl", ["--user", "-M", `${SIMPLE_USER}@`, "is-active", "--quiet", files.unit])
        : succeeds("systemctl", ["is-active", "--quiet", files.unit]);
    const state = hostState(await log(null));
    if (computerUpToDate({ kept: true, running, state, installed: readOrNull(files.bundle), served })) {
      ui.ok(words.ready(what));
      if (computer.simple) await reportBox(ui, computer.install, files, choices);
      return;
    }
  }
  ui.wait(
    words.settingUp(what),
    computer.mac ? null : computer.simple ? words.settingUpSimple(SIMPLE_USER) : words.settingUpDetail,
  );
  const since = {
    at: Math.floor(Date.now() / 1000),
    offset: files.log && existsSync(files.log) ? statSync(files.log).size : 0,
  };
  const text = await installer();
  let run: { code: number | null; output: string };
  if (computer.simple) {
    const uid = await prepareSimpleUser();
    run = await streamed(
      ui,
      "runuser",
      [
        "-u",
        SIMPLE_USER,
        "--",
        "env",
        `HOME=${SIMPLE_HOME}`,
        `XDG_RUNTIME_DIR=/run/user/${uid}`,
        `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${uid}/bus`,
        "sh",
        "-s",
        "--",
        ...computer.install.args,
      ],
      text,
    );
  } else {
    run = await streamed(ui, "sh", ["-s", "--", ...computer.install.args], text);
  }
  if (run.code !== 0) {
    showTail(ui, run.output);
    throw new SetupError({
      check: "computer.install",
      error: words.setupError(lastLine(run.output)),
      fix: words.setupFix,
    });
  }
  ui.wait(words.waiting(what));
  const deadline = Date.now() + COMPUTER_WAIT_S * 1000;
  for (;;) {
    const state = hostState(await log(since));
    if (state === "on") {
      ui.ok(computer.simple ? words.readySimple(what, SIMPLE_USER) : words.ready(what));
      break;
    }
    if (state === "off" || state === "refused" || state === "no_token") throw new SetupError(COMPUTER_PROBLEMS[state]);
    if (Date.now() > deadline) {
      const where = files.log ?? `journalctl ${unit.join(" ")}`;
      ui.warn(words.silent(where));
      break;
    }
    await sleep(2000);
  }
  if (computer.simple) await reportBox(ui, computer.install, files, choices);
}

/**
 * The box of a simple computer, once it is set up: its own check (`talos-runner box status --json`, as its user) and
 * whether the runner that is up is in it, never what the run asked for. A box that works with the runner still outside
 * it restarts the runner once. Every Linux user's runner can have one; system mode and a Mac have none.
 */
async function reportBox(
  ui: Ui,
  install: ComputerInstall,
  files: ReturnType<typeof computerFiles>,
  choices: Pick<Choices, "box">,
) {
  const words = t().agentsBox;
  const commands: BoxCommands = simpleBoxCommands({
    script: install.script,
    user: SIMPLE_USER,
    command: files.command,
    unit: files.unit,
  });
  const uid = spawnSync("id", ["-u", SIMPLE_USER], { encoding: "utf8" }).stdout?.trim();
  const asUser = ["-u", SIMPLE_USER, "--", "env", `HOME=${SIMPLE_HOME}`, `XDG_RUNTIME_DIR=/run/user/${uid}`];
  ui.wait(words.checking);
  const outcome = await settleBox({
    // From the user's home: the setup's own folder isn't one it can read.
    look: async () =>
      parseBoxStatus(
        (await exec("runuser", [...asUser, "sh", "-c", 'cd && exec "$0" box status --json', files.command], 150_000))
          .stdout,
      ),
    restart: async () => {
      ui.wait(words.restarting);
      const at = Math.floor(Date.now() / 1000);
      const done = await exec("systemctl", ["--user", "-M", `${SIMPLE_USER}@`, "restart", files.unit], 120_000);
      if (done.code !== 0) return false;
      // The runner answers the server once its box is decided.
      const journal = [`_SYSTEMD_USER_UNIT=${files.unit}.service`, "-o", "cat", "--no-pager", "--since", `@${at}`];
      for (let i = 0; i < COMPUTER_WAIT_S / 2; i++) {
        if (hostState((await exec("journalctl", journal, 10_000)).stdout) === "on") break;
        await sleep(2000);
      }
      return true;
    },
  });
  const said = boxSaid(outcome, commands, words);
  if (said.ok) ui.ok(said.line);
  else ui.warn(said.line);
  choices.box = said;
}

async function finish(
  ui: Ui,
  network: Network,
  url: string,
  app: App | null,
  keyExpiry: string | null,
  choices: Choices | null,
  first: string[] = [],
): Promise<Result> {
  let failed: Problem | null = null;
  if (choices?.computer.state === "on") {
    try {
      await setUpComputer(ui, choices.computer, choices);
    } catch (error) {
      if (!(error instanceof SetupError)) throw error;
      failed = error.problem;
      ui.fail(failed);
    }
  }
  const envNow = readOrNull(join(process.cwd(), ".env"));
  const opened = app ? await dougTeamNow(app) : null;
  const dougTeam = dougTeamEnd(opened?.house, opened?.dougTeam);
  const end = theEnd({
    network,
    url,
    app: app ? { ...app, dougTeam: opened?.dougTeam } : null,
    keyExpiry,
    choices: choices ? results(choices) : null,
    first,
    failed,
    box: choices?.box ?? null,
    ssh: sshTarget(process.env),
    testflight: testflightOf(envNow),
    androidApk: androidApkOf(envNow),
    claimed: Boolean(envValue(envNow, "OWNER_CLAIM_SHA256")),
  });
  // Inside the image the app isn't started yet: this is the address it will have.
  ui.heading(app ? t().ui.isUp : t().ui.address);
  ui.command(url);
  if (dougTeam) ui[dougTeam.tone](dougTeam.text);
  if (end.link) {
    ui.gap();
    ui.command(end.link, t().ui.appLabel);
    ui.gap();
    ui.qr(end.link);
    ui.note(t().ui.appNote);
  }
  // The one thing to do now goes last, where the screen stops.
  const [now, ...later] = end.steps;
  if (later.length) ui.list(t().ui.afterwards, later, "numbered");
  if (now) ui.list(t().ui.now, [now], "plain");
  return end.result;
}
