import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mobileEn } from "../../../apps/mobile/src/i18n/keys.en";
import { mobilePtBR } from "../../../apps/mobile/src/i18n/keys.pt-BR";
import { type Lang, TEXTS } from "../src/lang";
import {
  androidApkOf,
  appImageOf,
  appLink,
  appOnThisMachine,
  appServiceOf,
  askableRequirements,
  COMPOSE_FILES,
  certificateOutcome,
  checkJevKey,
  checkRequirements,
  composeImageEntries,
  computerCommand,
  computerFiles,
  computerInstall,
  computerOf,
  computerOffer,
  computerUpToDate,
  connectedConfig,
  DEFAULT_HOSTNAME,
  DEFAULT_TAG,
  DEFAULT_TIMEOUT_S,
  DISK_SPARE_MB,
  decideComputer,
  decideTelemetry,
  dfAvailableMb,
  diagnoseAppLogs,
  diagnoseCompose,
  diagnoseTailscaleLogs,
  diskNeededMb,
  diskProblem,
  domainProblem,
  emailFromProblem,
  envFlag,
  envName,
  envValue,
  hostState,
  IMAGE,
  installedCommands,
  isComposeFile,
  isPublicAddress,
  isTailnetUrl,
  type JevCheck,
  jevStateOf,
  jevStep,
  lastLine,
  legacyEntries,
  linkEntries,
  localPublicAddress,
  managedEntries,
  memoryEntries,
  namesUpstreamImage,
  networkOf,
  nextSteps,
  normalizeDomain,
  OVERRIDE_MARK,
  operatorOverride,
  outOfSpace,
  outputLine,
  overrideFileOf,
  ownImageEntries,
  type PlanInput,
  PROBLEMS,
  parseOptions,
  parseRequirements,
  plainStep,
  planSteps,
  privateStart,
  qrCode,
  quoteEnvValue,
  type Requirement,
  RUNNER_NAMES,
  readTailscaleLogin,
  readTailscaleStatus,
  removeComputerCommand,
  requirementsMissingText,
  requirementsOutcome,
  resolveChoice,
  runnerNamesIn,
  SIMPLE_HOME,
  SIMPLE_USER,
  secretEntries,
  senderFollows,
  senderFor,
  sentence,
  simpleUserOn,
  sshTarget,
  sshTunnel,
  startsPrivately,
  stopCommand,
  type ThisMachine,
  tailnetHostname,
  tailscaleKeyEntries,
  tailscaleKeyProblem,
  tailscaleUpArgs,
  telemetryOf,
  testflightOf,
  theEnd,
  upsertEnv,
  upstreamFolderProblem,
  versionAtLeast,
  WHATSAPP_GATEWAY_IMAGE,
  wayIn,
  withNetworkProfile,
} from "../src/lib";

const root = join(import.meta.dir, "../../..");
const AUTH_KEY = "tskey-auth-kAbC123CNTRL-SECRETabc123";
const CLIENT_SECRET = "tskey-client-kXyZ789CNTRL-SECRETxyz789";
const SSH = { user: "ana", host: "203.0.113.7", port: null };
/** The folder the setup runs in. */
const DIR = "/home/ana/agentes";
/** What `computerOffer` says on Linux to a user other than root, run in `dir`. */
const notRoot = (dir: string) => ({
  check: "computer",
  error: "Making this machine your agents' computer needs root: the setup adds users and a service for them.",
  fix: `Run it as root, in this folder (curl -fsSL https://talos.app/install | sudo sh -s -- --dir ${dir} --computer yes), or connect a computer later in Settings › Devices.`,
});

describe("options", () => {
  const parse = (argv: string[], env: Record<string, string> = {}) => parseOptions(argv, env);

  test("defaults: ask for what's missing, start, wait 5 minutes", () => {
    expect(parse([])).toEqual({
      options: {
        tailscaleTag: DEFAULT_TAG,
        start: true,
        timeout: DEFAULT_TIMEOUT_S,
        dryRun: false,
        json: false,
        help: false,
      },
    });
  });

  test("every answer as a flag, or as TALOS_SETUP_<OPTION>", () => {
    const flags = parse([
      "--network",
      "tailscale",
      "--tailscale-key",
      AUTH_KEY,
      "--hostname",
      "chat",
      "--email",
      "smtp",
      "--smtp-url",
      "smtps://u:p@smtp.example.com:465",
      "--email-from",
      "agentes.chat <ping@example.com>",
      "--computer",
      "no",
      "--computer-commands",
      "yes",
      "--telemetry",
      "off",
      "--no-start",
      "--timeout",
      "60",
      "--json",
      "--dry-run",
    ]);
    expect(flags).toMatchObject({
      options: {
        network: "tailscale",
        tailscaleKey: AUTH_KEY,
        hostname: "chat",
        email: "smtp",
        smtpUrl: "smtps://u:p@smtp.example.com:465",
        emailFrom: "agentes.chat <ping@example.com>",
        computer: "no",
        computerCommands: "yes",
        telemetry: "off",
        start: false,
        timeout: 60,
        json: true,
        dryRun: true,
      },
    });
    expect(envName("tailscale-key")).toBe("TALOS_SETUP_TAILSCALE_KEY");
    const fromEnv = parse([], {
      TALOS_SETUP_NETWORK: "domain",
      TALOS_SETUP_DOMAIN: "https://Chat.Example.com/",
      TALOS_SETUP_NO_START: "1",
      TALOS_SETUP_JSON: "true",
      // The name scripts written before TALOS's use, still read; TALOS's wins when both are there.
      AGENTES_SETUP_TELEMETRY: "off",
      AGENTES_SETUP_NETWORK: "local",
    });
    expect(fromEnv).toMatchObject({
      options: { network: "domain", domain: "chat.example.com", start: false, json: true, telemetry: "off" },
    });
    // A flag wins over the environment.
    expect(parse(["--network", "local"], { TALOS_SETUP_NETWORK: "domain" })).toMatchObject({
      options: { network: "local" },
    });
  });

  test("a wrong value is refused before anything runs, with the option's name", () => {
    expect(parse(["--network", "vpn"])).toEqual({ error: "--network is tailscale, domain or local." });
    expect(parse(["--email", "yes"])).toEqual({ error: "--email is skip, smtp or api." });
    expect(parse(["--computer", "on"])).toEqual({ error: "--computer is yes or no." });
    expect(parse(["--computer-commands", "maybe"])).toEqual({ error: "--computer-commands is yes or no." });
    expect(parse(["--telemetry", "yes"])).toEqual({ error: "--telemetry is on or off." });
    expect(parse(["--timeout", "soon"])).toEqual({ error: "--timeout is a number of seconds." });
    expect(parse(["--tailscale-key", "abc"])).toMatchObject({ error: expect.stringMatching(/^--tailscale-key: /) });
    expect(parse(["--hostname", "My Server"])).toMatchObject({ error: expect.stringMatching(/^--hostname: /) });
    expect(parse(["--tailscale-tag", "agentes"])).toMatchObject({ error: expect.stringMatching(/^--tailscale-tag: /) });
    expect(parse(["--smtp-url", "smtp.example.com"])).toMatchObject({ error: expect.stringMatching(/^--smtp-url: /) });
    expect(parse(["--email-from", "ola"])).toMatchObject({ error: expect.stringMatching(/^--email-from: /) });
    // A key cut short, or pasted with a curly quote, a space or a zero-width space: never sent, never written.
    for (const key of ["ts_123", "ts_live 9f2c", "“ts_live_9f2c”", "ts_live_\u200b9f2c"])
      expect(parse(["--typesafe-key", key])).toEqual({
        error:
          "--typesafe-key: that isn't a whole key. Copy it again from https://console.typesafe.ai/keys, or https://openrouter.ai/keys for an OpenRouter key.",
      });
    expect(parse(["--frobnicate"])).toMatchObject({ error: expect.stringContaining("--help") });
  });

  test("a numbered answer, or the name itself", () => {
    const values = ["tailscale", "domain", "local"] as const;
    expect(resolveChoice("2", values)).toBe("domain");
    expect(resolveChoice(" Local ", values)).toBe("local");
    expect(resolveChoice("4", values)).toBeNull();
    expect(resolveChoice("vpn", values)).toBeNull();
  });
});

describe("a managed install: --owner-claim and --operator-port (doug-0055)", () => {
  const claim = "ab".repeat(32);

  test("the flags, or TALOS_SETUP_*, checked before anything runs", () => {
    expect(parseOptions(["--owner-claim", claim.toUpperCase(), "--operator-port", "13001"], {})).toMatchObject({
      options: { ownerClaim: claim, operatorPort: "13001" },
    });
    expect(parseOptions([], { AGENTES_SETUP_OWNER_CLAIM: claim, AGENTES_SETUP_OPERATOR_PORT: "9" })).toMatchObject({
      options: { ownerClaim: claim, operatorPort: "9" },
    });
    expect(parseOptions(["--owner-claim", "abc"], {})).toEqual({
      error: "--owner-claim: the SHA-256 of the owner link's token, 64 hex characters.",
    });
    for (const port of ["0", "70000", "x", "3.5"]) {
      expect(parseOptions(["--operator-port", port], {})).toEqual({
        error: "--operator-port: a port, from 1 to 65535.",
      });
    }
  });

  test(".env: the claim when it differs, a token only when there is none, so a run again changes nothing", () => {
    const first = managedEntries(null, { ownerClaim: claim, operatorPort: "13001" });
    expect(first.OWNER_CLAIM_SHA256).toBe(claim);
    expect(first.OPERATOR_API_TOKEN?.length).toBeGreaterThanOrEqual(32);
    const env = upsertEnv("", first);
    expect(managedEntries(env, { ownerClaim: claim, operatorPort: "13001" })).toEqual({});
    expect(managedEntries(env, {})).toEqual({});
    expect(managedEntries(env, { ownerClaim: "cd".repeat(32) })).toEqual({ OWNER_CLAIM_SHA256: "cd".repeat(32) });
  });

  test("--invite: the invitation's code goes to TELEMETRY_INVITE, once, and a bad one stops before anything runs", () => {
    expect(parseOptions(["--invite", "Conv1te_abc-123"], {})).toMatchObject({ options: { invite: "Conv1te_abc-123" } });
    expect(parseOptions(["--invite", "x y"], {})).toEqual({
      error: "--invite: the invitation's code, 8 to 64 letters, digits, - or _.",
    });
    const first = managedEntries(null, { invite: "Conv1te_abc-123" });
    expect(first).toEqual({ TELEMETRY_INVITE: "Conv1te_abc-123" });
    expect(managedEntries(upsertEnv("", first), { invite: "Conv1te_abc-123" })).toEqual({});
  });

  test("the override publishes the operator API on this machine's loopback alone, beside the compose file", () => {
    expect(overrideFileOf("docker-compose.yml")).toBe("docker-compose.override.yml");
    expect(overrideFileOf("compose.yaml")).toBe("compose.override.yaml");
    const body = operatorOverride("13001", "3001");
    expect(body.startsWith(OVERRIDE_MARK)).toBe(true);
    expect(body).toContain('services:\n  talos:\n    ports:\n      - "127.0.0.1:13001:3001"\n');
  });
});

