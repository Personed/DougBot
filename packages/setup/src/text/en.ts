/**
 * Everything the setup says, in English. `pt.ts` says the same in Brazilian Portuguese, key for key (`Text` is this
 * object's type, and a test holds the two together). A text with a value in it is a function that takes it already
 * formatted. No imports of the setup's own code: addresses and names come in as arguments.
 */
import type { TermWords } from "../term";

/** What a reason the box is off can be said with. */
export interface BoxWhy {
  names: string;
  said: string;
  until: string;
}

export const en = {
  /** The marks' own words, for `createTerm`. */
  term: {
    yes: "Yes",
    no: "No",
    yesKey: "y",
    canceled: "Canceled",
    stopped: "Stopped",
    answerNeeded: "An answer is needed.",
  } satisfies TermWords as TermWords,

  /** A decimal number, as `toFixed` writes it, in this language's way. */
  number: (value: string) => value,

  options: {
    unreadable: (message: string) => `${message}. Run with --help for the options.`,
    unknown: (option: string) => `Unknown option '${option}'. Run with --help for the options.`,
    value: (message: string) => `${message}. Run with --help for the options.`,
    unexpected: (message: string) => `${message}. Run with --help for the options.`,
    lang: "--lang is pt or en.",
    langEnv: "TALOS_LANG is pt or en.",
    network: "--network is tailscale, domain or local.",
    email: "--email is skip, smtp or api.",
    computer: "--computer is yes or no.",
    computerCommands: "--computer-commands is yes or no.",
    requirements: (list: string) => `--requirements is all, none, or some of ${list} (comma-separated).`,
    telemetry: "--telemetry is on or off.",
    timeout: "--timeout is a number of seconds.",
    seeHelp: "Run with --help for the options.",
  },

  help: (
    guide: string,
    tag: string,
    hostname: string,
    apiUrl: string,
    sender: string,
    keys: string,
    simpleUser: string,
    requirements: string,
  ) => `TALOS setup: a self-hosted TALOS with Docker, in the current directory.

Usage: curl -fsSL https://talos.app/install | sh -s -- [options]

It asks only for what it needs and fills in only what's missing, so running it again is safe.

  --lang <pt|en>                      The language it speaks. Without it: TALOS_LANG, else this
                                      computer's locale, Portuguese when the locale names none.
  --network <tailscale|domain|local>  How people reach it. local (the default): http://localhost, on
                                      this machine only (on a server, through an SSH tunnel). tailscale:
                                      private HTTPS on your tailnet, no domain or open port. domain: a
                                      public domain with Caddy on ports 80 and 443. Without it, what .env
                                      already says stays (a PUBLIC_URL of your own, nginx or a tunnel,
                                      too); with only --tailscale-key, tailscale.
  --tailscale-key <key>               Auth key (tskey-auth-…) or OAuth client secret (tskey-client-…)
  --tailscale-tag <tag:name>          The tag for an OAuth client secret (default ${tag})
  --hostname <name>                   The server's name on the tailnet (default ${hostname})
  --domain <host>                     The public domain, with --network domain
  --email <skip|smtp|api>             Email for invitations and password resets (default skip)
  --smtp-url <url>                    smtps://user:password@smtp.example.com:465
  --email-api-key <key>               Key of a Resend-compatible API (MillionSend, Resend)
  --email-api-url <url>               That API's address (default ${apiUrl})
  --email-from <sender>               "${sender}"
  --computer <yes|no>                 This machine as your agents' computer. Default yes on a Mac, and
                                      on Linux as root with systemd (built with BPF_FRAMEWORK), apt-get
                                      and 4 GB of memory or more.
  --computer-commands <yes|no>        Whether agents may run commands there (default yes. On a Mac
                                      they work as you, on Linux each agent is its own user).
                                      Linux without BPF_FRAMEWORK (Ubuntu) offers simple mode instead:
                                      every agent as the user ${simpleUser}, without sudo
  --requirements <all|none|list>      What to install there for the agents when missing, without
                                      asking: ${requirements} (default: asked once, yes)
  --telemetry <on|off>                Send anonymous usage statistics to TALOS (default on)
  --typesafe-key <key>                TypeSafe key for Jev, or an OpenRouter key (sk-or-…), optional (${keys})
  --owner-claim <sha256>              For a server you set up for someone else: the SHA-256 (64 hex) of
                                      the owner link's token, as OWNER_CLAIM_SHA256. Only
                                      <address>/owner#claim=<token> creates the first account.
  --invite <code>                     The code of the TALOS invitation this install came from, as
                                      TELEMETRY_INVITE: the daily usage report carries it, so who
                                      invited you sees this server's counts. Never names or content.
  --operator-port <port>              Turns on the operator API for your own automation: an
                                      OPERATOR_API_TOKEN in .env (made once, never printed) and
                                      docker-compose.override.yml publishing it on 127.0.0.1:<port>.
  --no-start                          Write .env and docker-compose.yml, start nothing
  --timeout <seconds>                 How long each wait may take (default 300)
  --tailscale-status <file|->         Finish from \`tailscale status --json\` (setup inside the image)
  --dry-run                           Print the plan and change nothing
  --json                              No questions. The result as JSON on stdout, progress on stderr
  -h, --help

Every option can come from the environment too: TALOS_SETUP_<OPTION>, like
TALOS_SETUP_TAILSCALE_KEY=tskey-auth-… Without a terminal, answers are read one per line from
stdin, and an empty line or the end of the input takes the default.

Guide: ${guide}`,

  /** What's wrong with a typed or given value; starts lowercase, after `--flag: ` (`sentence` starts it). */
  answers: {
    tailscaleApiToken:
      "that's an API access token. Paste an auth key (tskey-auth-…) or an OAuth client secret (tskey-client-…).",
    tailscaleKey:
      "that isn't a Tailscale auth key: one starts with tskey-auth- (or tskey-client- for an OAuth client secret) and has no spaces.",
    tag: "a tag looks like tag:talos.",
    hostname: "a device name has lowercase letters, digits and dashes, like talos.",
    domainTailnet: "a ts.net name comes from Tailscale: choose Tailscale instead.",
    domainAddress: (localChoice: string) =>
      `an IP address can't get an HTTPS certificate, and TALOS isn't opened without one. Use a domain (a subdomain of one you have works), or stop here (Ctrl-C), run the setup again and choose Tailscale (private HTTPS, no domain needed) or "${localChoice}", which you reach from your computer through an SSH tunnel.`,
    domain: "that isn't a domain name like chat.example.com.",
    smtpUrl:
      "that isn't an SMTP URL like smtps://user:password@smtp.example.com:465 (percent-encode special characters in the user and password).",
    httpUrl: "that isn't an address like https://api.resend.com.",
    emailFrom: (example: string) => `that isn't a sender like "${example}".`,
    ownerClaim: "the SHA-256 of the owner link's token, 64 hex characters.",
    invite: "the invitation's code, 8 to 64 letters, digits, - or _.",
    port: "a port, from 1 to 65535.",
    jevKey: (keys: string, openRouterKeys: string) =>
      `that isn't a whole key. Copy it again from ${keys}, or ${openRouterKeys} for an OpenRouter key.`,
  },

  /** The top of a .env the setup creates. */
  envHeader: (guide: string) => `# TALOS settings, written by its installer (running it again is safe). The guide:
# ${guide}. TALOS_SECRET encrypts the keys stored in the
# database: back it up apart from the database, and never change it.
`,

  tailscale: {
    magicDnsError: "MagicDNS is off in your tailnet, so devices can't find this server by name.",
    magicDnsFix: (dns: string) => `Open ${dns} and click "Enable MagicDNS".`,
    httpsError: "HTTPS certificates are off in your tailnet.",
    httpsFix: (dns: string) => `Open ${dns}, under "HTTPS Certificates" click "Enable HTTPS" and confirm.`,
    keyError: "Tailscale refused the auth key: it expired, was revoked, or was a one-off key that's already used.",
    keyFix: (keys: string) =>
      `Generate a new one at ${keys} ("Generate auth key"), then run the setup again with it: --network tailscale --tailscale-key tskey-auth-….`,
    keyMissingError: "Tailscale needs an auth key to add this server to your tailnet.",
    keyMissingFix: (keys: string) =>
      `Generate one at ${keys} ("Generate auth key") and pass it: --tailscale-key tskey-auth-… (or TALOS_SETUP_TAILSCALE_KEY). In a terminal, the setup also signs in with a link.`,
    approvalError: "This server is waiting for approval in your tailnet.",
    approvalFix: (machines: string) =>
      `Open ${machines}, find the server marked "Needs approval", and choose Approve in its … menu. A pre-approved auth key skips this.`,
    tagError: (tag: string) => `Tailscale refused the tag ${tag} for this key.`,
    tagFix: (policy: string) =>
      `Pass the tag the OAuth client was created with (--tailscale-tag), and list it under "tagOwners" in ${policy}.`,

    introTitle: "Tailscale (free)",
    intro: (hostname: string) =>
      `Your server gets a private address, https://${hostname}.<your tailnet>.ts.net, with a real certificate. Only your own devices (your "tailnet") reach it: no domain, no open port.`,
    twoWays: "Two ways to connect this server",
    byLink:
      "Easiest: press Enter. A link and a QR code come next: open it, sign in (or sign up) and approve this server.",
    byKey: (keys: string) => `With a key: make one at ${keys} ("Generate auth key") and paste it.`,
    console: "In the Tailscale admin console",
    consoleDns: (dns: string) =>
      `DNS page, ${dns}: if you see "Enable MagicDNS", click it. Under "HTTPS Certificates", click "Enable HTTPS" and confirm.`,
    consoleKeys: (keys: string) =>
      `Keys page, ${keys}: click "Generate auth key", copy the key (tskey-auth-…) and paste it below.`,
    consoleKeysFlag: (keys: string) =>
      `Keys page, ${keys}: click "Generate auth key", copy the key (tskey-auth-…) and pass it to the setup with --tailscale-key.`,
    orLocal: (command: string) =>
      `Or install without Tailscale, as "This machine only" (--network local):\n$ ${command}`,
    askKeyOrLink: "Paste an auth key, or press Enter to sign in with a link",
    askNewKeyOrLink: "Paste a new auth key, or press Enter to sign in with a link",
    askKey: "Paste the auth key",
    enterIsLink: "Enter = sign in with a link",
    withLink: "Sign in with a link",
    starting: "Starting Tailscale (docker compose up -d tailscale)",
    joined: (host: string) => `On your tailnet as ${host}`,
    renamed: (host: string) => `Renamed on your tailnet: ${host}`,
    certificateReady: "HTTPS certificate ready",
    linkError: (why: string) => `Tailscale didn't give a sign-in link: ${why}`,
    linkFix: (keys: string) =>
      `Run the setup again and choose Tailscale, or make an auth key at ${keys} and pass it: --network tailscale --tailscale-key tskey-auth-….`,
    gettingLink: "Getting your Tailscale sign-in link",
    linkReady: "Sign-in link ready",
    linkHeading: "Sign in to Tailscale (free) to connect this server: open this link, or scan the code",
    linkNote: "Sign up or sign in there, then press Connect. This goes on by itself.",
    waitingSignIn: (minutes: string) => `Waiting for you to sign in (up to ${minutes} minutes)`,
    nobodySignedIn: (minutes: string) => `Nobody signed in to Tailscale within ${minutes} minutes.`,
    newLinkFix: "Run the setup again and choose Tailscale: it shows a new link.",
    signedIn: "Signed in to Tailscale",
    goingOn: (why: string) => `${why} TALOS will start without Tailscale.`,
    laterTitle: "Tailscale is left for later",
    upHere: (url: string, tunnel: string) =>
      `TALOS is up on this machine only, at ${url}. On a server, open it from your computer through an SSH tunnel:\n$ ${tunnel}`,
    upBefore: (url: string) => `TALOS is up the way in from before, at ${url}.`,
    again: (command: string) => `To try Tailscale again, run the setup and choose Tailscale:\n$ ${command}`,
    endsWithout: "TALOS is up, without Tailscale",
    canceledWithout: (command: string) =>
      `To install without Tailscale, run the setup again and choose "This machine only" (--network local):\n$ ${command}`,
    canceledBefore: (command: string) =>
      `The way in from before is still in .env. To go back to it, run the setup again:\n$ ${command}`,
    settingGoesOn: "The setup goes on once it's on.",
    waitingSetting: "Waiting for that setting",
    waitingApproval: "Waiting for approval",
    approvalStep: (machines: string) =>
      `Open ${machines}, find the server marked "Needs approval", and choose Approve in its … menu.`,
    waitingJoin: "Waiting for Tailscale to join your tailnet",
    joinTimeout: "Tailscale didn't join your tailnet in time.",
    joinTimeoutFix:
      "docker compose logs tailscale shows why. Run the setup again once it's fixed (--timeout waits longer).",
    applyingProxy: "Applying the HTTPS proxy (docker compose restart tailscale)",
    serveError: "Tailscale didn't turn on the HTTPS proxy for this server.",
    serveFix:
      'docker compose logs tailscale shows why (the lines with "serve proxy"). Run the setup again once it\'s fixed.',
    gettingCertificate: (host: string) => `Getting the HTTPS certificate for ${host}`,
    certificateError: (host: string, why: string) => `Tailscale couldn't get an HTTPS certificate for ${host}: ${why}`,
    certificateFix: (dns: string) =>
      `Check that HTTPS is on (${dns}, "HTTPS Certificates"), then run the setup again. Let's Encrypt limits how often one name gets a certificate, so after many tries wait a few hours.`,
    notYet: "Tailscale isn't on your tailnet yet.",
    notYetFix:
      "Wait a minute and run the same command again. To see what it's doing, run docker compose logs tailscale.",
    noEnvError: "There's no .env here.",
    noEnvFix: 'Run it in the directory with your .env and docker-compose.yml (that\'s what -v "$PWD":/work does).',
    statusPlan: (url: string) => `.env: PUBLIC_URL=${url}`,
    statusPlanKey: (url: string) => `.env: PUBLIC_URL=${url}, TS_AUTHKEY emptied`,
    statusStart: "Run docker compose up -d: it starts the app with this address.",
  },

  docker: {
    missingError: "Docker isn't installed.",
    missingFixLinux:
      "Install it with Docker's script, curl -fsSL https://get.docker.com | sudo sh, then run the setup again.",
    missingFixDesktop: (url: string) => `Install Docker Desktop (${url}), open it, then run the setup again.`,
    composeError: "Docker Compose v2 (docker compose) isn't installed.",
    composeFixLinux:
      "Install it with Docker's script, curl -fsSL https://get.docker.com | sudo sh (it includes Compose), or see https://docs.docker.com/compose/install/linux/. Then run the setup again.",
    composeFixMac:
      "Docker Desktop and OrbStack include it: update the one you use. With Colima: brew install docker-compose, then mkdir -p ~/.docker/cli-plugins and ln -sfn $(brew --prefix)/opt/docker-compose/bin/docker-compose ~/.docker/cli-plugins/docker-compose. Then run the setup again.",
    composeFixWindows: "Update Docker Desktop, which includes Compose, then run the setup again.",
    oldError: (version: string, min: string) =>
      `Docker Compose ${version} is too old: this compose file needs ${min} or newer.`,
    oldFixLinux:
      "Update Docker (on Debian or Ubuntu with Docker's repository: sudo apt-get update && sudo apt-get install docker-compose-plugin), then run the setup again.",
    oldFixWindows: "Update Docker Desktop, then run the setup again.",
    downError: "Docker is installed but not running.",
    downFixLinux: "Start it with sudo systemctl start docker, then run the setup again.",
    downFixMac:
      "Open Docker Desktop or OrbStack, or run colima start, wait until it's running, then run the setup again.",
    downFixWindows: "Open Docker Desktop and wait until it says it's running, then run the setup again.",
    permissionError: "Your user can't use Docker (permission denied on /var/run/docker.sock).",
    permissionFix:
      "Add yourself to the docker group, sudo usermod -aG docker $USER, log out and back in, then run the setup again.",
    portWebError: (port: string) =>
      `Port ${port} on this machine is in use by another program, and a public domain needs ports 80 and 443.`,
    portWebFix: (who: string) => `Stop that program (${who} shows which), then run the setup again.`,
    portError: (port: string) => `Port ${port} on this machine is in use by another program.`,
    portFix: (who: string) =>
      `Set HOST_PORT to a free port in .env (HOST_PORT=3001), or stop that program (${who} shows which), then run the setup again.`,
    anImage: "an image",
    refusedError: (image: string) => `Docker couldn't download ${image}: the registry refused it.`,
    refusedFix: (registry: string) =>
      `It may be private: sign in with docker login ${registry} (with a token that can read packages), or set TALOS_IMAGE in .env to an image this computer can download. Then run the setup again.`,
    found: (engine: string, compose: string) => `Docker ${engine} with Compose ${compose}`,
    runAgain: "Run the setup again.",
    upFailed: (why: string) => `docker compose up failed: ${why}`,
    upFix: "Fix what the output above says, then run the setup again.",
  },

  disk: {
    roomLinux:
      "Free some space (docker system prune removes unused images) or make this machine's disk bigger (20 GB or more is comfortable)",
    roomDesktop:
      "Docker keeps a disk of its own here. Docker Desktop: raise Settings › Resources › Virtual disk limit. Colima: colima stop, then colima start --disk 40. OrbStack: free space on this computer. docker system prune removes unused images",
    lowError: (free: string, need: string) =>
      `Not enough disk space: Docker has ${free} GB free, and downloading TALOS needs about ${need} GB.`,
    lowFix: (room: string) => `${room}. Then run the setup again: your answers are kept in .env.`,
    fullError: "This machine is out of disk space (No space left on device).",
    fullFix: (room: string) => `${room}. Then run the setup again.`,
    checking: "Checking the disk space Docker has",
    free: (free: string) => `Disk space: ${free} GB free for Docker`,
  },

  app: {
    configError: "The app refused its configuration.",
    configErrorWith: (issues: string) => `The app refused its configuration: ${issues}.`,
    configFix: (service: string) =>
      `Fix those values in .env, then run the setup again. docker compose logs ${service} shows the whole message.`,
    passwordError: "The database here is from an earlier install, and it refuses the POSTGRES_PASSWORD in .env.",
    passwordFix: (user: string, service: string) =>
      `Your data is still there. Best: put the earlier install's .env back in this folder (it also holds the TALOS_SECRET that reads your saved keys), then run the setup again. If that file is lost, give the database the new password instead: docker compose exec postgres psql -U ${user} -d postgres -c '\\password ${user}' (type the POSTGRES_PASSWORD from .env), then docker compose up -d --force-recreate ${service}. AI keys saved before then have to be entered again.`,
    upstreamFolderError: (dir: string) =>
      `${dir} is an install of the original project (github.com/agentes-chat/agentes-chat), and TALOS can't open its database: the two projects' databases split in November 2026.`,
    upstreamFolderFix:
      "Nothing here was changed, and that install keeps running as it is. Install TALOS in a folder of its own: run the installer again without --dir (it installs in ~/talos, or /opt/talos as root), or with --dir and an empty folder.",
    otherBuildError:
      "The database in this folder was made by another build (the original project, github.com/agentes-chat/agentes-chat, or a fork of it), and TALOS can't open it: their databases split.",
    otherBuildFix: (service: string) =>
      `Your data there is untouched. Free its ports with docker compose stop ${service} in this folder, then install TALOS in a folder of its own: run the installer again with --dir ~/talos (or another empty folder). To run the original project here again, put its compose file back: curl -fsSLO https://agentes.chat/install/docker-compose.yml, then docker compose up -d.`,
    healthError: (seconds: string) => `The app didn't answer /api/health within ${seconds} seconds.`,
    healthFix: (service: string) =>
      `docker compose logs ${service} shows why. Run the setup again once it's fixed (--timeout waits longer).`,
    starting: "Starting TALOS (docker compose up -d)",
    startingDetail: "The first time downloads about 1.5 GB, which takes about 6 GB of disk.",
    startingPrivately: "Starting TALOS privately first (docker compose up -d)",
    up: (version: string) => `TALOS ${version} is up`,
    upHere: (version: string) => `TALOS ${version} is up, on this server only`,
    waiting: "Waiting for TALOS to answer",
  },

  /** The usage statistics question: the web app's switch's words (Settings → General), so every place says the same. */
  telemetry: {
    text: [
      "Send anonymous usage statistics to TALOS: counts such as people, agents,",
      "machine sizes, AI tokens used and how much data the agents' browsers send and",
      "receive. Never messages, files, names or sites.",
    ],
    title: "Usage statistics",
    ask: "Send them?",
    listed: "usage statistics",
  },

  jev: {
    refused: (who: string) => `${who} didn't accept --typesafe-key.`,
    refusedFix: (keys: string) =>
      `Copy the key again from ${keys}, or leave the option out and add it later in Settings › AI accounts.`,
    ok: "Jev: key checked",
    noCredit: (where: string) =>
      `Jev: the key works but has no credit. Add credit at ${where} and Jev starts by itself.`,
    unchecked: (who: string) =>
      `Jev: ${who} didn't answer, so the key wasn't checked. TALOS checks it when it uses it.`,
  },

  computer: {
    later: "connect a computer later in Settings › Devices",
    imageError: "Inside the image, the setup can't make this machine the agents' computer.",
    imageFix: (guide: string) =>
      `Run the installer on the server for this folder instead, with --dir <folder> --computer yes: ${guide}#computers`,
    signupError:
      "Sign-up is open here (ALLOW_SIGNUP=true), and this machine works for agents only while people join by invitation.",
    signupFix: (later: string) => `Set ALLOW_SIGNUP=false in .env, or ${later}.`,
    provisionedError:
      "Each workspace here gets a computer of its own from a provisioner (MACHINE_PROVISIONING=external), and no other computer joins it.",
    provisionedFix: "Set MACHINE_PROVISIONING=off in .env to use this machine instead.",
    platformError: "The agents' computer runs on Linux or a Mac.",
    laterFix: (later: string) => `So ${later}.`,
    rootError: "Making this machine your agents' computer needs root: the setup adds users and a service for them.",
    rootFix: (url: string, dir: string, later: string) =>
      `Run it as root, in this folder (curl -fsSL ${url} | sudo sh -s -- --dir ${dir} --computer yes), or ${later}.`,
    systemdError: "The agents' computer runs as a system service, and systemd isn't running here.",
    connectedError: "This machine is already connected to TALOS as a computer, so it can't also be this server's own.",
    connectedFix: (later: string) => `Its connection stays as it is. So ${later}.`,
    noApt: "This machine has no apt-get, so the packages agents' screens and browsers need would be yours to install.",
    smallMemory: (gb: string) =>
      `This machine has ${gb} GB of memory. Each agent's screen needs about 0.2 GB, and its browser 0.6 GB more.`,
    conflictError: (setting: string) =>
      `TALOS doesn't start with this machine's token (HOST_COMPUTER_TOKEN in .env) and ${setting} together.`,
    conflictFix: (setting: string) => `Set ${setting} in .env, or run the setup again with --computer no.`,
    simpleWhy: (user: string) => [
      "This machine can't give each agent a user of its own: its systemd isn't built with BPF_FRAMEWORK (Ubuntu's isn't; Debian 13's is).",
      `In simple mode all agents work as one user, ${user}, without sudo: they can see each other's folders, but not yours or the server's.`,
    ],
    offError: "TALOS runs without this machine's token (HOST_COMPUTER_TOKEN in .env).",
    offFix: "Run docker compose up -d --force-recreate, then the setup again.",
    tokenRefusedError:
      "TALOS refused this machine's token: host-computer-token and HOST_COMPUTER_TOKEN in .env differ.",
    tokenRefusedFix: "Run the setup again: it writes the file from .env.",
    noTokenError: "The agents' computer can't read its token, host-computer-token.",
    skipped: (why: string) => `Agents' computer: skipped. ${why}`,

    title: "Agents' computer",
    thisMac: "this Mac",
    thisMachine: "this machine",
    listed: (what: string) => `${what} as your agents' computer`,
    listedSimple: (what: string, user: string) =>
      `${what} as your agents' computer (simple mode: every agent as the user ${user})`,
    askMac: "Use this Mac as your agents' computer? They work as you, in folders of their own.",
    askSimple: "Use this machine as your agents' computer, in simple mode?",
    ask: "Use this machine as your agents' computer?",
    whyMac: "Agents need a computer to work on: a browser and a folder each. This Mac can be it.",
    why: "Agents need a computer to work on: their own screen, a browser and a folder each. This machine can be it. Each agent gets a user of its own here, with about 0.2 GB of memory for its screen (0.6 GB more while its browser is open).",
    commandsListed: "whether agents may run commands on this Mac",
    commandsTitle: "Commands on this Mac",
    commandsAsk: "Can they run commands here too?",
    commandsWhy: "Commands run as you and can reach your files.",
    removing: "This machine stops being your agents' computer once TALOS restarts. To remove what ran them here:",

    userError: (user: string, why: string) => `Making the user ${user} failed: ${why}`,
    userFix: (user: string) =>
      `Make it yourself (useradd -m -s /bin/bash ${user}), then run the setup again: TALOS itself is up.`,
    servicesError: (user: string, why: string) =>
      `The user ${user}'s services didn't start (loginctl enable-linger ${user}): ${why}`,
    noBus: (bus: string) => `no ${bus}`,
    servicesFix: "Check that systemd-logind runs here, then run the setup again: TALOS itself is up.",
    downloadError: (url: string, why: string) =>
      `Couldn't download the agents' computer's installer from ${url}: ${why}`,
    downloadFix: "Run the setup again: TALOS itself is up.",
    installing: (list: string) => `Installing for the agents: ${list}`,
    installingDetail: "A few minutes the first time.",
    installError: (why: string) => `Installing what the agents need failed: ${why}`,
    installFix: (command: string) =>
      `Fix what the output above says, then run the setup again (or ${command}): TALOS itself is up.`,
    installed: (list: string) => `Installed for the agents: ${list}`,
    checking: (what: string) => `Checking ${what} as your agents' computer`,
    ready: (what: string) => `Agents' computer: ${what}`,
    readySimple: (what: string, user: string) => `Agents' computer: ${what} (simple mode, as ${user})`,
    settingUp: (what: string) => `Setting up ${what} for your agents`,
    settingUpSimple: (user: string) => `In simple mode, as the user ${user}.`,
    settingUpDetail: "A user and a screen for each, and the packages they need: a few minutes the first time.",
    setupError: (why: string) => `Setting up the agents' computer failed: ${why}`,
    setupFix: "Fix what the output above says, then run the setup again: TALOS itself is up.",
    waiting: (what: string) => `Waiting for ${what} to answer TALOS`,
    silent: (where: string) =>
      `Agents' computer: set up, but it hasn't answered TALOS yet. It keeps trying. Its log: ${where}`,
  },

  /** What the agents need on a machine. What comes before " (" is the short name. */
  requirements: {
    claude: "Claude Code (for agents that think with a Claude plan)",
    codex: "Codex (for agents that think with a ChatGPT plan)",
    chromium: "Chromium (the agents' browser; Google makes no Chrome for Linux on ARM)",
    chrome: "Google Chrome (the agents' browser)",
    desktop: "A screen for each agent (Xtigervnc and XFCE, about 300 MB)",
    box: "A box for the agents' computer (bubblewrap, passt and nftables: their coding CLIs then work with full access inside it, safely)",
    missingApt: (names: string) =>
      `Not installed: ${names}. The package manager couldn't bring it (see above). TALOS works, and agents here go without it until you install what's missing and run the setup again.`,
    missingAptMany: (names: string) =>
      `Not installed: ${names}. The package manager couldn't bring it (see above). TALOS works, and agents here go without them until you install what's missing and run the setup again.`,
    missingNoApt: (names: string) =>
      `Not installed: ${names}. The computers' installer installs these with apt, which this machine doesn't have. TALOS works, and agents here go without it: Debian or Ubuntu bring all of it.`,
    missingNoAptMany: (names: string) =>
      `Not installed: ${names}. The computers' installer installs these with apt, which this machine doesn't have. TALOS works, and agents here go without them: Debian or Ubuntu bring all of it.`,
    noBox:
      "Without the box (not used under SELinux, Fedora's and AlmaLinux's default) their coding CLIs keep their own sandboxes.",
    present: (names: string) => `Already here for the agents: ${names}`,
    listed: (names: string) => `install ${names}`,
    title: "For the agents",
    ask: "Install what's missing?",
  },

  /** The runner's box once the agents' computer is up: what its own check says, never what was asked for. */
  agentsBox: {
    checking: "Checking the box of the agents' computer",
    restarting: "Restarting the agents' computer to turn its box on",
    on: "Agents' computer's box: on (checked now)",
    offNow: "Agents' computer's box: off. Why, and what to type, at the end.",
    off: (why: string) =>
      `The box stayed off because ${why}. TALOS works; the agents' coding CLIs keep their own sandboxes.`,
    turnOn: (command: string) => `To turn it on:\n$ ${command}`,
    look: (command: string) => `To see what is missing:\n$ ${command}`,
    noWay: "There is no way to turn it on on this computer yet.",
    why: {
      apparmor: () =>
        "AppArmor doesn't let the box's network program (pasta) make its isolated space (a user namespace): the default of Ubuntu 23.10 and newer",
      tools: (p: BoxWhy) => `this computer lacks ${p.names || "programs the box is made of"}`,
      userns: () => "this system doesn't let an ordinary user make an isolated space (a user namespace)",
      off: () => "it was turned off on this computer",
      selinux: () => "SELinux is enforcing here, and under it the runner doesn't stay up inside the box",
      paused: (p: BoxWhy) =>
        `it ended several times in a row and was put aside${p.until ? ` until ${p.until}` : " for an hour"}`,
      ineligible: (p: BoxWhy) => `this runner isn't one to box (${p.said})`,
      mount: () =>
        "this system doesn't let the box mount its folders (a container without the rights, or a hardened kernel)",
      "pasta-old": () => "this computer's passt is too old (2023 or newer is needed)",
      "bwrap-old": () => "this computer's bubblewrap is too old (0.4.1 or newer is needed)",
      firewall: () => "the box's firewall (nftables) couldn't be loaded",
      proxy: () => "this computer reaches the internet through a proxy, which the box doesn't use",
      reach: (p: BoxWhy) => `the box can't reach ${p.names || "the internet"}, which this computer does`,
      programs: (p: BoxWhy) => `${p.names || "a program"} didn't run inside the box`,
      server: () => "TALOS doesn't answer from inside the box",
      "not-running": () => "the box works, but the agents' computer is running outside it",
      failed: (p: BoxWhy) => `its check failed${p.said ? ` (${p.said})` : ""}`,
      unchecked: () => "it couldn't be checked",
    },
  },

  ssh: {
    server: "<server-address>",
    user: "<user>",
  },

  /** A public domain's first start, and what the person does once the setup is done. */
  next: {
    tunnel: (command: string) => `From your computer, open a tunnel to this server:\n$ ${command}`,
    tunnelAccount: (port: string, domain: string) =>
      `Open the owner setup link printed in this server's log (docker compose logs talos) and create your account. The link and the tunnel both have to use port ${port} on your computer too: until ${domain} goes live, setup works only at that address.`,
    signIn: "sign in",
    claim: "create the owner's account with the owner link (/owner#claim=…), the only way in until then",
    create: "create your owner account with the protected setup link in the server log (docker compose logs talos)",
    iphone: (url: string, code: string) =>
      `iPhone: install TestFlight from the App Store, then open ${url} on the iPhone or type the code ${code} in TestFlight`,
    android: (url: string) => `Android: download ${url}`,
    phoneApp: "install the TALOS app",
    phoneAppFrom: (stores: string) => `install the TALOS app (${stores})`,
    desktop: (url: string) =>
      `Mac or Windows: install the TALOS app from ${url}, then open the App link above on that computer.`,
    /** The phone app's sign-in screen (apps/mobile i18n, `auth.server`): its English labels and the Portuguese ones. */
    scan: `tap "Change" next to the server, then "Scan QR code" ("Trocar" and "Escanear QR code" in Portuguese)`,
    tailnetComputer: (download: string, url: string, account: string) =>
      `On your computer, install Tailscale (${download}) and sign in with the same account. Then open ${url} and ${account}.`,
    tailnetPhone: (download: string, phoneApp: string, scan: string) =>
      `Phone: install Tailscale (${download}), sign in to your tailnet, and ${phoneApp}. Then point the camera at the QR code above, or on the app's sign-in screen ${scan}.`,
    tailnetPeople: (users: string, machines: string) =>
      `People you invite need your tailnet too: invite them to it (${users}, "Invite users"), or share this server with theirs (its … menu in ${machines}, "Share").`,
    keyExpiry: (machines: string, date: string) =>
      `In ${machines}, open this server's … menu and choose "Disable Key Expiry", or it leaves your tailnet on ${date}.`,
    open: (url: string, account: string) => `Open ${url} and ${account}.`,
    phone: (phoneApp: string, scan: string) =>
      `Phone: ${phoneApp}. Then point the camera at the QR code above, or on the app's sign-in screen ${scan}.`,
    localTunnel: (command: string) => `On a server, open it from your computer through an SSH tunnel:\n$ ${command}`,
    localPhone: "To get in from your phone, run the setup again and choose Tailscale or a domain.",
  },

  /** The plan: what `--dry-run` prints. */
  plan: {
    title: "The plan (--dry-run: nothing is written or started)",
    image: "Docker: not checked here (setup inside the image)",
    asks: (list: string) => `asks: ${list}`,
    reach: (current: string) => `how people reach it (${current} unless you choose otherwise)`,
    domain: "the domain",
    email: "email for invitations and password resets (skip by default)",
    unlessYes: (what: string) => `${what} (yes unless you choose otherwise)`,
    unlessNo: (what: string) => `${what} (no unless you choose otherwise)`,
    envKeep: ".env: keep it and add only what's missing",
    envKeepAdd: (names: string) => `.env: keep it and add only what's missing (${names})`,
    envCreate: (names: string) => `.env: create it, readable by you only, with ${names} generated`,
    and: " and ",
    tailscale: (hostname: string) => `network: Tailscale, COMPOSE_PROFILES=tailscale, device name ${hostname}`,
    tailscaleGiven: "Tailscale: join the tailnet with the key given",
    tailscaleEnv: "Tailscale: join the tailnet with the key in .env",
    tailscaleJoined: "Tailscale: already on the tailnet, no key needed",
    tailscaleAsk: "Tailscale: sign in with a link (or paste an auth key)",
    tailscaleMissing: "Tailscale: stop, an auth key is needed (--tailscale-key)",
    asked: "(asked)",
    publicDomain: (domain: string) => `network: public domain ${domain}, HTTPS by Caddy on ports 80 and 443`,
    proxy: (url: string) => `network: your own proxy or tunnel at ${url} (PUBLIC_URL and COMPOSE_PROFILES stay)`,
    local: "network: this machine only, http://localhost",
    url: (next: string) => `PUBLIC_URL: ${next}`,
    urlReplacing: (next: string, now: string) => `PUBLIC_URL: ${next}, replacing ${now}`,
    emailSkip: "email: none for now (set SMTP_URL or MILLIONSEND_API_KEY later)",
    emailSmtp: "email: an SMTP server",
    emailApi: "email: a Resend-compatible API",
    emailSet: "email: keep what .env has",
    computerStops: (file: string) =>
      `agents' computer: not this machine any more (HOST_COMPUTER_TOKEN emptied, ${file} removed)`,
    computerOff: "agents' computer: not this machine (connect one later in Settings › Devices)",
    computerSkipped: (why: string) => `agents' computer: skipped. ${why}`,
    computerMac: "this Mac, agents working as you in folders of their own, commands on",
    computerMacNoCommands: "this Mac, agents working as you in folders of their own, commands off",
    computerSimple: (user: string) =>
      `this machine in simple mode, every agent as the user ${user} (no sudo), commands on`,
    computerSimpleNoCommands: (user: string) =>
      `this machine in simple mode, every agent as the user ${user} (no sudo), commands off`,
    computerSystem: "this machine, each agent a user of its own with a screen",
    computerOn: (who: string, file: string) => `agents' computer: ${who} (HOST_COMPUTER_TOKEN, also in ${file})`,
    present: (list: string) => `already here for the agents: ${list}`,
    telemetryKept: (value: string) => `usage statistics: keep what .env has (TELEMETRY=${value})`,
    telemetryOn: "usage statistics: sent to TALOS (TELEMETRY=on)",
    telemetryOff: "usage statistics: not sent (TELEMETRY=off)",
    jevKept: "Jev: keep what .env has (TYPESAFE_API_KEY)",
    jevGiven: "Jev: TYPESAFE_API_KEY from --typesafe-key, checked when the setup runs",
    composeUse: (file: string) => `compose: use ${file}`,
    composeDownload: (url: string) => `compose: download docker-compose.yml from ${url}`,
    printCommands: "start: print the commands to run (docker compose up -d) and how to finish",
    stop: (command: string) => `stop: docker ${command}, the way in it no longer uses`,
    startTailscale: "start: docker compose up -d tailscale, wait until it's on the tailnet with HTTPS",
    tailnetUrl: "PUBLIC_URL: write the address Tailscale gives it (https://<device>.<tailnet>.ts.net)",
    startCertificate: "start: docker compose up -d, wait for the HTTPS certificate and /api/health",
    startDomain: (domain: string) => `start: docker compose up -d, wait for https://${domain}`,
    startPrivately: "start: docker compose up -d on localhost first, wait for /api/health",
    owner: "owner: wait for the protected first account through an SSH tunnel before opening the domain",
    domainLive: (domain: string) =>
      `PUBLIC_URL: https://${domain}, COMPOSE_PROFILES=https, then wait for the certificate`,
    anyDomain: "<domain>",
    start: "start: docker compose up -d, wait for /api/health",
    install: (command: string) => `install for the agents: ${command}`,
    simpleUser: (user: string, file: string) =>
      `user ${user}: create it if missing (no sudo), keep its services running (loginctl enable-linger), give it ${file}`,
    runComputer: (command: string, seconds: string) =>
      `agents' computer: ${command}, then wait up to ${seconds} s for it to answer`,
    keptComputer: (command: string, seconds: string) =>
      `agents' computer: if it isn't running and up to date, ${command}, then wait up to ${seconds} s for it to answer`,
    finishLinked:
      "finish: the address, the link that opens the TALOS phone or desktop app on it with its QR code, and what to do next",
    finish: "finish: the address and what to do next",
    ownerClaim: "OWNER_CLAIM_SHA256: only the owner link creates the first account",
    invite: "TELEMETRY_INVITE: the invitation's code, carried by the daily usage report",
    operatorKept: (port: string, file: string) =>
      `operator API: OPERATOR_API_TOKEN in .env (kept), published on 127.0.0.1:${port} by ${file}`,
    operatorMade: (port: string, file: string) =>
      `operator API: OPERATOR_API_TOKEN in .env (made), published on 127.0.0.1:${port} by ${file}`,
  },

  /** What the terminal's side of the setup says. */
  ui: {
    setupTitle: "setup",
    done: "Done",
    unexpectedFix: (issues: string) =>
      `Run it again. If it fails the same way, open an issue with this output: ${issues}`,
    answerNeeded: "an answer is needed.",
    choose: "Choose",
    chooseNumber: (count: string) => `type a number from 1 to ${count}.`,
    yesNoHint: "[Y/n]",
    noYesHint: "[y/N]",
    answerYesNo: (prompt: string) => `${prompt}: answer y or n.`,
    answerYesNoAgain: "Answer y or n.",
    portMoved: (port: string) =>
      `Port 3000 on this machine is taken by another program: TALOS goes on port ${port} (HOST_PORT in .env).`,
    found: (files: string, dir: string) => `Found ${files} in ${dir}: only what's missing is filled in.`,
    and: " and ",
    settingUp: (dir: string) => `Setting up in ${dir}.`,
    envWriteError: (where: string, why: string) => `Can't write ${where}: ${why}`,
    envIn: (dir: string) => `.env in ${dir}`,
    envWriteFix: "Run the setup as the user who owns this directory and its .env (ls -l shows who).",
    envWritten: (keys: string) => `.env: ${keys} (readable by you only)`,
    envKept: ".env kept as it was (readable by you only)",
    reach: "How will people reach this instance?",
    reachTailscale: "Tailscale: private HTTPS on your tailnet, no domain or open port",
    reachDomain: "A public domain, with HTTPS on ports 80 and 443",
    reachLocal: "This machine only (http://localhost)",
    reachProxy: (url: string) => `Keep ${url}: your own proxy or tunnel`,
    domainMissing: "A public domain is needed.",
    domainMissingFix: "Pass --domain chat.example.com.",
    domainAsk: "A public domain",
    domainLabel: "Domain",
    domainKept: (domain: string) => `Enter keeps ${domain}. To change it, type the new one.`,
    domainRecord: (address: string) => `Point a DNS A record for it (and AAAA if this server has IPv6) at ${address}.`,
    domainPorts: "Open ports 80 and 443 in the server's firewall: Caddy gets a Let's Encrypt certificate on them.",
    removing: (command: string) => `Removing the way in .env no longer uses (docker ${command})`,
    removed: (command: string) => `Removed the way in .env no longer uses (docker ${command})`,
    removeError: (command: string, why: string) => `docker ${command} failed: ${why}`,
    removeFix: (command: string) => `Fix that, run docker ${command} yourself, then run the setup again.`,
    overrideError: (file: string) => `${file} is your own, so the setup leaves it as it is.`,
    overrideFix: (port: string, service: string) =>
      `Add "${port}" under services.${service}.ports in it, then run the setup again without --operator-port.`,
    override: (file: string, port: string) => `${file}: the operator API on 127.0.0.1:${port}`,
    email: "Email for invitations and password resets (optional)",
    emailSkip: "Skip for now: invitation links can be copied in the app",
    emailSmtp: "An SMTP server",
    emailApi: "A Resend-compatible API (MillionSend, Resend)",
    emailMissing: (what: string, kind: string) => `${what} is needed for ${kind} email.`,
    pass: (flag: string) => `Pass ${flag}.`,
    smtpUrl: "SMTP URL (smtps://user:password@host:465)",
    apiKey: "API key",
    apiAddress: "API address",
    sender: "Sender",
    senderMoved: (from: string, was: string) => `Emails now go out from ${from} (before: ${was}), at the new domain.`,
    senderKept: (from: string, domain: string) =>
      `Emails keep going out from ${from}, which you chose. To send from ${domain}, pass --email-from.`,
    senderBack: (from: string) => `The sender is back to ${from}.`,
    outdatedError: (file: string, service: string) => `${file} has no ${service} service: it's from an older release.`,
    outdatedFix: (url: string) =>
      `Download the current one (your settings live in .env): curl -fsSLO ${url}, then run the setup again.`,
    outdatedAsk: "Download the current one over it? Settings stay in .env.",
    downloading: (file: string) => `Downloading ${file}`,
    notCompose: "what came back isn't a compose file",
    composeError: (why: string) => `Couldn't download docker-compose.yml: ${why}`,
    composeFix: (url: string) =>
      `Download it into this directory yourself, curl -fsSLO ${url}, then run the setup again.`,
    downloaded: (file: string) => `${file} downloaded`,
    commandsTitle: "Next, in this directory",
    stopCommand: (command: string) => `docker ${command} (the way in .env no longer uses)`,
    startTailscale: "docker compose up -d tailscale",
    writeAddress: (command: string) =>
      `Once Tailscale is on your tailnet (about a minute), write its address into .env:\n$ ${command}`,
    startWithAddress: "docker compose up -d (starts the app with that address)",
    thenDomain: (domain: string) =>
      `Then in .env set PUBLIC_URL=https://${domain} and add https to COMPOSE_PROFILES, and run docker compose up -d.`,
    againComputer:
      "Run the setup again: it waits for the instance, makes this machine the agents' computer and prints its address.",
    again: "Run the setup again: it waits for the instance and prints its address.",
    isUp: "TALOS is up",
    address: "TALOS's address",
    appLabel: "App:",
    appNote: "Open the App link where the TALOS app is installed, or point your phone's camera here.",
    afterwards: "Afterwards",
    now: "Do this now",
  },

  domain: {
    dnsError: (domain: string) => `${domain} doesn't resolve to an address yet.`,
    dnsFix: (domain: string) =>
      `At your domain's provider, add a DNS A record for ${domain} pointing at this server's public IP (your hosting provider shows it; AAAA for IPv6), wait a few minutes, then run the setup again. Typed the wrong domain? Run it again and type the right one when it asks.`,
    dnsFixAt: (domain: string, record: string, address: string) =>
      `At your domain's provider, add a DNS record: type ${record}, name ${domain}, value ${address} (this server's public IP). Wait a few minutes, then run the setup again. Typed the wrong domain? Run it again and type the right one when it asks.`,
    points: (domain: string, addresses: string) =>
      `${domain} points at ${addresses}: it has to be this server's public IP`,
    againComputer: (domain: string) =>
      `Run the setup again: it turns on HTTPS for ${domain} and makes this machine the agents' computer.`,
    again: (domain: string) => `Run the setup again: it turns on HTTPS for ${domain}.`,
    nextTitle: "Next",
    createFirst: (domain: string) => `Create your account before ${domain} goes live`,
    waitingAccount: (minutes: string) => `Waiting for the account (up to ${minutes} minutes)`,
    noAccount: (minutes: string) => `No account was created within ${minutes} minutes.`,
    noAccountFix: (domain: string) =>
      `Create it through the tunnel (the steps above), then run the setup again: it turns on HTTPS for ${domain}.`,
    accountCreated: "Account created",
    live: (url: string) => `.env: PUBLIC_URL=${url}, https in COMPOSE_PROFILES`,
    waiting: (url: string) => `Waiting for ${url} (Caddy gets its certificate)`,
    answers: (url: string) => `${url} answers with a valid certificate`,
    notFromHere: (url: string) =>
      `Caddy has the certificate, but this server can't open ${url} itself (some routers don't let it). Open it from another device.`,
    goingBack: "The domain didn't go live: going back to the way in from before",
    endsWithout: "TALOS is up, without the domain",
  },

  /** Why the SMTP server given wasn't taken (`smtpProblem`). */
  smtp: {
    error: (server: string, reason: string) => `The email server ${server} didn't pass the test: ${reason}`,
    host: {
      reason: (_said: string) => "there is no server by that name.",
      fix: (_host: string) => "Check the server's name in your email provider's SMTP settings.",
    },
    connect: {
      reason: (_said: string) => "nothing answered there.",
      fix: (_host: string) =>
        "Check the name and the port in your provider's SMTP settings. Many hosting providers block port 25: use 465 (smtps://) or 587 (smtp://).",
    },
    useTls: {
      reason: (_said: string) => "port 465 speaks TLS from the start, and smtp:// doesn't.",
      fix: (host: string) => `Write it with smtps://: smtps://user:password@${host}:465`,
    },
    useStarttls: {
      reason: (_said: string) => "this port starts without TLS, and smtps:// expects it from the start.",
      fix: (host: string) => `Write it with smtp:// (STARTTLS): smtp://user:password@${host}:587`,
    },
    noStarttls: {
      reason: (_said: string) => "smtp:// requires STARTTLS, and this server doesn't offer it.",
      fix: (host: string) =>
        `Use smtps://user:password@${host}:465. Only for a server inside your own network, add ?requireTLS=false at the end: mail then travels unencrypted.`,
    },
    certificate: {
      reason: (said: string) => `its certificate isn't valid (${said}).`,
      fix: (_host: string) =>
        "Use the server's name exactly as its certificate has it, as your provider's SMTP settings say.",
    },
    auth: {
      reason: (_said: string) => "it refused the user or the password.",
      fix: (_host: string) =>
        "Use the SMTP user and password your provider gives (often an app password or an API key), percent-encoding special characters: @ is %40.",
    },
    refused: {
      reason: (said: string) => `it answered: ${said}`,
      fix: (_host: string) => "Check the SMTP settings your provider gives.",
    },
    testing: "Testing the email server",
    passed: "The email server answered and took the sign-in",
    again: "Enter another SMTP URL, or Enter alone to set up email later",
    skipped: "no email for now",
    skipFix: "Or leave email out with --email skip, and set SMTP_URL in .env later.",
    kept: (error: string, fix: string) =>
      `${error} ${fix} Invitations and password emails won't arrive until SMTP_URL in .env is right.`,
  },

  /** The Doug team on a server that can't offer it for now (docs/adr/doug-0136). */
  dougTeam: {
    ready: "Doug team: ready",
    withAccount: "Doug team: ready to open. It comes in as soon as you create the account",
    unreachable:
      "Doug team: not open yet. Check the access to https://talos.app (port 443). Everything else works. It keeps trying by itself. Details: docker compose logs talos",
    refused:
      "Doug team: not open yet, because talos.app didn't release it to this server. Everything else works. The reason is in: docker compose logs talos",
    off: "The Doug team needs talos.app, and that connection is off here (WALLET_RELAY_URL in .env). Take that line out, or set DOUG_TEAM_TEXTS_KEY, and run the setup again.",
  },

  /** Why a domain's certificate didn't come, and what to do (`certificateProblem`). */
  certificate: {
    thisAddress: (address: string | null) =>
      address ? `this server's public IP (${address})` : "this server's public IP",
    error: (domain: string, reason: string) => `HTTPS for ${domain} didn't come on: ${reason}`,
    fix: (fix: string, localChoice: string) =>
      `${fix} Then run the setup again. To use another domain, run it again, choose the public domain and type the new one when it asks (or pass --domain). Or run it again and choose "${localChoice}": the domain can wait, and TALOS keeps working meanwhile.`,
    dns: {
      reason: "its DNS record doesn't point at this server yet.",
      fix: (address: string) => `Create a DNS A record for it (AAAA for IPv6) with ${address}, and wait a few minutes.`,
    },
    ports: {
      reason: "Let's Encrypt, which gives the certificate, couldn't reach this server on port 80 or 443.",
      fix: (address: string) =>
        `Open TCP ports 80 and 443 in your hosting provider's firewall (and in this server's, such as ufw), and check that the DNS record points at ${address}.`,
    },
    elsewhere: {
      reason: "another server answered Let's Encrypt in its place.",
      fix: (address: string) =>
        `Point the DNS record at ${address}. Behind a proxy such as Cloudflare's, set the record to "DNS only".`,
    },
    ratelimit: {
      reason: "Let's Encrypt is refusing new certificates for it for a while, after too many tries (rate limit).",
      fix: (_address: string) =>
        "Wait before trying again (an hour after failed tries, up to a week after too many certificates), or use another name, such as a new subdomain.",
    },
    refused: {
      reason: "Let's Encrypt doesn't give certificates for this name.",
      fix: (_address: string) => "Use a domain you registered, such as chat.yourcompany.com.",
    },
    caa: {
      reason: "a CAA record of the domain doesn't allow Let's Encrypt.",
      fix: (_address: string) => 'Add a DNS record CAA 0 issue "letsencrypt.org", or remove the domain\'s CAA records.',
    },
    unknown: {
      reason: "the certificate didn't arrive in time.",
      fix: (address: string) =>
        `Check that its DNS record points at ${address} and that TCP ports 80 and 443 are open to the internet (docker compose logs caddy says what Let's Encrypt answered).`,
    },
  },
};

export type Text = typeof en;
