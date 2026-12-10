/**
 * The image's entrypoint. `main.ts migrate` (`docker compose run --rm agentes migrate`)
 * only prepares the database the way boot does, then exits: an upgrade can
 * migrate while the previous version still serves. `main.ts setup` is the
 * self-host setup (`npx @agenteschat/setup`) for servers without Node, run in
 * the directory mounted as the working directory. `main.ts telemetry`
 * (`docker compose run --rm agentes telemetry`) prints the next usage report
 * and sends nothing.
 */
import { loadConfig } from "@dougbot/config";
import { createDatabase, eq, or, schema } from "@dougbot/db";
import { adminMachineKey } from "@dougbot/engine/admin-commands";
import { bugInviteUrl, bugReportDesk, createBugInvites, revokeBugInvites } from "@dougbot/engine/bug-reports";
import { passwordLinkByEmail, passwordLinkNobody, passwordLinkNote } from "@dougbot/engine/password-link";
import { reattachWalletRelay } from "@dougbot/engine/wallet/relay";
import { walletRelayCredentials } from "@dougbot/engine/wallet/relay-credentials";
import { createLogger } from "./logger";
import { installationKeyWrappers, prepareDatabase, startServer } from "./start";
import { printTelemetry } from "./telemetry";

if (process.argv[2] === "setup") {
  const { main } = await import("@dougbot/setup/src/cli");
  const code = await main(process.argv.slice(3), { image: true });
  // Once stdout has drained: a piped `--json` result arrives whole.
  await new Promise((resolve) => process.stdout.write("", resolve));
  process.exit(code);
}

if (process.argv[2] === "migrate") {
  const config = loadConfig();
  const database = createDatabase({ url: config.DATABASE_URL, poolMax: config.DATABASE_POOL_MAX });
  await prepareDatabase(database, createLogger(config.LOG_LEVEL, undefined, config.LOG_FORMAT));
  await database.close();
  process.exit(0);
}

// `main.ts password-link <email>` (`docker compose run --rm dougbot password-link ana@example.com`, ADR 0158): a
// new-password link for that account, for a server that sends no email. The sign-in screen shows this command to
// its owner, who has nobody to ask.
if (process.argv[2] === "password-link") {
  const email = process.argv[3] ?? "";
  if (!email.includes("@")) {
    process.stderr.write("Diga de quem / Say whose: password-link <email>\n");
    process.exit(1);
  }
  const config = loadConfig();
  const database = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });
  const link = await passwordLinkByEmail(database.db, config.PUBLIC_URL, email);
  await database.close();
  if (!link) {
    process.stderr.write(`${passwordLinkNobody(email)}\n`);
    process.exit(1);
  }
  process.stdout.write(`${link.url}\n`);
  process.stderr.write(`${passwordLinkNote(link, link.locale)}\n`);
  await new Promise((resolve) => process.stdout.write("", resolve));
  process.exit(0);
}

// `main.ts bug-invites <n> [--revoke] [label…]` (`docker compose exec agentes bun src/main.ts bug-invites 5 --revoke`,
// docs/adr/doug-0064-report-a-bug.md, addendum "by invitation"): n links to `/reportabug`, one person each, printed
// once (only their hashes are kept); `--revoke` first ends every link not used yet.
if (process.argv[2] === "bug-invites") {
  const args = process.argv.slice(3);
  const count = Math.min(50, Math.max(0, Number(args.find((a) => /^\d+$/.test(a)) ?? "0")));
  const labels = args.filter((a) => !/^\d+$/.test(a) && a !== "--revoke");
  const config = loadConfig();
  const desk = bugReportDesk(config);
  if (!desk) {
    process.stderr.write("This server takes no bug reports (BUG_REPORTS_ORG_ID, BUG_REPORTS_AGENT_ID).\n");
    process.exit(1);
  }
  const database = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });
  await prepareDatabase(database, createLogger(config.LOG_LEVEL, undefined, config.LOG_FORMAT));
  if (args.includes("--revoke")) {
    process.stderr.write(`Revoked ${await revokeBugInvites(database.db, desk)} unused invitations.\n`);
  }
  const made = await createBugInvites(
    database.db,
    desk,
    Array.from({ length: count }, (_, i) => labels[i] ?? null),
  );
  await database.close();
  for (const m of made)
    process.stdout.write(`${bugInviteUrl(config.PUBLIC_URL, m.token)}${m.label ? `  ${m.label}` : ""}\n`);
  if (made.length > 0) process.stderr.write("Each works once, for one person, until revoked.\n");
  await new Promise((resolve) => process.stdout.write("", resolve));
  process.exit(0);
}