describe("Jev's key (--typesafe-key)", () => {
  test("a flag, or AGENTES_SETUP_TYPESAFE_KEY", () => {
    expect(parseOptions(["--typesafe-key", "ts_live_9f2c"], {})).toMatchObject({
      options: { typesafeKey: "ts_live_9f2c" },
    });
    expect(parseOptions([], { AGENTES_SETUP_TYPESAFE_KEY: " ts_live_9f2c " })).toMatchObject({
      options: { typesafeKey: "ts_live_9f2c" },
    });
    // In --help, after --telemetry, in the options' column, in both languages.
    const help = (lang: Lang) => TEXTS[lang].help("guide", "tag", "name", "api", "sender", "keys", "user", "all");
    expect(help("en")).toMatch(
      /--telemetry <on\|off> {16}.*\n {2}--typesafe-key <key> {16}TypeSafe key for Jev, or an OpenRouter key \(sk-or-…\), optional \(keys\)\n/,
    );
    expect(help("pt")).toMatch(
      /--telemetry <on\|off> {16}.*\n {2}--typesafe-key <chave> {14}Chave da TypeSafe para o Jev/,
    );
  });

  test("what TypeSafe's answer says about a key, as the server reads it (packages/engine/test/jev-key.test.ts)", () => {
    const credit = { detail: { error_type: "billing_error", message: "Insufficient credits" } };
    const table: [number, unknown, ReturnType<typeof jevStateOf>][] = [
      [200, undefined, "ok"],
      [401, undefined, "invalid"],
      [402, undefined, "no_credit"],
      [403, { detail: { error_type: "authentication_error", message: "Must supply an API key!" } }, "invalid"],
      [403, credit, "no_credit"],
      [400, { detail: { message: "Your balance is too low" } }, "no_credit"],
      [400, { detail: "out of funds" }, "no_credit"],
      [400, undefined, null],
      [413, undefined, null],
      [415, undefined, null],
      [422, { detail: { message: "The image must be 280 to 1568 px a side" } }, null],
      [429, undefined, "rate_limited"],
      [500, undefined, "down"],
      [529, { detail: { error_type: "overloaded_error" } }, "down"],
    ];
    for (const [status, body, state] of table)
      expect({ status, state: jevStateOf(status, body) }).toEqual({ status, state });
    // Through OpenRouter (ADR 0073 §9), as the server reads it too.
    const or = (status: number, message: string) =>
      jevStateOf(status, { error: { code: status, message } }, "openrouter");
    expect(or(402, "Insufficient credits")).toBe("no_credit");
    expect(or(403, "Key limit exceeded")).toBe("no_credit");
    expect(or(403, "Your input was flagged by moderation")).toBeNull();
    expect(or(403, "Forbidden")).toBe("invalid");
    expect(or(401, "No auth credentials found")).toBe("invalid");
    expect(or(404, "Resource not found")).toBe("down");
  });

  test("the check: one call to TypeSafe with the key; no answer, a limit or an outage leave it unchecked", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const answer = (status: number | "offline", body: unknown = {}) =>
      (async (url: string | URL | Request, init?: RequestInit) => {
        seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
        if (status === "offline") throw new TypeError("fetch failed");
        return new Response(JSON.stringify(body), { status });
      }) as typeof fetch;
    expect(await checkJevKey("ts_live_9f2c", answer(200))).toBe("ok");
    expect(seen).toEqual([{ url: "https://api.typesafe.ai/v1/systemone", auth: "Bearer ts_live_9f2c" }]);
    expect(await checkJevKey("ts_live_9f2c", answer(401))).toBe("invalid");
    expect(await checkJevKey("ts_live_9f2c", answer(402))).toBe("no_credit");
    for (const status of [429, 529, 422, "offline"] as const)
      expect([status, await checkJevKey("ts_live_9f2c", answer(status))]).toEqual([status, "unchecked"]);
    // An OpenRouter key asks the same Jev through OpenRouter.
    seen.length = 0;
    expect(await checkJevKey("sk-or-v1-live_9f2c", answer(200))).toBe("ok");
    expect(seen).toEqual([{ url: "https://openrouter.ai/api/alpha/decisions", auth: "Bearer sk-or-v1-live_9f2c" }]);
    expect(
      await checkJevKey("sk-or-v1-live_9f2c", answer(402, { error: { code: 402, message: "Insufficient" } })),
    ).toBe("no_credit");
  });

  test("checked before .env is written: refused writes nothing, the others write it and say how it went", async () => {
    const asked: string[] = [];
    const typesafe = (state: JevCheck) => async (key: string) => {
      asked.push(key);
      return state;
    };
    const step = (state: JevCheck, flag?: string, content: string | null = null, dryRun = false) =>
      jevStep({ ...(flag ? { flag } : {}), content, dryRun, check: typesafe(state) });

    expect(await step("ok", "ts_live_9f2c")).toEqual({
      value: "ok",
      entries: { TYPESAFE_API_KEY: "ts_live_9f2c" },
      said: { ok: true, text: "Jev: key checked" },
    });
    expect(await step("invalid", "ts_wrong_0000")).toEqual({
      problem: {
        check: "jev",
        error: "TypeSafe didn't accept --typesafe-key.",
        fix: "Copy the key again from https://console.typesafe.ai/keys, or leave the option out and add it later in Settings › AI accounts.",
      },
    });
    expect(await step("no_credit", "ts_empty_5555")).toEqual({
      value: "no_credit",
      entries: { TYPESAFE_API_KEY: "ts_empty_5555" },
      said: {
        ok: false,
        text: "Jev: the key works but has no credit. Add credit at https://console.typesafe.ai and Jev starts by itself.",
      },
    });
    expect(await step("unchecked", "ts_live_9f2c")).toEqual({
      value: "unchecked",
      entries: { TYPESAFE_API_KEY: "ts_live_9f2c" },
      said: {
        ok: false,
        text: "Jev: TypeSafe didn't answer, so the key wasn't checked. TALOS checks it when it uses it.",
      },
    });
    expect(asked).toEqual(["ts_live_9f2c", "ts_wrong_0000", "ts_empty_5555", "ts_live_9f2c"]);
    // An OpenRouter key: OpenRouter's words and pages.
    expect(await step("invalid", "sk-or-v1-wrong_0000")).toEqual({
      problem: {
        check: "jev",
        error: "OpenRouter didn't accept --typesafe-key.",
        fix: "Copy the key again from https://openrouter.ai/keys, or leave the option out and add it later in Settings › AI accounts.",
      },
    });
    expect(await step("no_credit", "sk-or-v1-empty_5555")).toMatchObject({
      said: {
        ok: false,
        text: "Jev: the key works but has no credit. Add credit at https://openrouter.ai/settings/credits and Jev starts by itself.",
      },
    });
    asked.length = 0;

    asked.length = 0;
    const env = "TYPESAFE_API_KEY=ts_live_9f2c\n";
    // A run again without the flag, or with the key .env has, keeps it as it is; without either, no Jev.
    expect(await step("ok", undefined, env)).toEqual({ value: "kept", entries: {} });
    expect(await step("ok", "ts_live_9f2c", env)).toEqual({ value: "kept", entries: {} });
    expect(await step("ok")).toEqual({ value: "off", entries: {} });
    // A dry run asks TypeSafe nothing.
    expect(await step("ok", "ts_new_7777", env, true)).toEqual({ value: "unchecked", entries: {} });
    expect(asked).toEqual([]);
  });
});

describe("answers", () => {
  test("Tailscale keys: auth keys and OAuth client secrets, never an API token", () => {
    expect(tailscaleKeyProblem(AUTH_KEY)).toBeNull();
    expect(tailscaleKeyProblem(CLIENT_SECRET)).toBeNull();
    expect(tailscaleKeyProblem(`${CLIENT_SECRET}?ephemeral=false&preauthorized=true`)).toBeNull();
    expect(tailscaleKeyProblem("tskey-api-kAbC123CNTRL-SECRET")).toContain("API access token");
    expect(tailscaleKeyProblem("tskey-auth-short")).toContain("isn't a Tailscale auth key");
    expect(tailscaleKeyProblem(`${AUTH_KEY} trailing`)).toContain("isn't a Tailscale auth key");
  });

  test("domains: pasted addresses become names; ts.net names belong to Tailscale", () => {
    expect(normalizeDomain(" https://Chat.Example.com/login?x=1 ")).toBe("chat.example.com");
    expect(domainProblem("chat.example.com")).toBeNull();
    expect(domainProblem("localhost")).not.toBeNull();
    expect(domainProblem("10.0.0.1")).not.toBeNull();
    expect(domainProblem("box.tail1234.ts.net")).toContain("Tailscale");
  });

  test("the sender offered is the server's own default: TALOS, at a public domain only", () => {
    // The same name every email signs with (packages/engine's defaultEmailFrom).
    expect(senderFor("domain", "chat.acme.com")).toBe("TALOS <ping@chat.acme.com>");
    expect(senderFor("domain", null)).toBeUndefined();
    expect(senderFor("tailscale", null)).toBeUndefined();
    expect(senderFor("local", null)).toBeUndefined();
    expect(emailFromProblem("TALOS <ping@chat.acme.com>")).toBeNull();
    // The old name is still a sender: a .env that has it keeps it.
    expect(emailFromProblem("agentes <ping@chat.acme.com>")).toBeNull();
    expect(emailFromProblem("ola")).toBe('that isn\'t a sender like "TALOS <ping@example.com>".');
  });

  test("what a run notes about the sender, so only a default one follows another domain", () => {
    const run = (content: string | null, network: "domain" | "local", domain: string | null, asked?: string) =>
      senderFollows({ content, network, domain, asked });
    const ping = "TALOS <ping@chat.acme.com>";
    expect(run(null, "domain", "chat.acme.com", ping).entries).toEqual({
      EMAIL_FROM: ping,
      EMAIL_FROM_DOMAIN: "chat.acme.com",
    });
    expect(run(null, "domain", "chat.acme.com", "Ana <oi@acme.com>").entries.EMAIL_FROM_DOMAIN).toBe("");
    // An install from before the note, going to this machine alone: noted while .env still names the domain.
    const old = `DOMAIN=chat.acme.com\nEMAIL_FROM='${ping}'\n`;
    expect(run(old, "local", null).entries).toEqual({ EMAIL_FROM_DOMAIN: "chat.acme.com" });
    // A default under a name it had before.
    expect(
      run("DOMAIN=chat.acme.com\nEMAIL_FROM='agentes.chat <ping@chat.acme.com>'\n", "domain", "x.acme.org"),
    ).toEqual({
      entries: { EMAIL_FROM: "TALOS <ping@x.acme.org>", EMAIL_FROM_DOMAIN: "x.acme.org" },
      moved: "agentes.chat <ping@chat.acme.com>",
    });
    // Chosen, even in the default's shape at another domain: it stays, said only where it isn't at the new domain.
    const own = "DOMAIN=chat.acme.com\nEMAIL_FROM='TALOS <ping@acme.com>'\n";
    expect(run(own, "domain", "app.acme.com")).toEqual({ entries: {} });
    expect(run(own, "domain", "chat.other.org")).toEqual({ entries: {}, kept: "TALOS <ping@acme.com>" });
    expect(run(`${old}EMAIL_FROM_DOMAIN=\n`, "domain", "chat.other.org").entries).toEqual({});
  });

  test("a problem shown on its own starts as a sentence", () => {
    expect(sentence("that isn't a domain name like chat.example.com.")).toBe(
      "That isn't a domain name like chat.example.com.",
    );
  });
});

describe("output", () => {
  test("a command's latest line, under a wait: no colors, and no mark of an installer's own", () => {
    expect(outputLine(" Container agentes-agentes-1  Started\r")).toBe("Container agentes-agentes-1  Started");
    expect(outputLine("\x1b[2m◒  Installing the packages for the agents' browser and screens\x1b[0m")).toBe(
      "Installing the packages for the agents' browser and screens",
    );
    expect(outputLine("◇  Bun 1.4.4 (SHA-256 checked)")).toBe("Bun 1.4.4 (SHA-256 checked)");
    expect(outputLine("│  ")).toBe("");
    expect(outputLine("E: Unable to locate package docker-ce")).toBe("E: Unable to locate package docker-ce");
    // The Linux console's marks (TERM=linux), two spaces after them as after the others.
    expect(outputLine("o  The runner, from https://agents.example.com")).toBe(
      "The runner, from https://agents.example.com",
    );
    expect(outputLine("-  Installing the packages for the agents' browser")).toBe(
      "Installing the packages for the agents' browser",
    );
    expect(outputLine("x  download failed")).toBe("download failed");
    expect(outputLine("o pacote foi instalado")).toBe("o pacote foi instalado");
  });

  test("a failed command's reason is its last line with words, without the mark before it", () => {
    const installer = [
      "agentes.chat connect this computer",
      "◇  Bun 1.4.4 (SHA-256 checked)",
      "◒  Downloading the runner from https://agents.example.com",
      "curl: (22) The requested URL returned error: 404",
      "■  download failed",
      "",
    ].join("\n");
    expect(lastLine(installer)).toBe("download failed");
    expect(lastLine("x  download failed\r\n")).toBe("download failed");
    expect(lastLine("Error response from daemon: no space left on device\n")).toBe(
      "Error response from daemon: no space left on device",
    );
    expect(lastLine("")).toBe("");
  });

  test("--json's steps are plain sentences: a command the frame puts on a line of its own follows its words", () => {
    expect(plainStep("On a server, open it through an SSH tunnel:\n$ ssh -L 3000:localhost:3000 ana@203.0.113.7")).toBe(
      "On a server, open it through an SSH tunnel: ssh -L 3000:localhost:3000 ana@203.0.113.7",
    );
    expect(plainStep("Open http://localhost:3000 and create your account.")).toBe(
      "Open http://localhost:3000 and create your account.",
    );
  });
});

