/**
 * Words that are true only in some setups, and the keys allowed to say them. The Cloud runs the self-host image with
 * env vars (ADR 0002), so one string tree serves every setup: a key in no list below is shown everywhere and may hold
 * none of these phrases. A key that holds one is listed under its condition, in the same change as the code that shows
 * it only there.
 */
export type Condition = "cloud" | "selfhost" | "email" | "apiKey" | "routing" | "system";
export type Locale = "en" | "pt-BR";

export const PHRASES: Record<Condition, Record<Locale, readonly RegExp[]>> = {
  /** The Cloud is run by us: our storage, we're on it, a computer that is always on. */
  cloud: {
    en: [
      /\bour storage\b/i,
      /\bwe're on it\b/i,
      /\balways on\b/i,
      /\bday and night\b/i,
      /\bagentes(\.chat)? storage\b/i,
    ],
    "pt-BR": [
      /\bnosso armazenamento\b/i,
      /\bestamos cuidando\b/i,
      /\bsempre ligad/i,
      /\bdia e noite\b/i,
      /\barmazenamento do agentes\b/i,
    ],
  },
  /** Self-host: a server someone runs, computers people connect. */
  selfhost: {
    en: [
      /\bthis server\b/i,
      /\byour (own )?server\b/i,
      /\bconnected computers?\b/i,
      /\bconnect (a|another) computer\b/i,
      /SELF_HOSTING/,
    ],
    "pt-BR": [
      /\b(este|deste|neste) servidor\b/i,
      /\bseu (próprio )?servidor\b/i,
      /\bcomputadores? conectados?\b/i,
      /\bconectar (um|outro) computador\b/i,
      /SELF_HOSTING/,
    ],
  },
  /** Only where the server sends email (`auth-config.passwordReset`). */
  email: {
    en: [/\bwe (sent|emailed)\b/i, /\bwe('ll| will) email\b/i, /\bgets an invitation by email\b/i],
    "pt-BR": [/\bmandamos\b/i, /\bavisamos (você )?(em|por) /i, /\brecebe um convite por e-?mail\b/i],
  },
  /** Only where the workspace has an API key: an answer through the API instead. */
  apiKey: {
    en: [/\b(goes back to|answer through) the API\b/i],
    "pt-BR": [/\b(volta para a|responder pela) API\b/i],
  },
  /** Only where a message nobody mentions still gets an agent (`ai-status.routing`). */
  routing: {
    en: [/\bwithout a mention\b/i, /\bno @ needed\b/i],
    "pt-BR": [/\bsem menção\b/i, /\bsem precisar de @/i],
  },
  /** One system's words: say {{device}} or {{system}}, or list the key with the code that checks the system. */
  system: {
    en: [/\b(this|the) Mac\b/i, /\bfor (the )?Mac\b/i, /\bmenu bar\b/i, /\bFinder\b/, /\bApplications\b/, /\bsudo\b/],
    "pt-BR": [
      /\b(este|neste|deste|desse|esse) Mac\b/i,
      /\bpara (o )?Mac\b/i,
      /\bbarra de menus\b/i,
      /\bFinder\b/,
      /\bAplicativos\b/,
      /\bsudo\b/,
    ],
  },
};

/**
 * Keys (exact, or a prefix ending in ".") each condition gates. A key with a segment ending in `Cloud`
 * (`outage.titleCloud`, `aiAccounts.connect.needsCloud.online`) is the Cloud's without a line here.
 * Help lines are keyed `help.<edition>.<slug>.<path>`, phone keys `mobile.…`, desktop keys `desktop.…`.
 */
export const SHOWN_ONLY: Record<Condition, readonly string[]> = {
  cloud: [
    "computerSetup.",
    "agentComputer.status.problem",
    "agentComputer.status.notAnswering",
    "agentComputer.state.notAnsweringHelp",
    "outage.cloudSub",
    "storage.agentes",
    "storage.agentesText",
    "storage.place.agentes",
    "help.cloud.",
    "mobile.outage.cloudSub",
    "mobile.outage.sheet.cloudTag",
    "mobile.outage.sheet.managedDesc",
    // Shown only on the Cloud, to owners, while email goes out.
    "connectAi.wait.email",
    // The computer step's plan offer: only where the workspace gets its own computer (`setupView`, as
    // `computerSetup.`) and waits for its first plan (ADR 0079).
    "onboarding.computer.payment.",
    // The wall's line on what the plan brings: only on a billing hold, which only the Cloud has (`planHoldOf`).
    "noAi.kept.plan",
  ],
  selfhost: [
    // Only a server that runs the team from its own image and can't open it shows this (doug-0136).
    "dougTeam.unavailable.",
    // The same server's agents and their owner, while the house's texts are away (`houseTexts`, doug-0136).
    "dougTeam.away.",
    // Only a server whose Mídia goes through talos.app and couldn't reach it (`media.off` with `unreached`).
    "mediaGen.unreached.",
    // Only a server whose wallet goes through talos.app and never reached it (`walletUnreached`, doug-0135).
    "wallet.unreached.",
    // A connector of ours whose developer app this server lacks: the listing marks it off the Cloud only (`needsApp`).
    "connectors.needsApp",
    // A server that sends no e-mail can't confirm a new address: only there (`email.no_mail`).
    "shell.email.noMail",
    "auth.owner.",
    "auth.flow.ownerWaits",
    "auth.flow.ownerWaitsLead",
    "auth.flow.noPasswordLead",
    "access.unavailable",
    "agentPage.computer.unavailable",
    "agentPage.work.browserDialog.noComputer",
    "agentPage.work.computer.connect",
    "aiAccounts.connect.addComputer",
    "aiAccounts.connect.noComputer",
    "brain.reasons.no_computer",
    "browser.inCard.noComputer",
    "browser.live.noComputer",
    "computers.hostMissing",
    "connectAi.wait.connecting",
    "errors.mission.unavailable",
    // The feedback form's line on who reads it, where the server isn't one of agentes.chat's own (`auth-config.cloud`).
    "feedback.goesServer",
    "feedback.offer.goesServer",
    "feedback.offer.sentServer",
    "machines.download.title",
    "machines.host.",
    "members.requests.copyText",
    // What became of an email on a server that sends none (`delivery.none`, `mail_none`, `emailed: false`; ADR 0090),
    // which the Cloud always sends: the Doug's card and receipts, and whoever let someone in being handed the link.
    "members.requests.copyJoined",
    "rightHand.card.mailNone",
    // The line the server writes under a reply that said an email went, where this server sends none (`mail_none`,
    // `holdUnmadeClaims`).
    "chat.held.emailNone",
    "agentActions.workspace.changed_resend_invitation_mail_none",
    "agentActions.workspace.changed_decide_join_request_approve_mail_none",
    "agentActions.workspace.changed_invite_people_mail_none",
    "missions.new.connect",
    "missions.new.connectComputer",
    "missions.new.noEligibleText",
    "missions.new.reason.no_computer",
    "missions.pinned.noComputers",
    "onboarding.computer.hostConnecting",
    "onboarding.computer.hostReady",
    "onboarding.computer.otherComputer",
    // A self-hosted server on a private host, which AI apps on the internet can't reach.
    "onboarding.import.aiApp.private",
    // A desktop app's or terminal install's server at its own computer's address (`phone.local_only`), or on plain
    // HTTP where the phone app can't pair (`openOnPhone.needsHttps`).
    "openOnPhone.localOnly",
    "openOnPhone.needsHttps",
    "openOnPhone.stepTailscale",
    // `/download` on a phone on a self-hosted server that turned off `ANDROID_APK_URL`/`IOS_TESTFLIGHT_URL` or has no
    // HTTPS; the Cloud always serves HTTPS and its default builds.
    "install.page.phoneNoAndroid",
    "install.page.phoneNoIos",
    "install.page.phoneNeedsHttps",
    // The iPhone card's last step, the server's address typed in the app: only where it isn't the Cloud the app opens on
    // (doug-0055).
    "appsDownload.stepServer",
    "outage.dialog.none",
    "settings.platformAvailable",
    "settings.telemetry.",
    "skills.unavailable",
    "storage.server",
    "storage.serverText.",
    "storage.place.server",
    "storage.showFolder",
    // The free space of the disk under this server's files folder: the Cloud keeps none.
    "storage.usage.free",
    "support.ask",
    "help.selfhost.",
    // The notice of a newer server: only a self-hosted server is told one is out (`me.updateAvailable`, doug-0071).
    "serverOutdated.",
    // A server other than the Cloud with no terms or privacy page of its own: the Cloud always shows its documents.
    "legal.none.",
    // Only to the owner of a server the desktop app runs (`confirmsOnThisMac`), which has no password.
    "mobile.delete.onThisComputer",
    "mobile.newMission.noAgents",
    "mobile.newMission.reason.no_computer",
    // The Jev card and its setup screen render only for the installation's owner on self-host
    // (GET /api/app/jev is 404 elsewhere).
    "jev.",
    "onboarding.jev.",
    // The GIPHY key's card too, in Settings › GIFs and stickers (GET /api/app/gif-key is 404 elsewhere, ADR 0091).
    "settings.media.giphy.",
    // The speech key's card, in Settings › Voice: only the owner of a self-hosted server gets it (ADR 0100).
    "voice.settings.own",
    "voice.settings.sealed",
    "voice.settings.invalid",
    // Deleting: computers people connected, and the person who set up the server, only a self-hosted server has.
    "deleteOrg.goes.computers",
    "deleteAccount.computers_one",
    "deleteAccount.computers_other",
    "deleteAccount.serverOwner",
    // Where no email goes, which the Cloud always sends, a password proves it's you (`deletionProof`).
    "proof.addPassword",
    // An owner's new-password link exists only where no email goes too (ADR 0158): "Forgot password" pointing to it
    // and the link's refusals.
    "auth.forgotHere.",
    "errors.passwordLink.",
    // The companies' requests (`/empresas`): agentes.chat's own servers serve neither the form nor the team's list
    // (`!isAgentesCloud`), so its words, "this server sends no email" among them, are self-hosting's alone.
    "companies.",
    // Continue on this Mac's refusals: only on the server the desktop app runs on the person's computer.
    "auth.desktopOwner.gone",
    "auth.desktopOwner.none",
    // The catalog's line for a server without Composio (`composioOffText`): the Cloud always has its key.
    "connectors.composio.off_one",
    "connectors.composio.off_other",
    // The server's own GitHub App card goes only to its pinned owner off agentes.chat (`setup` is null elsewhere), and
    // the admins' line about it only where `ownerCreates` (false on agentes.chat, ADR 0156).
    "githubApp.server.",
    "githubApp.ownerHint",
    // The outdated-server notice (docs/adr/doug-0071-outdated-server-notice.md): absent on TALOS's own servers.
    "serverOutdated.",
  ],
  email: [
    // Said once the link to a new address went out, which only a server that sends e-mail does.
    "shell.email.sent",
    "auth.newLinkSent",
    "invite.ask.approvedEmail",
    "invite.ask.sentEmail",
    "onboarding.confirmation.sent",
    "onboarding.done.invited_one",
    "onboarding.done.invited_other",
    "onboarding.team.emailsHint",
    "computerSetup.email.",
    "connectAi.wait.email",
    "deleteOrg.goes.people",
    // Deleting's emailed code (`deletionProof`): asked for, sent and refused only where the server sends email.
    "proof.willSend",
    "proof.sent",
    "errors.reauth.code",
    // An address held for an account that just left it (`changeAccountEmail`): only a server that sends e-mail holds it.
    "auth.flow.emailHeld",
  ],
  apiKey: [],
  // A message nobody mentions still gets an agent: routing.mine (the chip and its help line), routing.by (Settings),
  // or the receipt of a message a rule sent to its one candidate.
  routing: ["channelMembers.replyAloneHelp", "routing.by.jev", "routing.by.model", "receipts.by.only_agent"],
  system: [
    // Under the new-password command a server with no email shows its owner (`OwnerPasswordCommand`): what to do only
    // where that server's shell answers "permission denied", said as that condition.
    "auth.forgotHere.sudo",
    // The same condition beside the commands that update a server by hand, the one taking a version's pin out of `.env`
    // included: only a self-hosted server that is behind is shown them (doug-0071), and its guide's "Upgrades".
    "serverOutdated.run",
    "serverOutdated.runPinned",
    "help.selfhost.install-on-a-server.sections.10.blocks.2",
    // A computer's performance card shows only on a Mac's page (docs/adr/doug-0076-computer-calibration.md).
    "calibration.",
    // A computer's own servers are "From this Mac" only on a Mac (`osScopeLabel`, docs/adr/doug-0152-cli-mcps.md).
    "cliMcps.group.mac",
    "wiki.import.howTo",
    "machines.download.step1",
    // The ask and the website's choice name the Mac with the PC and Linux words beside it.
    "help.any.computers.sections.0.blocks.0",
    "help.any.computers.sections.1.blocks.1.list.0",
    // The moving steps' command is the Mac's, said so in the step above it.
    "help.selfhost.run-on-your-computer.sections.12.blocks.1.code",
    // Uninstalling: how Finder shows hidden folders and opens one by its path, each after "On a Mac".
    "help.selfhost.run-on-your-computer.sections.10.blocks.4.list.3",
    "help.selfhost.run-on-your-computer.sections.10.blocks.4.list.4",
    "desktop.prefs.general.menuBarTitle",
    // The app icon's hint shows only in the Mac's desktop app (AppIconPicker.tsx): its Dock and Finder.
    "appIcon.hintMac",
    // The steps in System Settings show only for a permission macOS refused (Pair.tsx `PermissionAskSheet`).
    "desktop.permissionAsk.steps.",
    "desktop.prefs.updates.",
    // The offer to move into Applications: only a Mac app outside it is asked (move-to-applications.ts).
    "desktop.moveToApps.",
    "desktop.server.reveal",
    "desktop.cover.tailnetUp",
    // The install guide: the Mac's steps and its Finder scenes show only in the Mac guide, and the download page's
    // "why it asks" names the Mac with Windows beside it.
    "install.mac.",
    "install.scene.finder",
    "install.scene.applications",
    "install.page.whyText",
    "install.page.whyTextChecked",
    // An iPhone works only through a Mac, so its states and steps name the Mac; "This Mac" shows only on a Mac.
    "devices.iphone.",
    "devices.reason.untrusted",
    "devices.reason.xcode_missing",
    "devices.reason.device_support",
    "devices.fix.device_support",
    "devices.fix.helper_missing",
    "devices.fix.helper_expired",
    // An iPhone over Wi-Fi is reached through its Mac, on the Mac's network.
    "devices.reason.wifi_away",
    "devices.reason.wifi_untrusted",
    "devices.fix.wifi_away",
    "devices.fix.tunnel_down",
    "devices.who.followsHint",
    "devices.choose.thisMac",
    "devices.screen.needsHelper",
    "devices.screen.unsupported",
    "mobile.devices.reason.xcode_missing",
    "mobile.devices.reason.device_support",
    "mobile.devices.reason.apple_account_missing",
    "mobile.devices.reason.apple_team_missing",
    "mobile.devices.reason.wifi_away",
    "mobile.devices.reason.wifi_asleep",
    "mobile.devices.reason.tunnel_down",
    "mobile.devices.iphone.wifi.",
    // The iPhone setup window opens only on a Mac.
    "desktop.iphone.checkingStall",
  ],
};

/** Keys whose server words mean another server (an MCP or database server, one the person picks): every setup. */
export const ANYWHERE: readonly string[] = [
  "connectFlow.needsKey",
  "errors.connector.headersWithSignIn",
  "database.error.blocked_host",
  "database.error.no_databases",
  "database.scopeAll",
  "database.widenText_one",
  "database.widenText_other",
  "mobile.connectors.needsKey",
  "mobile.connectors.review.waiting",
  "mobile.auth.server.",
  "mobile.auth.connect.",
  "desktop.first.",
  // The desktop app's first screen and its install: the Cloud, this computer and one always on, side by side.
  "desktop.place.",
  "desktop.install.",
  "desktop.connect.",
  "desktop.link.",
  "desktop.servers.",
  // The desktop app's workspaces by server: the line under a server that isn't agentes.chat, whichever server this is.
  "shell.yourServer",
  // "Onde fica o seu workspace?": one's own server and the sign-in on TALOS's own, each named, whichever this is.
  "hosting.",
  // An e-mail with no account on TALOS's own server: the way on is a server of one's own.
  "auth.flow.closedInvite",
  "auth.flow.closedNoSignUp",
  // People connect their own computers and phones in every setup, the Cloud included.
  "devices.",
  "mobile.devices.",
];

/** A key's agent-gender variant (`_female`, ADR 0122) goes where its base key goes. */
const baseOf = (key: string) => key.replace(/_female(?=(_(zero|one|two|few|many|other))?$)/, "");
const listed = (key: string, entries: readonly string[]) => {
  const base = baseOf(key);
  return entries.some((e) => (e.endsWith(".") ? base.startsWith(e) : base === e));
};

/** The conditions a key is shown under. */
export function conditionsOf(key: string): Set<Condition> {
  const out = new Set<Condition>();
  for (const c of Object.keys(SHOWN_ONLY) as Condition[]) if (listed(key, SHOWN_ONLY[c])) out.add(c);
  if (
    baseOf(key)
      .split(".")
      .some((s) => s.endsWith("Cloud"))
  )
    out.add("cloud");
  return out;
}

/** "key: condition /phrase/" for each phrase a key holds outside its conditions. */
export function misplaced(leaves: [string, string][], locale: Locale): string[] {
  const out: string[] = [];
  for (const [key, text] of leaves) {
    const conds = conditionsOf(key);
    const elsewhere = listed(key, ANYWHERE);
    // A phrase kept whole by no-break spaces is still the phrase.
    const words = text.replaceAll("\u00a0", " ");
    for (const c of Object.keys(PHRASES) as Condition[]) {
      if (conds.has(c) || (elsewhere && (c === "cloud" || c === "selfhost"))) continue;
      const hit = PHRASES[c][locale].find((re) => re.test(words));
      if (hit) out.push(`${key}: ${c} ${hit}`);
    }
    if (conds.has("cloud") && conds.has("selfhost")) out.push(`${key}: listed for both editions`);
  }
  return out;
}

/** Registry lines under `prefix` (`mobile.`, `desktop.`, or "" for the shared tree and help) that match no key. */
export function staleLines(keys: readonly string[], prefix: string): string[] {
  const own = (e: string) => (prefix ? e.startsWith(prefix) : !e.startsWith("mobile.") && !e.startsWith("desktop."));
  const entries = [...new Set([...Object.values(SHOWN_ONLY).flat(), ...ANYWHERE])].filter(own);
  return entries.filter((e) => !keys.some((k) => (e.endsWith(".") ? k.startsWith(e) : k === e)));
}