// `main.ts admin-key <workspace or computer id>` (docs/adr/doug-0064-admin-commands.md): the lines of
// /etc/dougbot/admin.key for those computers, derived from `ADMIN_COMMAND_KEY`; each line opts one computer in.
if (process.argv[2] === "admin-key") {
  const id = process.argv[3] ?? "";
  const config = loadConfig();
  if (!config.ADMIN_COMMAND_KEY) {
    process.stderr.write("Set ADMIN_COMMAND_KEY first.\n");
    process.exit(1);
  }
  const database = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });
  const rows = /^[0-9a-f-]{36}$/i.test(id)
    ? await database.db
        .select({ id: schema.machines.id, name: schema.machines.name })
        .from(schema.machines)
        .where(or(eq(schema.machines.id, id), eq(schema.machines.orgId, id)))
    : [];
  await database.close();
  if (rows.length === 0) {
    process.stderr.write(`No computer here is ${id} or belongs to that workspace.\n`);
    process.exit(1);
  }
  for (const row of rows) {
    process.stderr.write(`${row.name}\n`);
    process.stdout.write(`${row.id} ${adminMachineKey(config.ADMIN_COMMAND_KEY, row.id)}\n`);
  }
  await new Promise((resolve) => process.stdout.write("", resolve));
  process.exit(0);
}

// Doug Wallet's identity at DougBot's wallet relay (docs/adr/doug-0135-doug-wallet.md §5, "Identity"). On DougBot's
// site, `main.ts wallet-relay-reattach <installation id> <its registered address>` gives that installation a new secret
// and prints `<id>.<secret>` once, after what the operator must have checked; on the installation,
// `main.ts wallet-relay-attach <id>.<secret>` stores it sealed in place of whatever was stored, with the key wrappers
// the server itself builds, so its workspaces reach the wallets they paid for again.
if (process.argv[2] === "wallet-relay-reattach") {
  const [id = "", address = ""] = process.argv.slice(3);
  if (!id || !address) {
    process.stderr.write(
      "Give the installation's id and its registered address: wallet-relay-reattach <id> <address>\n",
    );
    process.exit(1);
  }
  const config = loadConfig();
  const database = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });
  const made = await reattachWalletRelay(database.db, id, address);
  await database.close();
  if (!made.ok && made.why === "unknown") {
    process.stderr.write("No installation of this relay has that id.\n");
    process.exit(1);
  }
  const facts = made.facts;
  const when = (d: Date | null) => (d ? d.toISOString() : "never");
  process.stderr.write(
    [
      `Installation ${facts.id}`,
      `  registered address: ${facts.publicUrl ?? "none"}`,
      `  registered: ${when(facts.createdAt)}, first used: ${when(facts.usedAt)}, last seen: ${when(facts.lastSeenAt)}`,
      `  wallets charged here: ${facts.walletsCharged}${facts.blockedAt ? `, blocked since ${when(facts.blockedAt)}` : ""}`,
      "",
    ].join("\n"),
  );
  if (!made.ok) {
    process.stderr.write(`Refused: ${address} isn't this installation's registered address. Nothing changed.\n`);
    process.exit(1);
  }
  process.stderr.write(
    [
      "Before handing this over you must have checked that the asker owns this installation:",
      "  - the Mercado Pago payment id of a top-up of one of its workspaces' wallets, confirmed at the wallet service",
      "    for one of this installation's wallets (only the payer has it; with no top-up there are no paid credits to",
      "    get back, and the installation registers anew instead);",
      "  - the facts above match what the asker says (address, when it started, that it lost its database).",
      "Give the line below to that person only. Its old secret no longer works.",
      "",
    ].join("\n"),
  );
  process.stdout.write(`${made.id}.${made.secret}\n`);
  await new Promise((resolve) => process.stdout.write("", resolve));
  process.exit(0);
}

if (process.argv[2] === "wallet-relay-attach") {
  const given = process.argv[3] ?? "";
  const dot = given.indexOf(".");
  const config = loadConfig();
  if (dot <= 0 || config.WALLET_RELAY_URL === "off") {
    process.stderr.write(
      "Give <id>.<secret> as DougBot's operator printed it, on a server with the wallet relay on.\n",
    );
    process.exit(1);
  }
  const log = createLogger(config.LOG_LEVEL, undefined, config.LOG_FORMAT);
  const database = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });
  await prepareDatabase(database, log);
  // This entry's server starts with no module of its own (`startServer({ edition: "selfhost" })` below): the client's
  // is added as the boot adds it.
  const wrappers = await installationKeyWrappers({ config, db: database.db, edition: "selfhost", log });
  await walletRelayCredentials(database.db, () => wrappers, config.WALLET_RELAY_URL).attach({
    instanceId: given.slice(0, dot),
    secret: given.slice(dot + 1),
  });
  await database.close();
  process.stderr.write("Stored. The wallet reaches the relay again within a minute.\n");
  process.exit(0);
}

if (process.argv[2] === "telemetry") {
  const config = loadConfig();
  const database = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });
  await printTelemetry(database.db, config);
  await database.close();
  await new Promise((resolve) => process.stdout.write("", resolve));
  process.exit(0);
}

await startServer({ edition: "selfhost" });