describe(".env", () => {
  test("values are read the way Compose reads them", () => {
    const env = '# comment\nexport A=1\nB = \'two words\'\nC="say \\"hi\\""\nD=plain # note\nE=\n';
    expect(envValue(env, "A")).toBe("1");
    expect(envValue(env, "B")).toBe("two words");
    expect(envValue(env, "C")).toBe('say "hi"');
    expect(envValue(env, "D")).toBe("plain");
    expect(envValue(env, "E")).toBe("");
    expect(envValue(env, "F")).toBeNull();
    expect(envValue(null, "A")).toBeNull();
  });

  test("a key set twice reads as its last line, as Compose reads it: .env.example, then values appended", () => {
    // `cp .env.example .env`, then `echo AGENTES_SECRET=… >> .env`, and a domain added by hand later.
    const env =
      "# Required.\nAGENTES_SECRET=\nPUBLIC_URL=http://localhost:3000\nX=1\nAGENTES_SECRET=real-secret\nPUBLIC_URL=https://chat.example.com\n";
    expect(envValue(env, "AGENTES_SECRET")).toBe("real-secret");
    expect(envValue(env, "PUBLIC_URL")).toBe("https://chat.example.com");
    expect(secretEntries(env)).not.toHaveProperty("TALOS_SECRET");
    expect(secretEntries(env).SERVICES_SECRET?.length).toBe(48);
    expect(wayIn(env, networkOf(env) ?? "tailscale", null).entries).toEqual({});
  });

  test("a written key keeps its first line and loses the others, new keys at the end, comments stay", () => {
    const env = "# mine\nPUBLIC_URL=http://localhost:3000\nX=1\nPUBLIC_URL=http://old\n";
    const next = upsertEnv(env, { PUBLIC_URL: "https://box.tail1234.ts.net", NEW: "v" });
    expect(next).toBe("# mine\nPUBLIC_URL=https://box.tail1234.ts.net\nX=1\nNEW=v\n");
    expect(envValue(next, "PUBLIC_URL")).toBe("https://box.tail1234.ts.net");
    expect(upsertEnv("", { A: "1" })).toBe("A=1\n");
    expect(upsertEnv("A=1\n", {})).toBe("A=1\n");
  });

  test("anything a value holds comes back unchanged", () => {
    for (const value of [
      "plain-value_1.2/3:4@5%6+7=8,9",
      "has space",
      "pa$$word#1",
      "it's",
      `${CLIENT_SECRET}?ephemeral=false&preauthorized=true`,
      "",
    ]) {
      expect(envValue(upsertEnv("", { K: value }), "K")).toBe(value);
    }
    expect(quoteEnvValue("line\nbreak")).toBe("linebreak");
  });

  test("one way in: tailscale or https in COMPOSE_PROFILES, other profiles kept", () => {
    expect(envValue(withNetworkProfile("", "tailscale"), "COMPOSE_PROFILES")).toBe("tailscale");
    const both = "COMPOSE_PROFILES=https,backup\n";
    expect(envValue(withNetworkProfile(both, "tailscale"), "COMPOSE_PROFILES")).toBe("backup,tailscale");
    expect(envValue(withNetworkProfile(both, null), "COMPOSE_PROFILES")).toBe("backup");
    expect(withNetworkProfile("A=1\n", null)).toBe("A=1\n");
    expect(withNetworkProfile("COMPOSE_PROFILES=tailscale\n", "tailscale")).toBe("COMPOSE_PROFILES=tailscale\n");
  });

  test("the network a .env already says", () => {
    expect(networkOf(null)).toBeNull();
    expect(networkOf("AGENTES_SECRET=x\n")).toBeNull();
    expect(networkOf("PUBLIC_URL=http://localhost:3000\n")).toBe("local");
    expect(networkOf("COMPOSE_PROFILES=backup,tailscale\n")).toBe("tailscale");
    expect(networkOf("COMPOSE_PROFILES=https\n")).toBe("domain");
    expect(networkOf("DOMAIN=chat.example.com\nPUBLIC_URL=http://localhost:3000\n")).toBe("domain");
    // An address no profile manages: nginx, a tunnel, Tailscale on the host.
    expect(networkOf("PUBLIC_URL=https://chat.example.com\n")).toBe("proxy");
    expect(networkOf("PUBLIC_URL=https://box.tail1234.ts.net\n")).toBe("proxy");
  });

  test("a second run writes PUBLIC_URL only where the way in owns it", () => {
    const nginx = "PUBLIC_URL=https://chat.example.com\nSMTP_URL=smtps://u:p@smtp.example.com:465\n";
    expect(wayIn(nginx, "proxy", null)).toEqual({ entries: {}, profile: null });
    expect(upsertEnv(withNetworkProfile(nginx, null), {})).toBe(nginx);
    const live = "DOMAIN=chat.example.com\nPUBLIC_URL=https://chat.example.com\nCOMPOSE_PROFILES=https\n";
    expect(wayIn(live, "domain", "chat.example.com")).toEqual({
      entries: { DOMAIN: "chat.example.com" },
      profile: "https",
    });
    // Not live yet: localhost, without Caddy, until the owner exists.
    expect(wayIn("HOST_PORT=3001\n", "domain", "chat.example.com")).toEqual({
      entries: { DOMAIN: "chat.example.com", PUBLIC_URL: "http://localhost:3001" },
      profile: null,
    });
    expect(wayIn("PUBLIC_URL=http://localhost:3000\n", "domain", "chat.example.com").entries).toEqual({
      DOMAIN: "chat.example.com",
    });
    const tailnet = "COMPOSE_PROFILES=tailscale\nPUBLIC_URL=https://talos.tail1234.ts.net\n";
    expect(wayIn(tailnet, "tailscale", null)).toEqual({ entries: {}, profile: "tailscale" });
    expect(wayIn("PUBLIC_URL=http://localhost:3000\n", "local", null).entries).toEqual({});
    expect(wayIn(null, "local", null).entries).toEqual({ PUBLIC_URL: "http://localhost:3000" });
    // Chosen, not inferred: this machine only replaces the address.
    expect(wayIn(tailnet, "local", null)).toEqual({ entries: { PUBLIC_URL: "http://localhost:3000" }, profile: null });
    // Leaving a public domain empties DOMAIN, or the next run would take the domain back.
    const left = upsertEnv(withNetworkProfile(live, null), wayIn(live, "local", null).entries);
    expect(networkOf(left)).toBe("local");
    expect(wayIn(live, "tailscale", null).entries).toEqual({ DOMAIN: "" });
  });

  test("switching the way in removes the old one, which docker compose up leaves running", () => {
    const domain = "COMPOSE_PROFILES=backup,https\n";
    expect(stopCommand(domain, "tailscale")).toEqual(["compose", "--profile", "https", "rm", "-sf", "caddy"]);
    expect(stopCommand("COMPOSE_PROFILES=tailscale\n", null)).toEqual([
      "compose",
      "--profile",
      "tailscale",
      "rm",
      "-sf",
      "tailscale",
    ]);
    expect(stopCommand(domain, "https")).toBeNull();
    expect(stopCommand(null, "tailscale")).toBeNull();
    expect(stopCommand("COMPOSE_PROFILES=backup\n", null)).toBeNull();
  });

  test("secrets are generated only when missing, never replaced", () => {
    const fresh = secretEntries(null);
    expect(fresh.TALOS_SECRET?.length).toBe(64);
    expect(fresh).not.toHaveProperty("AGENTES_SECRET");
    expect(secretEntries("TALOS_SECRET=kept\nPOSTGRES_PASSWORD=kept\n")).toEqual({});
    expect(secretEntries("TALOS_SECRET=kept\nPOSTGRES_PASSWORD=\n").SERVICES_SECRET?.length).toBe(48);
    // An install from before the TALOS name: its secret under the old name is the secret, never a second one beside it.
    expect(secretEntries("AGENTES_SECRET=kept\nPOSTGRES_PASSWORD=kept\n")).toEqual({});
    expect(secretEntries("DOUGBOT_SECRET=kept\nPOSTGRES_PASSWORD=kept\n")).toEqual({});
    expect(secretEntries("TALOS_SECRET=kept\nSERVICES_SECRET=kept\n")).toEqual({});
  });

  test("the app's memory limit fits a small machine and is never replaced", () => {
    const GiB = 1024 ** 3;
    // 1 GB of RAM or more: Compose's 768m default already fires.
    expect(memoryEntries(null, 7 * GiB)).toEqual({});
    expect(memoryEntries(null, 1 * GiB)).toEqual({});
    expect(memoryEntries(null, 768 * 1024 ** 2)).toEqual({ TALOS_MEMORY: "576m" });
    expect(memoryEntries("TALOS_MEMORY=3g\n", 4 * GiB)).toEqual({});
    expect(memoryEntries(null, 16 * GiB)).toEqual({});
    expect(memoryEntries("AGENTES_MEMORY=3g\n", 4 * GiB)).toEqual({});
    expect(memoryEntries("DOUGBOT_MEMORY=3g\n", 4 * GiB)).toEqual({});
  });

  test("covers what the app requires: .env.example's required values come from the setup or the compose file", () => {
    const required = [...readFileSync(join(root, ".env.example"), "utf8").matchAll(/^# Required\.\n(\w+)=/gm)].map(
      (m) => m[1],
    );
    expect(required.sort()).toEqual(["DATABASE_URL", "TALOS_SECRET"]);
    expect(Object.keys(secretEntries(null))).toContain("TALOS_SECRET");
    expect(readFileSync(join(root, "docker-compose.yml"), "utf8")).toContain("DATABASE_URL:");
  });

  test("an OAuth client secret registers a tagged device that stays", () => {
    expect(tailscaleKeyEntries(AUTH_KEY, DEFAULT_TAG, null)).toEqual({ TS_AUTHKEY: AUTH_KEY });
    expect(tailscaleKeyEntries(CLIENT_SECRET, "tag:chat", "--ssh --advertise-tags=tag:old")).toEqual({
      TS_AUTHKEY: `${CLIENT_SECRET}?ephemeral=false&preauthorized=true`,
      TS_EXTRA_ARGS: "--ssh --advertise-tags=tag:chat",
    });
    const pasted = `${CLIENT_SECRET}?ephemeral=false`;
    expect(tailscaleKeyEntries(pasted, DEFAULT_TAG, null).TS_AUTHKEY).toBe(pasted);
  });
});

describe("Tailscale", () => {
  const status = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
      BackendState: "Running",
      CurrentTailnet: { Name: "you@example.com", MagicDNSSuffix: "tail1234.ts.net", MagicDNSEnabled: true },
      CertDomains: ["talos.tail1234.ts.net"],
      Self: { DNSName: "talos.tail1234.ts.net.", KeyExpiry: "2027-04-19T12:00:00Z" },
      ...overrides,
    });

  test("on the tailnet with HTTPS: the address, and when its key expires", () => {
    expect(readTailscaleStatus(status())).toEqual({
      kind: "ready",
      url: "https://talos.tail1234.ts.net",
      keyExpiry: "2027-04-19T12:00:00Z",
    });
    // A tagged device's key doesn't expire.
    expect(readTailscaleStatus(status({ Self: { DNSName: "talos.tail1234.ts.net." } }))).toMatchObject({
      keyExpiry: null,
    });
  });

  test("the tailnet settings it needs, each with the click that fixes it", () => {
    expect(readTailscaleStatus(status({ CertDomains: null }))).toEqual({ kind: "problem", problem: PROBLEMS.https });
    expect(readTailscaleStatus(status({ CurrentTailnet: { MagicDNSEnabled: false }, CertDomains: [] }))).toEqual({
      kind: "problem",
      problem: PROBLEMS.magicDns,
    });
    expect(PROBLEMS.https.fix).toContain("Enable HTTPS");
    expect(PROBLEMS.magicDns.fix).toContain("Enable MagicDNS");
  });

  test("still on its way: starting, logging in, or waiting for approval", () => {
    expect(readTailscaleStatus(status({ BackendState: "NeedsMachineAuth" }))).toEqual({
      kind: "waiting",
      reason: "approval",
    });
    expect(readTailscaleStatus(status({ BackendState: "NeedsLogin" }))).toEqual({ kind: "waiting", reason: "login" });
    expect(readTailscaleStatus(status({ BackendState: "Starting" }))).toEqual({ kind: "waiting", reason: "starting" });
    expect(readTailscaleStatus("not json")).toEqual({ kind: "waiting", reason: "starting" });
  });

  test("the container's log says what went wrong; the latest line wins", () => {
    const refused = "boot: 2026/10/21 tailscale up failed: backend error: invalid key: API key kAbC123CNTRL not valid";
    expect(diagnoseTailscaleLogs(refused, DEFAULT_TAG)).toEqual(PROBLEMS.key);
    expect(diagnoseTailscaleLogs("requested tags [tag:agentes] are invalid or not permitted", "tag:x")).toMatchObject({
      check: "tailscale.tag",
      error: expect.stringContaining("tag:x"),
    });
    expect(
      diagnoseTailscaleLogs("boot: machine authorization required, please visit the admin panel", DEFAULT_TAG),
    ).toBe("approval");
    expect(
      diagnoseTailscaleLogs(
        "serve proxy: … To make it work, ensure that HTTPS is enabled for your tailnet",
        DEFAULT_TAG,
      ),
    ).toEqual(PROBLEMS.https);
    expect(diagnoseTailscaleLogs(`${refused}\nmachine authorization required`, DEFAULT_TAG)).toBe("approval");
    expect(diagnoseTailscaleLogs('boot: tailscaled in state "Starting", waiting', DEFAULT_TAG)).toBeNull();
  });

  test("addresses Tailscale gives", () => {
    expect(isTailnetUrl("https://talos.tail1234.ts.net")).toBe(true);
    expect(isTailnetUrl("http://talos.tail1234.ts.net")).toBe(false);
  });

  test("the name on the tailnet: TALOS's, or the old default an older compose file joined under", () => {
    expect(tailnetHostname(null)).toBe("talos");
    expect(tailnetHostname("PUBLIC_URL=http://localhost:3000\n")).toBe(DEFAULT_HOSTNAME);
    expect(tailnetHostname("TS_HOSTNAME=chat\nPUBLIC_URL=https://chat.tail1234.ts.net\n", true)).toBe("chat");
    // Joined under the old compose file's default, with no TS_HOSTNAME: its address stays.
    expect(tailnetHostname("PUBLIC_URL=https://agentes.tail1234.ts.net\n", true)).toBe("agentes");
    // The current compose file's default is TALOS's: a server it put on the tailnet is there as talos.
    expect(tailnetHostname("PUBLIC_URL=https://talos.tail1234.ts.net\n", false)).toBe("talos");
    expect(DEFAULT_TAG).toBe("tag:talos");
  });

  test("each compose file tells the app its own service's name, for the commands the app shows (ADR 0158)", () => {
    for (const [file, service] of [
      ["docker-compose.yml", "talos"],
      ["deploy/coolify/docker-compose.yaml", "agentes"],
      ["deploy/swas/compose.cliente.yml", "agentes"],
    ] as const) {
      const { services } = Bun.YAML.parse(readFileSync(join(root, file), "utf8")) as {
        services: Record<string, { environment?: Record<string, string> | string[] }>;
      };
      const environment = services[service]?.environment ?? {};
      const said = Array.isArray(environment)
        ? environment.find((line) => line.startsWith("DOUG_COMPOSE_SERVICE="))?.split("=")[1]
        : environment.DOUG_COMPOSE_SERVICE;
      expect([file, said]).toEqual([file, service]);
    }
  });

  test("an install an older compose file made keeps its database, address and settings on the current one", () => {
    const old = "services:\n  postgres:\n    image: x\n  agentes:\n    image: y\n";
    expect(appServiceOf(old)).toBe("agentes");
    expect(appServiceOf(readFileSync(join(root, "docker-compose.yml"), "utf8"))).toBe("talos");
    expect(appServiceOf(null)).toBe("talos");
    const env =
      "AGENTES_SECRET=s\nPOSTGRES_PASSWORD=p\nAGENTES_IMAGE=ghcr.io/talosapp/talos:1.2.0\nAGENTES_MEMORY=3g\n";
    expect(legacyEntries(env, true)).toEqual({
      TALOS_MEMORY: "3g",
    });
    expect(
      legacyEntries(`${env}POSTGRES_USER=agentes\nPOSTGRES_DB=agentes\nTALOS_IMAGE=x\nTALOS_MEMORY=3g\n`, true),
    ).toEqual({});
    // The original project's image is never carried over, and one already in TALOS_IMAGE becomes TALOS's.
    const upstream = "AGENTES_IMAGE=ghcr.io/agentes-chat/agentes:latest\nAGENTES_MEMORY=3g\n";
    expect(legacyEntries(upstream, true)).toEqual({
      TALOS_MEMORY: "3g",
    });
    // The DougBot names are the newer legacy names: they win over AGENTES_ when both are there.
    expect(
      legacyEntries(
        "AGENTES_IMAGE=ghcr.io/example/old:1\nDOUGBOT_IMAGE=ghcr.io/example/new:2\nDOUGBOT_MEMORY=2g\n",
        true,
      ),
    ).toEqual({
      TALOS_IMAGE: "ghcr.io/example/new:2",
      TALOS_MEMORY: "2g",
    });
    expect(ownImageEntries("TALOS_IMAGE=ghcr.io/agentes-chat/agentes@sha256:abc\n")).toEqual({
      TALOS_IMAGE: IMAGE,
    });
    expect(ownImageEntries("TALOS_IMAGE=ghcr.io/talosapp/talos:1.2.0\n")).toEqual({
      TALOS_IMAGE: IMAGE,
    });
    // The current compose file still reads the legacy alias when TALOS_IMAGE is absent, so an upstream image there is replaced too.
    expect(ownImageEntries("DOUGBOT_IMAGE=ghcr.io/talosapp/talos:latest\n")).toEqual({
      TALOS_IMAGE: IMAGE,
    });
    // A TALOS_IMAGE already chosen wins over the alias and is never overwritten because of it.
    expect(
      ownImageEntries("TALOS_IMAGE=ghcr.io/example/fork:1\nDOUGBOT_IMAGE=ghcr.io/talosapp/talos:latest\n"),
    ).toEqual({});
    expect(appImageOf("DOUGBOT_IMAGE=ghcr.io/example/fork:1\n")).toBe("ghcr.io/example/fork:1");
    expect(appImageOf("TALOS_IMAGE=ghcr.io/example/fork:1\nDOUGBOT_IMAGE=ghcr.io/example/other:2\n")).toBe(
      "ghcr.io/example/fork:1",
    );
    // Optional-service images of the original project are never carried over.
    expect(ownImageEntries("TALOS_BACKUP_IMAGE=ghcr.io/agentes-chat/backup:latest\n")).toEqual({});
    // The WhatsApp gateway built by hand from the old instructions becomes the fork's image; any other custom one stays.
    expect(ownImageEntries("WHATSAPP_GATEWAY_IMAGE=evolution-go:local\n")).toEqual({
      WHATSAPP_GATEWAY_IMAGE,
    });
    expect(ownImageEntries("WHATSAPP_GATEWAY_IMAGE=my-registry/evolution-go:0.7.3\n")).toEqual({});
    // Sidecar images outside this fork, including the public DougBot ones, are replaced in the key the install chose.
    expect(ownImageEntries("WHATSAPP_GATEWAY_IMAGE=ghcr.io/talosapp/whatsapp:latest\n")).toEqual({
      WHATSAPP_GATEWAY_IMAGE,
    });
    expect(ownImageEntries("DOUGBOT_MEETING_EGRESS_IMAGE=ghcr.io/dougbotapp/meeting-egress:latest\n")).toEqual({
      DOUGBOT_MEETING_EGRESS_IMAGE: "ghcr.io/personed/meeting-egress:edge",
    });
    expect(ownImageEntries("TALOS_MEETING_BOT_IMAGE=ghcr.io/talosapp/meeting-bot:latest\n")).toEqual({
      TALOS_MEETING_BOT_IMAGE: "ghcr.io/personed/meeting-bot:edge",
    });
    expect(legacyEntries("AGENTES_BACKUP_IMAGE=ghcr.io/agentes-chat/backup:latest\n", true)).toEqual({});
    // The compose file pulls TALOS's own, with the same defaults.
    const current = readFileSync(join(root, "docker-compose.yml"), "utf8");
    expect(current).not.toMatch(/ghcr\.io\/agentes-chat\//);
    expect(appImageOf(upstream)).toBe(IMAGE);
    expect(appImageOf(env)).toBe(IMAGE);
    expect(namesUpstreamImage("image: ghcr.io/agentes-chat/backup:latest")).toBe(false);
    expect(namesUpstreamImage(`image: \${AGENTES_IMAGE:-ghcr.io/agentes-chat/agentes:latest}`)).toBe(true);
    // The upstream TALOS image is replaced, but unlike the original project it is not a folder the setup refuses.
    expect(namesUpstreamImage('image: "${TALOS_IMAGE:-${DOUGBOT_IMAGE:-ghcr.io/talosapp/talos:latest}}"')).toBe(false);
    const upstreamCompose =
      'services:\n  talos:\n    image: "${TALOS_IMAGE:-${DOUGBOT_IMAGE:-ghcr.io/talosapp/talos:latest}}"\n';
    expect(composeImageEntries(upstreamCompose, null)).toEqual({ TALOS_IMAGE: IMAGE });
    expect(composeImageEntries(upstreamCompose, "TALOS_IMAGE=ghcr.io/example/fork:1\n")).toEqual({});
    expect(composeImageEntries(upstreamCompose, "DOUGBOT_IMAGE=ghcr.io/example/fork:1\n")).toEqual({});
    expect(composeImageEntries(upstreamCompose, "DOUGBOT_IMAGE=ghcr.io/talosapp/talos:latest\n")).toEqual({
      DOUGBOT_IMAGE: IMAGE,
    });
    expect(composeImageEntries(upstreamCompose, null, { DOUGBOT_IMAGE: "ghcr.io/example/fork:1" })).toEqual({
      DOUGBOT_IMAGE: "ghcr.io/example/fork:1",
    });
    expect(composeImageEntries(upstreamCompose, null, { TALOS_IMAGE: "ghcr.io/talosapp/talos:latest" })).toEqual({});
    const legacyKeyCompose = 'services:\n  talos:\n    image: "${AGENTES_IMAGE:-ghcr.io/talosapp/talos:latest}"\n';
    expect(composeImageEntries(legacyKeyCompose, null)).toEqual({ AGENTES_IMAGE: IMAGE });
    expect(composeImageEntries(legacyKeyCompose, "AGENTES_IMAGE=ghcr.io/example/fork:1\n")).toEqual({});
    expect(composeImageEntries(legacyKeyCompose, "AGENTES_IMAGE=ghcr.io/talosapp/talos:latest\n")).toEqual({
      AGENTES_IMAGE: IMAGE,
    });
    // A reused compose file whose sidecar fallbacks are upstream gets overrides in the keys that file reads, even when
    // the .env does not name those keys yet.
    const upstreamSidecars =
      "services:\n" +
      '  whatsapp:\n    image: "${WHATSAPP_GATEWAY_IMAGE:-ghcr.io/talosapp/whatsapp:latest}"\n' +
      '  meeting-egress:\n    image: "${TALOS_MEETING_EGRESS_IMAGE:-${DOUGBOT_MEETING_EGRESS_IMAGE:-ghcr.io/talosapp/meeting-egress:latest}}"\n' +
      '  meeting-bot:\n    image: "${DOUGBOT_MEETING_BOT_IMAGE:-ghcr.io/talosapp/meeting-bot:latest}"\n';
    expect(composeImageEntries(upstreamSidecars, null)).toEqual({
      WHATSAPP_GATEWAY_IMAGE,
      TALOS_MEETING_EGRESS_IMAGE: "ghcr.io/personed/meeting-egress:edge",
      DOUGBOT_MEETING_BOT_IMAGE: "ghcr.io/personed/meeting-bot:edge",
    });
    expect(
      composeImageEntries(upstreamSidecars, "DOUGBOT_MEETING_EGRESS_IMAGE=my-registry/meeting-egress:1\n"),
    ).toEqual({
      WHATSAPP_GATEWAY_IMAGE,
      DOUGBOT_MEETING_BOT_IMAGE: "ghcr.io/personed/meeting-bot:edge",
    });
    expect(composeImageEntries("services:\n  talos:\n    image: ghcr.io/example/fork:1\n", null)).toEqual({});
    // A new install, or one the current compose file made: nothing.
    expect(legacyEntries(env, false)).toEqual({});
    expect(legacyEntries(null, true)).toEqual({});
    // The current file reads those names, with TALOS's defaults.
    const compose = readFileSync(join(root, "docker-compose.yml"), "utf8");
    expect(compose).toContain(`TS_HOSTNAME: "$\{TS_HOSTNAME:-talos}"`);
    expect(compose).toContain('image: "${TALOS_IMAGE:-');
  });
});

describe("Docker", () => {
  test("Compose versions, as each build prints them", () => {
    expect(versionAtLeast("2.23.1", "2.23.1")).toBe(true);
    expect(versionAtLeast("v2.29.7-desktop.1", "2.23.1")).toBe(true);
    expect(versionAtLeast("2.21.0", "2.23.1")).toBe(false);
    expect(versionAtLeast("1.29.2", "2.23.1")).toBe(false);
    expect(versionAtLeast("unknown", "2.23.1")).toBe(false);
  });

  test("a port in use names the port and the fix", () => {
    const app = diagnoseCompose(
      "Error response from daemon: driver failed programming external connectivity on endpoint x-agentes-1 (abc): Bind for 127.0.0.1:3000 failed: port is already allocated",
      "linux",
    );
    expect(app).toMatchObject({ check: "port", error: expect.stringContaining("Port 3000") });
    expect(app?.fix).toContain("HOST_PORT=3001");
    expect(app?.fix).toContain("ss -ltnp 'sport = :3000'");
    const web = diagnoseCompose(
      "Error response from daemon: Ports are not available: exposing port TCP 0.0.0.0:443 -> 0.0.0.0:0: listen tcp 0.0.0.0:443: bind: address already in use",
      "darwin",
    );
    expect(web).toMatchObject({ check: "port", error: expect.stringContaining("ports 80 and 443") });
    expect(web?.fix).toContain("lsof -nP -iTCP:443");
  });

  test("Docker itself: not running, not allowed, out of disk; anything else is shown as is", () => {
    expect(
      diagnoseCompose("Cannot connect to the Docker daemon at unix:///var/run/docker.sock.", "linux"),
    ).toMatchObject({
      check: "docker.daemon",
    });
    expect(
      diagnoseCompose(
        "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock",
        "linux",
      ),
    ).toMatchObject({ check: "docker.permission" });
    expect(diagnoseCompose("write /var/lib/docker/tmp/x: no space left on device", "linux")).toMatchObject({
      check: "disk",
    });
    expect(diagnoseCompose("something new went wrong", "linux")).toBeNull();
    // A refused image is the cause, not the "No such image" lines Compose adds about the others.
    const refused = diagnoseCompose(
      [
        "Image ghcr.io/agentes-chat/agentes:latest Error Head",
        '"https://ghcr.io/v2/agentes-chat/agentes/manifests/latest": denied',
        "Error response from daemon: No such image: pgvector/pgvector:0.8.7-pg18",
      ].join("\n"),
      "darwin",
    );
    expect(refused).toMatchObject({
      check: "image",
      error: "Docker couldn't download ghcr.io/agentes-chat/agentes:latest: the registry refused it.",
    });
    expect(refused?.fix).toContain("docker login ghcr.io");
    // Docker 29 says it on the image's line alone.
    expect(
      diagnoseCompose(
        "Image ghcr.io/agentes-chat/agentes:latest Error error from registry: denied\ndenied\nError response from daemon: error from registry: denied",
        "linux",
      ),
    ).toMatchObject({
      error: "Docker couldn't download ghcr.io/agentes-chat/agentes:latest: the registry refused it.",
    });
  });

  test("the app's own refusal names the values to fix", () => {
    const logs =
      "Invalid configuration:\n  - AGENTES_SECRET is required\n  - PUBLIC_URL: Invalid URL\n\nCopy .env.example";
    expect(diagnoseAppLogs(logs)).toMatchObject({
      check: "app.config",
      error: "The app refused its configuration: AGENTES_SECRET is required. PUBLIC_URL: Invalid URL.",
    });
    expect(diagnoseAppLogs('{"level":"info","msg":"starting agentes.chat"}')).toBeNull();
  });

  test("a database the original project migrated is said as such, with a folder of TALOS's own as the way out", () => {
    const refusal = (reason: string) =>
      JSON.stringify({
        level: "error",
        msg: "refusing to migrate: the database's migrations don't match this build",
        reason,
      });
    const ahead = refusal(
      "The database has 403 migrations that share migrations up to 0280_outbox_last_error_status with this build, then differ from 0281_task_thread_conversations on: it was migrated by another build (such as agentes.chat or a fork) using the same data folder, not by a newer version of this one.",
    );
    const sameLength = refusal(
      "Migration 0281_task_thread_conversations was changed after it was applied (the database has another version of it).",
    );
    for (const logs of [ahead, sameLength]) {
      expect(diagnoseAppLogs(logs)).toMatchObject({ check: "database.other_build" });
      expect(diagnoseAppLogs(logs)?.fix).toContain("--dir ~/talos");
    }
    // A database a newer TALOS migrated isn't another project's.
    expect(
      diagnoseAppLogs(refusal("it was migrated by a newer version. Deploy that version (or newer) instead.")),
    ).toBeNull();
  });

  test("a folder the original project made is left as it is", () => {
    const problem = upstreamFolderProblem("/home/ana/agentes");
    expect(problem.check).toBe("folder.upstream");
    expect(problem.error).toContain("/home/ana/agentes is an install of the original project");
    expect(problem.fix).toContain("Nothing here was changed");
  });
});

describe("the agents' computer", () => {
  const GB = 1024 ** 3;
  const server: ThisMachine = {
    platform: "linux",
    arch: "x64",
    memory: 8 * GB,
    root: true,
    systemd: true,
    bpf: true,
    apt: true,
    connected: false,
  };
  const mac: ThisMachine = {
    ...server,
    platform: "darwin",
    memory: 16 * GB,
    root: false,
    systemd: false,
    bpf: false,
    apt: false,
  };

  test("yes by default on a Linux server with room for agents' screens, and on a Mac", () => {
    expect(computerOffer(server, null, false, DIR)).toEqual({ mac: false, simple: false, yes: true, why: null });
    // A "4 GB" server reports a little less.
    expect(computerOffer({ ...server, memory: 3.8 * GB }, null, false, DIR)).toMatchObject({ yes: true });
    expect(computerOffer(mac, null, false, DIR)).toEqual({ mac: true, simple: false, yes: true, why: null });
  });

  test("no by default under 4 GB, or without apt-get for the screens' and browsers' packages, saying why", () => {
    expect(computerOffer({ ...server, memory: 2 * GB }, null, false, DIR)).toEqual({
      mac: false,
      simple: false,
      yes: false,
      why: "This machine has 2 GB of memory. Each agent's screen needs about 0.2 GB, and its browser 0.6 GB more.",
    });
    expect(computerOffer({ ...server, memory: 1.9 * GB }, null, false, DIR)).toMatchObject({
      why: expect.stringMatching(/^This machine has 1\.9 GB of memory\./),
    });
    expect(computerOffer({ ...server, apt: false }, null, false, DIR)).toEqual({
      mac: false,
      simple: false,
      yes: false,
      why: "This machine has no apt-get, so the packages agents' screens and browsers need would be yours to install.",
    });
  });

  test("skipped where it can't be, each with the reason and what to do instead", () => {
    const why = (machine: ThisMachine, content: string | null = null, image = false) => {
      const offer = computerOffer(machine, content, image, DIR);
      return "problem" in offer ? offer.problem : null;
    };
    for (const open of ["ALLOW_SIGNUP=true\n", "ALLOW_SIGNUP=1\n", "ALLOW_SIGNUP=yes\n"]) {
      expect(why(server, open)?.error).toContain("Sign-up is open here (ALLOW_SIGNUP=true)");
    }
    expect(why(server, "ALLOW_SIGNUP=false\n")).toBeNull();
    // Every workspace gets a computer from a provisioner, and the server takes no other.
    expect(why(server, "MACHINE_PROVISIONING=external\n")).toEqual({
      check: "computer",
      error:
        "Each workspace here gets a computer of its own from a provisioner (MACHINE_PROVISIONING=external), and no other computer joins it.",
      fix: "Set MACHINE_PROVISIONING=off in .env to use this machine instead.",
    });
    expect(why(server, "MACHINE_PROVISIONING=off\n")).toBeNull();
    expect(why({ ...server, root: false })?.error).toContain("needs root");
    expect(why({ ...server, systemd: false })?.error).toContain("systemd isn't running");
    // Ubuntu's systemd can't keep each agent its own user: offered in simple mode instead (ADR 0153 §5).
    expect(why({ ...server, bpf: false })).toBeNull();
    expect(why(server, null, true)?.fix).toBe(
      "Run the installer on the server for this folder instead, with --dir <folder> --computer yes: https://talos.app/docs/install-on-a-server#computers",
    );
    expect(why({ ...server, platform: "win32" })?.error).toBe("The agents' computer runs on Linux or a Mac.");
    // Already a computer of some server: its service would be replaced.
    for (const machine of [server, mac]) {
      expect(why({ ...machine, connected: true })?.error).toBe(
        "This machine is already connected to TALOS as a computer, so it can't also be this server's own.",
      );
    }
    for (const machine of [
      { ...server, root: false },
      { ...server, systemd: false },
      { ...server, connected: true },
    ]) {
      expect(why(machine)?.fix).toContain("Settings › Devices");
    }
  });

  test("a runner's config.json is a connected computer's when it has a token", () => {
    expect(connectedConfig('{ "server": "https://agentes.chat", "token": "agm_x" }')).toBe(true);
    for (const text of [null, "", "{}", '{ "mode": "system" }', '{ "token": "" }', "not json"]) {
      expect([text, connectedConfig(text)]).toEqual([text, false]);
    }
  });

  test(".env remembers the answer: a token for yes, the key left empty for no", () => {
    expect(computerOf(null)).toBeNull();
    expect(computerOf("AGENTES_SECRET=x\n")).toBeNull();
    expect(computerOf(`HOST_COMPUTER_TOKEN=${"t".repeat(64)}\n`)).toBe("on");
    expect(computerOf("HOST_COMPUTER_TOKEN=\n")).toBe("off");
  });

  test("this machine reaches the app where the compose file publishes it", () => {
    expect(appOnThisMachine(null)).toBe("http://127.0.0.1:3000");
    expect(appOnThisMachine("HOST_PORT=3001\n")).toBe("http://127.0.0.1:3001");
    expect(appOnThisMachine("BIND_ADDRESS=0.0.0.0\n")).toBe("http://127.0.0.1:3000");
    expect(appOnThisMachine("BIND_ADDRESS=[::]\n")).toBe("http://127.0.0.1:3000");
    // Published on one address only: loopback isn't it, and whatever answers there isn't TALOS.
    expect(appOnThisMachine("BIND_ADDRESS=10.0.0.5\nHOST_PORT=8080\n")).toBe("http://10.0.0.5:8080");
  });

  test("set up with the server's own installer: system mode on Linux, as the person on a Mac", () => {
    const linux = computerInstall({
      mac: false,
      server: "http://127.0.0.1:3001",
      tokenFile: "/opt/agentes/host-computer-token",
      commands: true,
    });
    expect(linux).toEqual({
      server: "http://127.0.0.1:3001",
      script: "http://127.0.0.1:3001/api/machines/install.sh",
      args: [
        "--system",
        "--desktop",
        "--server",
        "http://127.0.0.1:3001",
        "--host-token-file",
        "/opt/agentes/host-computer-token",
      ],
    });
    const onMac = computerInstall({
      mac: true,
      server: "http://127.0.0.1:3000",
      tokenFile: "/Users/ana/my agentes/host-computer-token",
      commands: false,
    });
    expect(onMac.args).toEqual([
      "--server",
      "http://127.0.0.1:3000",
      "--host-token-file",
      "/Users/ana/my agentes/host-computer-token",
      "--no-exec",
    ]);
    expect(computerCommand(onMac)).toBe(
      "curl -fsSL http://127.0.0.1:3000/api/machines/install.sh | sh -s -- --server http://127.0.0.1:3000 --host-token-file '/Users/ana/my agentes/host-computer-token' --no-exec",
    );
  });

  describe("what the run decides, question by question", () => {
    const TOKEN = `HOST_COMPUTER_TOKEN=${"t".repeat(64)}\n`;
    const decide = (
      machine: ThisMachine,
      over: Partial<Parameters<typeof decideComputer>[0]> = {},
    ): ReturnType<typeof decideComputer> =>
      decideComputer({
        offer: computerOffer(machine, over.content ?? null, false, DIR),
        content: null,
        installed: null,
        answers: {},
        server: "http://127.0.0.1:3000",
        tokenFile: "/opt/agentes/host-computer-token",
        ...over,
      });
    const plan = (d: ReturnType<typeof decideComputer>) => ("plan" in d ? d.plan : null);

    test("a first run asks, yes by default; yes writes a new token, no the key left empty", () => {
      expect(decide(server)).toEqual({ ask: "computer", yes: true });
      expect(decide({ ...server, memory: 2 * GB })).toEqual({ ask: "computer", yes: false });
      const yes = decide(server, { answers: { on: true } });
      expect(plan(yes)).toMatchObject({ state: "on", mac: false, commands: true, kept: false });
      expect("entries" in yes && yes.entries.HOST_COMPUTER_TOKEN).toMatch(/^[A-Za-z0-9+/]{64}$/);
      expect(decide(server, { answers: { on: false } })).toEqual({
        plan: { state: "off", wasOn: false },
        entries: { HOST_COMPUTER_TOKEN: "" },
      });
    });

    test("on a Mac a second question, commands, yes by default", () => {
      expect(decide(mac, { answers: { on: true } })).toEqual({ ask: "commands", yes: true });
      const no = plan(decide(mac, { answers: { on: true, commands: false } }));
      expect(no).toMatchObject({ state: "on", mac: true, commands: false });
      expect(no?.state === "on" && no.install.args).toContain("--no-exec");
      expect(plan(decide(mac, { commands: "yes", answers: { on: true } }))).toMatchObject({ commands: true });
    });

    test("a run again asks nothing: .env has the answer, the installed service whether commands are on", () => {
      const again = decide(server, { content: TOKEN });
      expect(again).toEqual({ plan: expect.objectContaining({ state: "on", kept: true }), entries: {} });
      expect(decide(server, { content: "HOST_COMPUTER_TOKEN=\n" })).toEqual({
        plan: { state: "off", wasOn: false },
        entries: {},
      });
      for (const installed of [true, false]) {
        expect(plan(decide(mac, { content: TOKEN, installed }))).toMatchObject({ commands: installed, kept: true });
      }
      // On before, but nothing installed yet (the first run stopped short): still no question, commands on.
      expect(plan(decide(mac, { content: TOKEN }))).toMatchObject({ state: "on", commands: true, kept: true });
    });

    test("flags answer without asking; one given sets the computer up again", () => {
      expect(plan(decide(server, { computer: "yes" }))).toMatchObject({ state: "on", kept: false });
      expect(plan(decide(server, { content: TOKEN, computer: "yes" }))).toMatchObject({ state: "on", kept: false });
      expect(plan(decide(server, { content: TOKEN, commands: "no" }))).toMatchObject({ commands: false, kept: false });
      // Turned off after a yes: the token goes, and the run says how to remove what ran agents here.
      expect(decide(server, { content: TOKEN, computer: "no" })).toEqual({
        plan: { state: "off", wasOn: true },
        entries: { HOST_COMPUTER_TOKEN: "" },
      });
    });

    test("where it can't be: skipped and .env left alone, refused when asked for, stopped when the server wouldn't start", () => {
      const noRoot = { ...server, root: false };
      // Not asked: the run says why, and what makes this machine the agents' computer.
      expect(decide(noRoot)).toEqual({
        plan: { state: "skipped", why: `${notRoot(DIR).error} ${notRoot(DIR).fix}` },
        entries: {},
      });
      expect(decide(noRoot, { computer: "yes" })).toEqual({ problem: expect.objectContaining({ check: "computer" }) });
      expect(decide(noRoot, { computer: "no" })).toEqual({
        plan: { state: "off", wasOn: false },
        entries: { HOST_COMPUTER_TOKEN: "" },
      });
      // Run again as someone else: the computer set up earlier stays on.
      expect(decide(noRoot, { content: TOKEN })).toMatchObject({ plan: { state: "skipped" }, entries: {} });
      // Sign-up opened, or a provisioner turned on, after a yes: the server refuses to start with either.
      expect(decide(server, { content: `${TOKEN}ALLOW_SIGNUP=true\n` })).toEqual({
        problem: {
          check: "computer",
          error:
            "TALOS doesn't start with this machine's token (HOST_COMPUTER_TOKEN in .env) and ALLOW_SIGNUP=true together.",
          fix: "Set ALLOW_SIGNUP=false in .env, or run the setup again with --computer no.",
        },
      });
      const provisioned = decide(server, { content: `${TOKEN}MACHINE_PROVISIONING=external\n` });
      expect("problem" in provisioned && provisioned.problem.fix).toBe(
        "Set MACHINE_PROVISIONING=off in .env, or run the setup again with --computer no.",
      );
      expect(decide(server, { content: `${TOKEN}MACHINE_PROVISIONING=external\n`, computer: "no" })).toEqual({
        plan: { state: "off", wasOn: true },
        entries: { HOST_COMPUTER_TOKEN: "" },
      });
    });

    test("--computer yes as a user other than root on Linux: refused with the command that runs it as root here; as root, and on a Mac, it goes on", () => {
      const user = { ...server, root: false };
      // Simple mode (no BPF_FRAMEWORK) makes the user its agents share, as root too.
      for (const machine of [user, { ...user, bpf: false }]) {
        expect(decide(machine, { computer: "yes" })).toEqual({ problem: notRoot(DIR) });
      }
      expect(computerOffer(user, null, false, "/home/ana/my agentes")).toEqual({
        problem: notRoot("'/home/ana/my agentes'"),
      });
      expect(plan(decide(server, { computer: "yes" }))).toMatchObject({ state: "on", mac: false });
      // A Mac needs no root: agents work as the person, who is still asked about commands.
      expect(decide(mac, { computer: "yes" })).toEqual({ ask: "commands", yes: true });
    });
  });

  test("--computer yes as a user other than root on Linux stops the run before Docker, any question or any file", () => {
    // The CLI itself, as that user on whatever machine runs this; docker is a stub that notes its calls.
    const bin = mkdtempSync(join(tmpdir(), "agentes-setup-bin-"));
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "agentes-setup-dir-")));
    try {
      const calls = join(bin, "calls.log");
      writeFileSync(join(bin, "docker"), `#!/bin/sh\necho "docker $*" >> "${calls}"\nexit 1\n`, { mode: 0o755 });
      const script = [
        'Object.defineProperty(process, "platform", { value: "linux" });',
        "process.getuid = () => 1000;",
        `const { main } = await import(${JSON.stringify(join(import.meta.dir, "../src/cli.ts"))});`,
        'process.exitCode = await main(["--computer", "yes", "--json"]);',
      ].join("\n");
      const env = { PATH: bin, HOME: bin, LANG: "en_US.UTF-8" };
      const run = Bun.spawnSync([process.execPath, "-e", script], { cwd: dir, env });
      expect(JSON.parse(run.stdout.toString())).toEqual({ ok: false, ...notRoot(quoteEnvValue(dir)) });
      expect(run.exitCode).toBe(1);
      expect(existsSync(calls)).toBe(false);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(bin, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("whether the installed service lets agents run commands, from its own arguments", () => {
    const unit = (args: string) =>
      `[Unit]\nDescription=agentes.chat runner\n\n[Service]\nExecStart="/opt/agentes-runner/bin/bun" "/opt/agentes-runner/agentes-runner.mjs" ${args}\n`;
    expect(installedCommands(unit("host --server http://127.0.0.1:3000 --token-file /opt/agentes/t"))).toBe(true);
    expect(installedCommands(unit("host --server http://127.0.0.1:3000 --no-exec"))).toBe(false);
    const plist = (args: string[]) =>
      `<key>ProgramArguments</key>\n  <array>\n    ${args.map((a) => `<string>${a}</string>`).join("\n    ")}\n  </array>`;
    expect(installedCommands(plist(["/usr/local/bin/bun", "host", "--no-exec"]))).toBe(false);
    expect(installedCommands(plist(["/usr/local/bin/bun", "host"]))).toBe(true);
    // A connected computer's own service, or none.
    expect(installedCommands(unit("start"))).toBeNull();
    expect(installedCommands(plist(["/usr/local/bin/bun", "start"]))).toBeNull();
    expect(installedCommands(null)).toBeNull();
  });

  test("a computer kept from an earlier run is left running only when it's up to date", () => {
    const fine = { kept: true, running: true, state: "on" as const, installed: "runner v1", served: "runner v1" };
    expect(computerUpToDate(fine)).toBe(true);
    for (const change of [
      { kept: false },
      { running: false },
      { state: "unreachable" as const },
      { state: null },
      { served: "runner v2" },
      { installed: null },
      { installed: null, served: null },
    ]) {
      expect([change, computerUpToDate({ ...fine, ...change })]).toEqual([change, false]);
    }
  });

  test("its state, from the lines it logs: the latest wins, its organizations' lines don't count", () => {
    const at = "2026-10-25T12:00:00.000Z";
    expect(hostState("")).toBeNull();
    expect(
      hostState(
        `${at} agentes-runner 0.9.0: this server's computer for http://127.0.0.1:3000 (/var/lib/agentes-runner)`,
      ),
    ).toBeNull();
    expect(hostState(`${at} can't reach http://127.0.0.1:3000 (Unable to connect); trying again`)).toBe("unreachable");
    expect(
      hostState(`${at} can't reach http://127.0.0.1:3000 (refused); trying again\n${at} serving 0 organizations`),
    ).toBe("on");
    expect(hostState(`${at} serving 1 organization`)).toBe("on");
    expect(hostState(`${at} the server has this computer turned off (no HOST_COMPUTER_TOKEN there): waiting`)).toBe(
      "off",
    );
    expect(
      hostState(`${at} the server refused this computer's token (HOST_COMPUTER_TOKEN): waiting for the right one`),
    ).toBe("refused");
    expect(hostState(`${at} no HOST_COMPUTER_TOKEN to show the server: waiting for it`)).toBe("no_token");
    expect(hostState(`[Acme] ${at} serving 3 organizations`)).toBeNull();
  });
});

describe("usage statistics", () => {
  test("TELEMETRY read as the server reads it: on, off, or not said yet", () => {
    expect(telemetryOf(null)).toBeNull();
    expect(telemetryOf("TELEMETRY=\n")).toBeNull();
    expect(telemetryOf("TELEMETRY=on\n")).toBe("on");
    expect(telemetryOf("TELEMETRY=off\n")).toBe("off");
    expect(telemetryOf("TELEMETRY=False\n")).toBe("off");
    expect(telemetryOf("TELEMETRY=1\n")).toBe("on");
    expect(telemetryOf("TELEMETRY=maybe\n")).toBeNull();
    expect(envFlag("ALLOW_SIGNUP=enabled\n", "ALLOW_SIGNUP")).toBe(true);
    expect(envFlag("ALLOW_SIGNUP=n\n", "ALLOW_SIGNUP")).toBe(false);
  });

  test("asked once, yes by default; either answer goes into .env, and a run again keeps it", () => {
    expect(decideTelemetry({ content: null })).toEqual({
      ask: true,
      value: "on",
      kept: false,
      entries: { TELEMETRY: "on" },
    });
    expect(decideTelemetry({ content: null, answer: false })).toMatchObject({
      value: "off",
      entries: { TELEMETRY: "off" },
    });
    for (const value of ["on", "off"] as const) {
      expect(decideTelemetry({ content: `TELEMETRY=${value}\n` })).toEqual({
        ask: false,
        value,
        kept: true,
        entries: {},
      });
    }
    expect(decideTelemetry({ flag: "off", content: "TELEMETRY=on\n" })).toEqual({
      ask: false,
      value: "off",
      kept: false,
      entries: { TELEMETRY: "off" },
    });
  });
});

describe("the end", () => {
  test("the link the phone app opens, and its QR code", () => {
    const link = appLink("https://talos.tail1234.ts.net");
    expect(link).toBe("talos://connect?server=https%3A%2F%2Ftalos.tail1234.ts.net");
    const rows = qrCode(link).split("\n");
    // Two modules per text row, square, with a quiet border.
    expect(rows.length).toBeGreaterThan(10);
    for (const row of rows) expect([...row].length).toBe([...(rows[0] as string)].length);
    expect(Math.abs([...(rows[0] as string)].length - rows.length * 2)).toBeLessThanOrEqual(1);
  });

  test("what it shows and returns: the link only for https, the computer's failure with agentes.chat still up", () => {
    const app = { health: { status: "ok", version: "1.4.0" }, firstRun: true };
    const choices = { computer: "on" as const, telemetry: "on" as const, jev: "ok" as const };
    const tailnet = theEnd({
      network: "tailscale",
      url: "https://talos.tail1234.ts.net",
      app,
      keyExpiry: null,
      choices,
      failed: null,
      ssh: SSH,
    });
    expect(tailnet.link).toBe("talos://connect?server=https%3A%2F%2Ftalos.tail1234.ts.net");
    expect(tailnet.result).toEqual({
      ok: true,
      network: "tailscale",
      url: "https://talos.tail1234.ts.net",
      health: app.health,
      ownerExists: false,
      appLink: tailnet.link,
      phoneLink: tailnet.link,
      desktopDownload: "https://talos.app/download",
      testflight: null,
      androidApk: null,
      computer: "on",
      telemetry: "on",
      jev: "ok",
      nextSteps: tailnet.steps,
    });
    // A phone opens no http server, and reaches only its own localhost.
    const local = theEnd({
      network: "local",
      url: "http://localhost:3000",
      app,
      keyExpiry: null,
      choices,
      failed: null,
      ssh: SSH,
    });
    expect(local.link).toBeNull();
    expect(local.result).toMatchObject({ appLink: null, phoneLink: null });
    const failed = {
      check: "computer.install",
      error: "Setting up the agents' computer failed: x",
      fix: "Run it again.",
    };
    expect(
      theEnd({
        network: "tailscale",
        url: "https://talos.tail1234.ts.net",
        app,
        keyExpiry: null,
        choices,
        failed,
        ssh: SSH,
      }).result,
    ).toMatchObject({ ok: false, ...failed, url: "https://talos.tail1234.ts.net", appLink: tailnet.link });
    expect(
      theEnd({
        network: "tailscale",
        url: "https://a.ts.net",
        app: null,
        keyExpiry: null,
        choices: null,
        first: ["Run it."],
        failed: null,
        ssh: SSH,
      }),
    ).toMatchObject({ steps: expect.arrayContaining(["Run it."]), result: { ownerExists: null, health: null } });
  });

  test("next steps: the tailnet, the phone, and the key that would expire", () => {
    const steps = nextSteps({
      network: "tailscale",
      url: "https://talos.tail1234.ts.net",
      firstRun: true,
      keyExpiry: "2027-04-19T12:00:00Z",
      ssh: SSH,
    });
    expect(steps[0]).toBe(
      "On your computer, install Tailscale (https://tailscale.com/download) and sign in with the same account. Then open https://talos.tail1234.ts.net and create your owner account with the protected setup link in the server log (docker compose logs talos).",
    );
    expect(steps.join("\n")).toContain('"Disable Key Expiry", or it leaves your tailnet on 2027-04-19');
    const local = nextSteps({
      network: "local",
      url: "http://localhost:3001",
      firstRun: false,
      keyExpiry: null,
      ssh: SSH,
    });
    expect(local).toEqual([
      "Open http://localhost:3001 and sign in.",
      "On a server, open it from your computer through an SSH tunnel:\n$ ssh -L 3001:localhost:3001 ana@203.0.113.7",
      "To get in from your phone, run the setup again and choose Tailscale or a domain.",
    ]);
    const proxy = nextSteps({
      network: "proxy",
      url: "https://chat.example.com",
      firstRun: false,
      keyExpiry: null,
      ssh: SSH,
    });
    expect(proxy[0]).toBe("Open https://chat.example.com and sign in.");
    expect(proxy[1]).toStartWith("Phone: install the TALOS app. Then point the camera at the QR code above");
    expect(proxy[2]).toBe(
      "Mac or Windows: install the TALOS app from https://talos.app/download, then open the App link above on that computer.",
    );
    // An http proxy has no QR code to point at.
    expect(
      nextSteps({ network: "proxy", url: "http://192.168.1.5:3000", firstRun: false, keyExpiry: null, ssh: SSH }),
    ).toEqual(["Open http://192.168.1.5:3000 and sign in."]);
  });

  test("the iPhone app through TestFlight and the desktop app, next to the App link (doug-0055)", () => {
    const testflight = testflightOf(null);
    expect(testflight).toEqual({ url: "https://testflight.apple.com/join/AEMk4kub", code: "AEMk4kub" });
    expect(testflightOf("IOS_TESTFLIGHT_URL=off\n")).toBeNull();
    expect(testflightOf("IOS_TESTFLIGHT_URL=https://testflight.apple.com/join/Zz9\n")).toEqual({
      url: "https://testflight.apple.com/join/Zz9",
      code: "Zz9",
    });
    for (const network of ["tailscale", "domain"] as const) {
      const steps = nextSteps({
        network,
        url: "https://chat.example.com",
        firstRun: true,
        keyExpiry: null,
        ssh: SSH,
        testflight,
      });
      expect(steps[1]).toContain(
        "iPhone: install TestFlight from the App Store, then open https://testflight.apple.com/join/AEMk4kub on the iPhone or type the code AEMk4kub in TestFlight",
      );
      expect(steps).toContain(
        "Mac or Windows: install the TALOS app from https://talos.app/download, then open the App link above on that computer.",
      );
    }
    const end = theEnd({
      network: "domain",
      url: "https://chat.example.com",
      app: null,
      keyExpiry: null,
      choices: null,
      failed: null,
      ssh: SSH,
      testflight,
    });
    expect(end.result).toMatchObject({ desktopDownload: "https://talos.app/download", testflight });
    expect(
      nextSteps({
        network: "domain",
        url: "https://chat.example.com",
        firstRun: true,
        keyExpiry: null,
        ssh: SSH,
        claimed: true,
      })[0],
    ).toBe(
      "Open https://chat.example.com and create the owner's account with the owner link (/owner#claim=…), the only way in until then.",
    );
    // No app reaches a server on this machine only: neither step.
    const local = nextSteps({
      network: "local",
      url: "http://localhost:3000",
      firstRun: true,
      keyExpiry: null,
      ssh: SSH,
      testflight,
    });
    expect(local.join("\n")).not.toContain("TestFlight");
  });

  test("the phone app's sign-in screen, in the words it shows in English and in Portuguese", () => {
    const labels = [mobileEn.auth.server, mobilePtBR.auth.server].flatMap((s) => [s.change, s.scan]);
    const phone = [
      nextSteps({ network: "tailscale", url: "https://a.tail1234.ts.net", firstRun: true, keyExpiry: null, ssh: SSH }),
      nextSteps({ network: "domain", url: "https://chat.example.com", firstRun: false, keyExpiry: null, ssh: SSH }),
    ].map((steps) => steps[1]);
    for (const step of phone) for (const label of labels) expect(step).toContain(`"${label}"`);
  });
});

describe("an SSH tunnel", () => {
  const user = (env: Record<string, string>) => sshTarget(env).user;
  const at = (connection: string) => sshTarget({ USER: "ana", SSH_CONNECTION: connection });

  test("as the person behind sudo, else this user; without either (inside the image), a placeholder, not root", () => {
    expect(user({ SUDO_USER: "ana", USER: "root" })).toBe("ana");
    expect(user({ USER: "ana", LOGNAME: "ana" })).toBe("ana");
    expect(user({ LOGNAME: "ana" })).toBe("ana");
    expect(user({})).toBe("<user>");
    expect(sshTunnel("3000", sshTarget({}))).toBe("ssh -L 3000:localhost:3000 <user>@<server-address>");
  });

  test("to the address the SSH session came in on, unless that one is behind NAT", () => {
    expect(at("198.51.100.20 51234 203.0.113.7 22").host).toBe("203.0.113.7");
    expect(at("192.168.1.20 51234 192.168.1.50 22").host).toBe("192.168.1.50");
    expect(at("100.101.102.103 51234 100.64.0.5 22").host).toBe("100.64.0.5");
    expect(at("2001:db8::1 51234 2001:db8::7 22").host).toBe("2001:db8::7");
    // A cloud's 1:1 NAT: the session came in on a public address this server never sees.
    expect(at("198.51.100.20 51234 172.31.5.6 22").host).toBeNull();
    expect(sshTarget({ USER: "ana" }).host).toBeNull();
    expect(at("").host).toBeNull();
  });

  test("on the port the SSH session came in on, when it isn't 22", () => {
    expect(at("198.51.100.20 51234 203.0.113.7 22").port).toBeNull();
    // Behind NAT the address is unknown, but a 1:1 NAT keeps the port.
    const natted = at("198.51.100.20 51234 172.31.5.6 2222");
    expect(natted).toEqual({ user: "ana", host: null, port: "2222" });
    expect(sshTunnel("3000", natted)).toBe("ssh -p 2222 -L 3000:localhost:3000 ana@<server-address>");
  });

  test("a public domain starts privately: the owner's account through a tunnel to the domain, on the same port", () => {
    const ssh = at("198.51.100.20 51234 172.31.5.6 2222");
    // The tunnel's command on a line of its own ("$ "), to copy whole.
    expect(privateStart({ domain: "chat.example.com", port: "3000", ssh }).steps).toEqual([
      "From your computer, open a tunnel to this server:\n$ ssh -p 2222 -L 3000:localhost:3000 ana@chat.example.com",
      "Open the owner setup link printed in this server's log (docker compose logs talos) and create your account. The link and the tunnel both have to use port 3000 on your computer too: until chat.example.com goes live, setup works only at that address.",
    ]);
  });
});

describe("the plan", () => {
  const linux = computerInstall({
    mac: false,
    server: "http://127.0.0.1:3000",
    tokenFile: "/opt/agentes/host-computer-token",
    commands: true,
  });
  const base: PlanInput = {
    docker: null,
    questions: [],
    envExists: false,
    newSecrets: ["TALOS_SECRET"],
    network: "tailscale",
    publicUrl: { now: null, next: null },
    stop: null,
    hostname: "talos",
    tailscale: "ask",
    domain: null,
    email: "skip",
    computer: { state: "on", mac: false, simple: false, commands: true, install: linux, kept: false },
    requirements: { present: [], install: [] },
    telemetry: { value: "on", kept: false },
    jev: "off",
    compose: null,
    start: true,
    image: false,
  };
  const finishLine =
    "finish: the address, the link that opens the TALOS phone or desktop app on it with its QR code, and what to do next";

  test("an empty directory on a tailnet: every step, in order", () => {
    expect(planSteps(base)).toEqual([
      ".env: create it, readable by you only, with TALOS_SECRET generated",
      "network: Tailscale, COMPOSE_PROFILES=tailscale, device name talos",
      "Tailscale: sign in with a link (or paste an auth key)",
      "email: none for now (set SMTP_URL or MILLIONSEND_API_KEY later)",
      "agents' computer: this machine, each agent a user of its own with a screen (HOST_COMPUTER_TOKEN, also in host-computer-token)",
      "usage statistics: sent to TALOS (TELEMETRY=on)",
      "compose: download docker-compose.yml from https://raw.githubusercontent.com/Personed/DougBot/main/docker-compose.yml",
      "start: docker compose up -d tailscale, wait until it's on the tailnet with HTTPS",
      "PUBLIC_URL: write the address Tailscale gives it (https://<device>.<tailnet>.ts.net)",
      "start: docker compose up -d, wait for the HTTPS certificate and /api/health",
      "agents' computer: curl -fsSL http://127.0.0.1:3000/api/machines/install.sh | sh -s -- --system --desktop --server http://127.0.0.1:3000 --host-token-file /opt/agentes/host-computer-token, then wait up to 90 s for it to answer",
      finishLine,
    ]);
  });

  test("the agents' computer: a Mac, kept, no, turned off, skipped; the usage statistics kept or off", () => {
    const onMac = computerInstall({
      mac: true,
      server: "http://127.0.0.1:3001",
      tokenFile: "/Users/ana/agentes/host-computer-token",
      commands: false,
    });
    const steps = planSteps({
      ...base,
      computer: { state: "on", mac: true, simple: false, commands: false, install: onMac, kept: false },
    });
    expect(steps).toContain(
      "agents' computer: this Mac, agents working as you in folders of their own, commands off (HOST_COMPUTER_TOKEN, also in host-computer-token)",
    );
    expect(steps).toContain(
      "agents' computer: curl -fsSL http://127.0.0.1:3001/api/machines/install.sh | sh -s -- --server http://127.0.0.1:3001 --host-token-file /Users/ana/agentes/host-computer-token --no-exec, then wait up to 90 s for it to answer",
    );
    const kept = planSteps({ ...base, computer: { ...base.computer, kept: true } as PlanInput["computer"] });
    expect(kept).toContain(
      "agents' computer: if it isn't running and up to date, curl -fsSL http://127.0.0.1:3000/api/machines/install.sh | sh -s -- --system --desktop --server http://127.0.0.1:3000 --host-token-file /opt/agentes/host-computer-token, then wait up to 90 s for it to answer",
    );
    const off = planSteps({
      ...base,
      computer: { state: "off", wasOn: false },
      telemetry: { value: "off", kept: false },
    });
    expect(off).toContain("agents' computer: not this machine (connect one later in Settings › Devices)");
    expect(off).toContain("usage statistics: not sent (TELEMETRY=off)");
    expect(off.some((s) => s.includes("install.sh"))).toBe(false);
    expect(planSteps({ ...base, computer: { state: "off", wasOn: true } })).toContain(
      "agents' computer: not this machine any more (HOST_COMPUTER_TOKEN emptied, host-computer-token removed)",
    );
    const skipped = planSteps({
      ...base,
      computer: { state: "skipped", why: notRoot(DIR).error },
      telemetry: { value: "off", kept: true },
    });
    expect(skipped).toContain(`agents' computer: skipped. ${notRoot(DIR).error}`);
    expect(skipped).toContain("usage statistics: keep what .env has (TELEMETRY=off)");
    // Without starting, the install waits for the run that starts it.
    expect(planSteps({ ...base, start: false }).some((s) => s.includes("install.sh"))).toBe(false);
  });

  test("simple mode's runner: TALOS's names, or the earlier ones where its folder already is", () => {
    expect(runnerNamesIn("/home/talos", () => false)).toEqual({
      command: "talos-runner",
      dir: ".talos-runner",
      bundle: "talos-runner.mjs",
    });
    expect(runnerNamesIn("/home/agentes", (p) => p === "/home/agentes/.agentes-runner").command).toBe("agentes-runner");
    expect(computerFiles(false, "/root", "/root/x", true, RUNNER_NAMES.talos)).toEqual({
      unit: "talos-runner",
      service: `${SIMPLE_HOME}/.config/systemd/user/talos-runner.service`,
      bundle: `${SIMPLE_HOME}/.talos-runner/talos-runner.mjs`,
      command: `${SIMPLE_HOME}/.talos-runner/bin/talos-runner`,
      log: null,
    });
  });

  test("simple mode's user: TALOS's, or the old one where its runner already is", () => {
    expect(simpleUserOn(() => false)).toBe("talos");
    expect(simpleUserOn((path) => path === "/home/agentes/.agentes-runner")).toBe("agentes");
  });

  test("simple mode and what the agents need: said before, installed as root, then the computer as its user", () => {
    const simple = computerInstall({
      mac: false,
      simple: true,
      server: "http://127.0.0.1:3000",
      tokenFile: "/opt/agentes/host-computer-token",
      commands: true,
    });
    expect(simple).toEqual({
      server: "http://127.0.0.1:3000",
      script: "http://127.0.0.1:3000/api/machines/install.sh",
      args: ["--server", "http://127.0.0.1:3000", "--host-token-file", `${SIMPLE_HOME}/host-computer-token`],
      user: SIMPLE_USER,
    });
    const steps = planSteps({
      ...base,
      computer: { state: "on", mac: false, simple: true, commands: true, install: simple, kept: false },
      requirements: { present: ["claude"], install: ["browser", "desktop", "codex"] },
    });
    expect(steps).toContain(
      `agents' computer: this machine in simple mode, every agent as the user ${SIMPLE_USER} (no sudo), commands on (HOST_COMPUTER_TOKEN, also in host-computer-token)`,
    );
    expect(steps).toContain("already here for the agents: claude");
    const at = (start: string) => steps.findIndex((l) => l.startsWith(start));
    expect(steps[at("install for the agents")]).toBe(
      "install for the agents: curl -fsSL http://127.0.0.1:3000/api/machines/install.sh | sh -s -- --requirements browser,desktop,codex",
    );
    expect(steps[at(`user ${SIMPLE_USER}`)]).toBe(
      `user ${SIMPLE_USER}: create it if missing (no sudo), keep its services running (loginctl enable-linger), give it ${SIMPLE_HOME}/host-computer-token`,
    );
    expect(steps[at("agents' computer: curl")]).toBe(
      `agents' computer: curl -fsSL http://127.0.0.1:3000/api/machines/install.sh | runuser -u ${SIMPLE_USER} -- sh -s -- --server http://127.0.0.1:3000 --host-token-file ${SIMPLE_HOME}/host-computer-token, then wait up to 90 s for it to answer`,
    );
    // In that order, after TALOS is up.
    expect(at("start: docker compose up -d,")).toBeLessThan(at("install for the agents"));
    expect(at("install for the agents")).toBeLessThan(at(`user ${SIMPLE_USER}`));
    expect(at(`user ${SIMPLE_USER}`)).toBeLessThan(at("agents' computer: curl"));
  });

  test("Jev: a key given is checked when the setup runs; one in .env stays; none says nothing", () => {
    const jev = (value: PlanInput["jev"]) => planSteps({ ...base, jev: value }).filter((l) => l.startsWith("Jev"));
    expect(jev("unchecked")).toEqual(["Jev: TYPESAFE_API_KEY from --typesafe-key, checked when the setup runs"]);
    expect(jev("kept")).toEqual(["Jev: keep what .env has (TYPESAFE_API_KEY)"]);
    expect(jev("off")).toEqual([]);
  });

  test("a second run keeps what's there", () => {
    const again = planSteps({
      ...base,
      envExists: true,
      newSecrets: [],
      tailscale: "joined",
      email: "set",
      compose: "docker-compose.yml",
    });
    expect(again).toContain(".env: keep it and add only what's missing");
    expect(again).toContain("Tailscale: already on the tailnet, no key needed");
    expect(again).toContain("email: keep what .env has");
    expect(again).toContain("compose: use docker-compose.yml");
  });

  test("a dry run lists the questions the real run asks", () => {
    const steps = planSteps({ ...base, questions: ["how people reach it", "email"] });
    expect(steps[0]).toBe("asks: how people reach it, email");
  });

  test("Docker is in the plan only when it's not fine: the run says it is, once, above the plan", () => {
    expect(planSteps(base).some((s) => s.includes("Docker"))).toBe(false);
    const missing = "Docker isn't installed. Install Docker: https://docs.docker.com/engine/install/";
    expect(planSteps({ ...base, docker: missing })[0]).toBe(missing);
  });

  test("a public domain waits for the owner before going live", () => {
    const steps = planSteps({ ...base, network: "domain", domain: "chat.example.com" });
    expect(steps).toContain("network: public domain chat.example.com, HTTPS by Caddy on ports 80 and 443");
    expect(steps.some((s) => s.startsWith("owner: wait for the protected first account"))).toBe(true);
    expect(steps).toContain(
      "PUBLIC_URL: https://chat.example.com, COMPOSE_PROFILES=https, then wait for the certificate",
    );
    const live = planSteps({
      ...base,
      network: "domain",
      domain: "chat.example.com",
      publicUrl: { now: "https://chat.example.com", next: null },
    });
    expect(live.slice(-3)).toEqual([
      "start: docker compose up -d, wait for https://chat.example.com",
      expect.stringMatching(/^agents' computer: curl -fsSL http:\/\/127\.0\.0\.1:3000\/api\/machines\/install\.sh /),
      finishLine,
    ]);
  });

  test("your own proxy is kept; a changed PUBLIC_URL and a removed way in are said before they happen", () => {
    const proxy = planSteps({
      ...base,
      envExists: true,
      network: "proxy",
      publicUrl: { now: "https://chat.example.com", next: null },
    });
    expect(proxy).toContain(
      "network: your own proxy or tunnel at https://chat.example.com (PUBLIC_URL and COMPOSE_PROFILES stay)",
    );
    expect(proxy.some((s) => s.startsWith("PUBLIC_URL:"))).toBe(false);
    expect(proxy.at(-1)).toBe(finishLine);
    expect(planSteps({ ...base, network: "proxy", publicUrl: { now: "http://10.0.0.5", next: null } }).at(-1)).toBe(
      "finish: the address and what to do next",
    );
    const local = planSteps({
      ...base,
      network: "local",
      publicUrl: { now: "https://talos.tail1234.ts.net", next: "http://localhost:3000" },
      stop: ["compose", "--profile", "tailscale", "rm", "-sf", "tailscale"],
    });
    expect(local).toContain("PUBLIC_URL: http://localhost:3000, replacing https://talos.tail1234.ts.net");
    expect(local).toContain("stop: docker compose --profile tailscale rm -sf tailscale, the way in it no longer uses");
    // No link and no QR code for localhost: a phone reaches only its own.
    expect(local.at(-1)).toBe("finish: the address and what to do next");
  });

  test("inside the image, and without starting: the commands to run", () => {
    const image = planSteps({ ...base, image: true });
    expect(image[0]).toBe("Docker: not checked here (setup inside the image)");
    expect(image.at(-1)).toBe("start: print the commands to run (docker compose up -d) and how to finish");
    expect(planSteps({ ...base, start: false }).at(-1)).toBe(image.at(-1));
  });
});

describe("the compose file the setup drives", () => {
  const file = readFileSync(join(root, "docker-compose.yml"), "utf8");
  const compose = Bun.YAML.parse(file) as {
    services: Record<string, Record<string, unknown>>;
    configs: Record<string, { content: string }>;
    volumes: Record<string, unknown>;
  };

  test("is the one the setup downloads, looked for in Compose's own order", () => {
    expect(COMPOSE_FILES).toEqual(["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"]);
    // A web page answered at its address (an instance older than the route) is never saved as it.
    expect(isComposeFile(file)).toBe(true);
    expect(isComposeFile('<!doctype html>\n<html lang="en"><div id="root"></div></html>')).toBe(false);
    expect(Object.keys(compose.services)).toEqual(expect.arrayContaining(["talos", "tailscale", "caddy"]));
    expect(compose.services.caddy?.profiles).toEqual(["https"]);
  });

  test("Tailscale: pinned, its own profile, userspace, logged in once, state kept", () => {
    const tailscale = compose.services.tailscale as {
      image: string;
      profiles: string[];
      environment: Record<string, string>;
      configs: { source: string; target: string }[];
      volumes: string[];
      ports?: unknown;
      cap_add?: unknown;
      devices?: unknown;
    };
    expect(tailscale.image).toMatch(/^tailscale\/tailscale:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
    expect(tailscale.profiles).toEqual(["tailscale"]);
    expect(tailscale.environment).toMatchObject({
      TS_USERSPACE: "true",
      TS_AUTH_ONCE: "true",
      TS_STATE_DIR: "/var/lib/tailscale",
      TS_SERVE_CONFIG: "/config/serve.json",
    });
    expect(tailscale.configs).toEqual([
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Compose's interpolation, not a template literal
      { source: "tailscale-serve-${TAILSCALE_FUNNEL:-false}", target: "/config/serve.json" },
    ]);
    expect(tailscale.volumes).toEqual(["tailscale-state:/var/lib/tailscale"]);
    expect("tailscale-state" in compose.volumes).toBe(true);
    expect(tailscale.ports ?? tailscale.cap_add ?? tailscale.devices).toBeUndefined();
  });

  test("Caddy: its own Caddyfile, and while the app is down the page that says so, as a 503", () => {
    const caddy = compose.services.caddy as { command?: unknown; configs?: { source: string; target: string }[] };
    // The image's default command runs /etc/caddy/Caddyfile.
    expect(caddy.command).toBeUndefined();
    expect(caddy.configs).toEqual([
      { source: "caddyfile", target: "/etc/caddy/Caddyfile" },
      { source: "unavailable-page", target: "/etc/caddy/errors/unavailable.html" },
    ]);
    expect(compose.configs.caddyfile?.content).toBe(
      [
        // biome-ignore lint/suspicious/noTemplateCurlyInString: Compose's interpolation, not a template literal
        "${DOMAIN:-localhost} {",
        "  request_body /mcp* {",
        "    max_size 128KiB",
        "  }",
        "  reverse_proxy talos:3000",
        "  handle_errors 502 503 504 {",
        "    root * /etc/caddy/errors",
        "    rewrite * /unavailable.html",
        "    header Cache-Control no-store",
        "    file_server {",
        "      status 503",
        "    }",
        "  }",
        "}\n",
      ].join("\n"),
    );
    // Holding requests through a restart stays agentes.chat Cloud's.
    expect(file).not.toContain("lb_try_duration");
    // The compose file is downloaded alone, so the page travels inside it (`bun run sync:unavailable`).
    expect(compose.configs["unavailable-page"]?.content).toBe(
      readFileSync(join(root, "apps/web/public/unavailable.html"), "utf8"),
    );
  });

  test("the serve config: HTTPS on 443 to the app, Funnel only with TAILSCALE_FUNNEL=true", () => {
    // Compose turns $$ into $; the container then fills in its name.
    const serve = (funnel: string) =>
      JSON.parse(
        (compose.configs[`tailscale-serve-${funnel}`]?.content ?? "").replaceAll(
          "$${TS_CERT_DOMAIN}",
          "talos.tail1234.ts.net",
        ),
      );
    const web = { "talos.tail1234.ts.net:443": { Handlers: { "/": { Proxy: "http://talos:3000" } } } };
    expect(Object.keys(compose.configs).filter((name) => name.startsWith("tailscale-serve"))).toEqual([
      "tailscale-serve-false",
      "tailscale-serve-true",
    ]);
    expect(serve("false")).toEqual({ TCP: { "443": { HTTPS: true } }, Web: web });
    expect(serve("true")).toEqual({
      TCP: { "443": { HTTPS: true } },
      Web: web,
      AllowFunnel: { "talos.tail1234.ts.net:443": true },
    });
  });
});

describe("what the agents need", () => {
  const all: Requirement[] = ["browser", "desktop", "claude", "codex", "box"];
  test("--requirements: all, none, or a list in the order they're installed", () => {
    expect(parseRequirements("all")).toEqual(all);
    expect(parseRequirements("NONE")).toEqual([]);
    expect(parseRequirements("codex, browser")).toEqual(["browser", "codex"]);
    expect(parseRequirements("browser,chrome")).toBeNull();
    expect(parseOptions(["--requirements", "claude"], {})).toMatchObject({ options: { requirements: ["claude"] } });
    expect(parseOptions([], { AGENTES_SETUP_REQUIREMENTS: "none" })).toMatchObject({ options: { requirements: [] } });
    expect(parseOptions(["--requirements", "x"], {})).toEqual({
      error: "--requirements is all, none, or some of browser, desktop, claude, codex, box (comma-separated).",
    });
  });

  test("checked where the runner looks for each; system mode's installer brings the browser and screens itself", () => {
    const has = (paths: string[]) => (p: string) => paths.includes(p);
    const nothing = checkRequirements({ mac: false, simple: true, arch: "arm64", exists: has([]) });
    expect(nothing.map((c) => [c.id, c.present, c.withComputer])).toEqual([
      ["browser", false, false],
      ["desktop", false, false],
      ["claude", false, false],
      ["codex", false, false],
      ["box", false, false],
    ]);
    expect(nothing[0]?.label).toStartWith("Chromium");
    expect(askableRequirements(nothing).map((c) => c.id)).toEqual(all);
    // Ubuntu's snap Chromium on ARM, the screens' packages and Claude Code there already.
    const some = checkRequirements({
      mac: false,
      simple: true,
      arch: "arm64",
      exists: has(["/snap/bin/chromium", "/usr/bin/Xtigervnc", "/usr/bin/xfce4-session", "/usr/local/bin/claude"]),
    });
    expect(askableRequirements(some).map((c) => c.id)).toEqual(["codex", "box"]);
    // The box is its three tools together: bubblewrap and passt without nftables is no box.
    const partial = checkRequirements({
      mac: false,
      simple: true,
      arch: "x64",
      exists: has(["/usr/bin/bwrap", "/usr/bin/pasta"]),
    });
    expect(partial.find((c) => c.id === "box")?.present).toBe(false);
    const whole = checkRequirements({
      mac: false,
      simple: true,
      arch: "x64",
      exists: has(["/usr/bin/bwrap", "/usr/bin/pasta", "/usr/sbin/nft"]),
    });
    expect(whole.find((c) => c.id === "box")?.present).toBe(true);
    // On x86_64 only Google Chrome counts.
    const x64 = checkRequirements({ mac: false, simple: true, arch: "x64", exists: has(["/usr/bin/chromium"]) });
    expect(x64[0]).toMatchObject({ present: false, label: expect.stringMatching(/^Google Chrome/) });
    // System mode: only the coding CLIs are asked about (each agent is a user of its own there: no box).
    const system = checkRequirements({ mac: false, simple: false, arch: "x64", exists: has([]) });
    expect(askableRequirements(system).map((c) => c.id)).toEqual(["claude", "codex"]);
    // A Mac: only the coding CLIs, found in ~/.local/bin (where the installer puts them) or Homebrew's.
    const mac = checkRequirements({
      mac: true,
      simple: false,
      arch: "arm64",
      home: "/Users/ana",
      exists: has(["/opt/homebrew/bin/codex"]),
    });
    expect(mac.map((c) => [c.id, c.present])).toEqual([
      ["claude", false],
      ["codex", true],
    ]);
    expect(askableRequirements(mac).map((c) => c.id)).toEqual(["claude"]);
    const local = checkRequirements({
      mac: true,
      simple: false,
      arch: "arm64",
      home: "/Users/ana",
      exists: has(["/Users/ana/.local/bin/claude"]),
    });
    expect(local[0]?.present).toBe(true);
  });

  test("Ubuntu (no BPF_FRAMEWORK) is offered simple mode, yes by default where there's room and apt", () => {
    const ubuntu: ThisMachine = {
      platform: "linux",
      arch: "arm64",
      memory: 24 * 1024 ** 3,
      root: true,
      systemd: true,
      bpf: false,
      apt: true,
      connected: false,
    };
    expect(computerOffer(ubuntu, null, false, DIR)).toEqual({ mac: false, simple: true, yes: true, why: null });
    const decided = decideComputer({
      offer: computerOffer(ubuntu, null, false, DIR),
      content: null,
      installed: null,
      answers: { on: true },
      server: "http://127.0.0.1:3000",
      tokenFile: "/opt/agentes/host-computer-token",
    });
    expect("plan" in decided && decided.plan).toMatchObject({
      state: "on",
      simple: true,
      commands: true,
      install: { user: SIMPLE_USER, args: expect.not.arrayContaining(["--system"]) },
    });
    // Still root and systemd: simple mode makes its user and runs its service.
    expect(computerOffer({ ...ubuntu, root: false }, null, false, DIR)).toMatchObject({
      problem: { check: "computer" },
    });
  });
});

test("a domain starts privately unless an installer owner link was provided", () => {
  // A plain install: the protected first account through a tunnel, then the domain.
  expect(startsPrivately("HOST_PORT=3000\n", "chat.example.com")).toBe(true);
  expect(startsPrivately(null, "chat.example.com")).toBe(true);
  // An invitation's install (--owner-claim): the owner link is on the domain, so the domain goes live at once.
  expect(startsPrivately(`OWNER_CLAIM_SHA256=${"a".repeat(64)}\n`, "chat.example.com")).toBe(false);
  // Already live: nothing to start privately.
  expect(startsPrivately("PUBLIC_URL=https://chat.example.com\n", "chat.example.com")).toBe(false);
  // Another name than the one live: privately again, unless an owner link guards it.
  expect(startsPrivately("PUBLIC_URL=https://old.example.com\n", "chat.example.com")).toBe(true);
});

describe("signing in to Tailscale with a link", () => {
  const status = (BackendState: string, AuthURL = "") => JSON.stringify({ BackendState, AuthURL });

  test("the link while it waits, and done once the node is in, approval pending or not", () => {
    expect(readTailscaleLogin("")).toEqual({ kind: "starting" });
    expect(readTailscaleLogin(status("NoState"))).toEqual({ kind: "starting" });
    expect(readTailscaleLogin(status("NeedsLogin"))).toEqual({ kind: "login", url: null });
    const url = "https://login.tailscale.com/a/abc123";
    expect(readTailscaleLogin(status("NeedsLogin", url))).toEqual({ kind: "login", url });
    expect(readTailscaleLogin(status("NeedsMachineAuth"))).toEqual({ kind: "in" });
    expect(readTailscaleLogin(status("Running"))).toEqual({ kind: "in" });
  });

  test("tailscale up as the entrypoint runs it, and a key (with its tag) left behind", () => {
    expect(tailscaleUpArgs("talos", "--login-server=http://x:8080 ")).toEqual([
      "up",
      "--hostname=talos",
      "--accept-dns=false",
      "--login-server=http://x:8080",
    ]);
    expect(linkEntries("TS_AUTHKEY=tskey-client-x\n", "--advertise-tags=tag:talos --ssh")).toEqual({
      TS_AUTHKEY: "",
      TS_EXTRA_ARGS: "--ssh",
    });
    expect(linkEntries("", null)).toEqual({});
  });

  test("the end offers the Android APK unless the server turned it off", () => {
    expect(androidApkOf(null)).toEndWith("doug-android.apk");
    expect(androidApkOf("ANDROID_APK_URL=off\n")).toBeNull();
  });
});

describe("disk space before the download", () => {
  const images = [
    "ghcr.io/talosapp/talos:latest",
    "pgvector/pgvector:0.8.7-pg18@sha256:2358",
    "docker:29.9.2-cli@sha256:5e6b",
  ];

  test("what's missing is what's asked for, and nothing once the images are here", () => {
    expect(diskNeededMb([])).toBe(0);
    expect(diskNeededMb(images)).toBe(5200 + 650 + 250 + DISK_SPARE_MB);
    expect(diskNeededMb([images[1] as string])).toBe(650 + DISK_SPARE_MB);
  });

  test("df's answer, and a machine's way to get room: a Mac's Docker has a disk of its own", () => {
    const df = "Filesystem 1024-blocks Used Available Capacity Mounted on\noverlay 7000000 3000000 4096000 43% /\n";
    expect(dfAvailableMb(df)).toBe(4000);
    expect(dfAvailableMb("df: not found")).toBeNull();
    expect(diskProblem(4000, 7100, "linux")).toMatchObject({ check: "disk" });
    expect(diskProblem(4000, 7100, "linux").error).toContain("3.9 GB free");
    expect(diskProblem(4000, 7100, "darwin").fix).toContain("Virtual disk limit");
    expect(diskProblem(4000, 7100, "darwin").fix).toContain("colima start --disk");
  });

  test("a full disk is named from the logs, not left at 'unhealthy'", () => {
    const logs = 'initdb: error: could not create directory "/var/lib/postgresql/18": No space left on device';
    expect(outOfSpace(logs)).toBe(true);
    expect(diagnoseAppLogs(logs)).toMatchObject({ check: "disk" });
  });
});

describe("a database that refuses .env's password", () => {
  test("said at once, the earlier .env first and never erasing", () => {
    const problem = diagnoseAppLogs('PostgresError: password authentication failed for user "agentes"\n code: "28P01"');
    expect(problem).toMatchObject({ check: "database.password" });
    expect(problem?.fix).toContain("put the earlier install's .env back");
    expect(problem?.fix).toContain("psql -U agentes -d postgres -c '\\password agentes'");
    expect(problem?.fix).not.toMatch(/down -v|volume rm|delete|erase/i);
  });
});

describe("taking this server's computer away", () => {
  const command = "/home/talos/.talos-runner/bin/talos-runner";

  test("simple mode: the shared user's own unit, without --host (which means the root unit)", () => {
    const line = removeComputerCommand({ mac: false, simple: true, root: true, command });
    expect(line).toStartWith("runuser -u ");
    expect(line).toContain("XDG_RUNTIME_DIR=/run/user/$(id -u ");
    expect(line).toEndWith(`${command} service uninstall`);
    expect(removeComputerCommand({ mac: false, simple: true, root: false, command })).toStartWith("sudo runuser ");
  });

  test("system mode and a Mac keep --host", () => {
    const system = "/usr/local/bin/agentes-runner";
    expect(removeComputerCommand({ mac: false, simple: false, root: false, command: system })).toBe(
      `sudo ${system} service uninstall --host`,
    );
    expect(removeComputerCommand({ mac: true, simple: false, root: false, command: system })).toBe(
      `${system} service uninstall --host`,
    );
  });
});

describe("what the agents got installed", () => {
  test("only what's there after installing is announced, the rest named", () => {
    const after = checkRequirements({
      mac: false,
      simple: true,
      arch: "x64",
      exists: (path) => path === "/usr/local/bin/claude" || path === "/usr/local/bin/codex",
    });
    const outcome = requirementsOutcome(["browser", "desktop", "claude", "codex", "box"], after);
    expect(outcome.installed).toEqual(["claude", "codex"]);
    const text = requirementsMissingText(outcome.missing, false);
    expect(text).toContain("Google Chrome, A screen for each agent, A box");
    expect(text).toContain("apt");
  });
});

test("a certificate's failure is read from Caddy's log: its last answer, and a rate limit over the rest", () => {
  const log = (type: string) => `{"error":"HTTP 400 urn:ietf:params:acme:error:${type} - x"}`;
  expect(certificateOutcome(log("dns"), "a.com")).toBe("dns");
  expect(certificateOutcome(`${log("dns")}\n${log("connection")}`, "a.com")).toBe("ports");
  expect(certificateOutcome(log("unauthorized"), "a.com")).toBe("elsewhere");
  expect(certificateOutcome(log("rejectedIdentifier"), "a.test")).toBe("refused");
  expect(certificateOutcome(log("caa"), "a.com")).toBe("caa");
  expect(certificateOutcome(`${log("rateLimited")}\n${log("connection")}`, "a.com")).toBe("ratelimit");
  expect(certificateOutcome('{"msg":"certificate obtained successfully","identifier":"a.com"}', "a.com")).toBe(
    "obtained",
  );
  expect(certificateOutcome("nothing to read", "a.com")).toBe("unknown");
});

test("this server's public address as the machine shows it: the SSH session's, else a public interface's, IPv4 first", () => {
  const nic = (address: string, family = "IPv4", internal = false) => ({ address, family, internal });
  expect(isPublicAddress("203.0.113.9")).toBe(true);
  expect(isPublicAddress("2001:db8::9")).toBe(true);
  for (const inside of [
    "10.0.0.4",
    "172.20.0.1",
    "192.168.1.9",
    "100.100.1.2",
    "127.0.0.1",
    "169.254.1.1",
    "::1",
    "fe80::1",
    "fd7a::2",
    "fec0::5054:ff:fe12:3456",
    "no",
  ]) {
    expect(isPublicAddress(inside)).toBe(false);
  }
  expect(localPublicAddress({ SSH_CONNECTION: "198.51.100.7 5000 203.0.113.9 22" }, {})).toBe("203.0.113.9");
  const nics = { lo: [nic("127.0.0.1", "IPv4", true)], eth0: [nic("2001:db8::9", "IPv6"), nic("203.0.113.9")] };
  expect(localPublicAddress({}, nics)).toBe("203.0.113.9");
  expect(localPublicAddress({}, { eth0: [nic("10.0.2.15")] })).toBeNull();
});

test("an IP address instead of a domain is refused with what to do: a domain, Tailscale, or this machine and a tunnel", () => {
  for (const typed of [
    "203.0.113.9",
    "http://203.0.113.9:3000/",
    "[2001:db8::9]",
    "[2001:db8::9]:443",
    "2001:db8::9",
  ]) {
    const problem = domainProblem(normalizeDomain(typed));
    expect(problem).toContain("an IP address can't get an HTTPS certificate");
    expect(problem).toContain("Tailscale");
    expect(problem).toContain('"This machine only (http://localhost)"');
    expect(problem).toContain("SSH tunnel");
  }
  expect(domainProblem("chat.example.com")).toBeNull();
});
