import type { Widen } from "@talos/i18n/widen";

/** The app's own strings in English, the source: every other language follows this shape. */
export const mobileEn = {
  common: {
    back: "Back",
    cancel: "Cancel",
    close: "Close",
    continue: "Continue",
    done: "Done",
    retry: "Try again",
    /** Opens this app's page in the phone's Settings, where a permission it was refused is given. */
    openSettings: "Open Settings",
    loading: "Loading",
    or: "or",
  },
  auth: {
    skyLabel: "Sky with agents",
    social: {
      failed: "Couldn't sign you in right now. Try again.",
      unfinished: "Sign-in didn't finish. Try again or use your email.",
    },
    errors: {
      network: "No connection. Check the internet and try again.",
      generic: "Something went wrong. Try again.",
      /** On the e-mail step with no connection: the lookup tries again by itself, the e-mail stays. */
      offlineRetry: "No internet right now. I'll go on as soon as it's back.",
    },
    flow: {
      /** The first question, alone: the keyboard is open under it from the start. */
      email: "What's your e-mail?",
      emailLead: "To sign in or create your account.",
      /** New here: the name and the password on one screen. */
      signUp: "Nice to meet you. What does the team call you?",
    },
    server: {
      line: "Server: {{host}} ·",
      change: "Change",
      /** The question is the title; the keyboard's return key ("go") is the action. */
      title: "Where is your TALOS?",
      subtitle: "The address your team opens in the browser.",
      label: "Server address",
      placeholder: "team.yourteam.com",
      use: "Use this server",
      checking: "Checking…",
      scan: "Scan QR code",
      backTo: "Back to {{host}}",
      /** The sign-in's quiet line ends in "Change", which offers the server or the language in the system's list. */
      footChange: "Change",
      footChoose: "Server and language",
      footServer: "Another server",
      footLanguage: "Language",
      /** The quiet line under the sign-in: where it goes (the Cloud or a server), and the way to another. */
      footCloud: "Signing in to agentes.chat Cloud",
      footOn: "Signing in on {{host}}",
      footSwitch: "Change",
      now: "Now on {{host}}",
      invalid: "Check the address, something like team.yourteam.com.",
      unreachable: "We can't reach {{host}}. Check the address and your connection, and try again.",
      unreachableTailscale:
        "We can't reach {{host}}. It's on Tailscale: open the Tailscale app, connect and try again. Connected already? The computer it runs on may be asleep, or its app closed.",
      certificate: "The certificate of {{host}} isn't valid. Talk to whoever runs the server.",
      notAgentes: "{{host}} isn't a TALOS server. Check the address.",
      /** A plain http address, typed or in a QR code: the app takes https only. */
      needsHttps:
        "{{host}} has no HTTPS, and the phone app needs it. Run the installer on the server again and choose Tailscale or a domain.",
      serverTooOld: "{{host}} needs an update to work with this app.",
      appTooOld: "Update the TALOS app to use {{host}}.",
      down: {
        line: "{{host}} didn't answer.",
        text: "It may be down or outside your network. The app opens on its own once it's back.",
        tryNow: "Try now",
        /** Beside Sign out on the waiting splash: fix the address without leaving the account. */
        switchServer: "Change server",
        /** Beside the wick burning down to the next automatic try. */
        retryIn_one: "tries again in {{count}} s",
        retryIn_other: "tries again in {{count}} s",
      },
    },
    connect: {
      title: "Connect to this server?",
      titleSignIn: "Sign in with the computer's account?",
      on: "Server: {{host}}",
      leave: "The code signs in to this server again: if it's another account's, it takes the place of the one here.",
      confirm: "Connect",
      notNow: "Not now",
      checking: "Checking the server…",
      notALink: "This link isn't from a TALOS server.",
      tokenFailed: "The code expired or was already used. Sign in with your email, or show a new code on the computer.",
      tokenFailedStill:
        "The code expired or was already used. You're still signed in. Show a new code on the computer.",
      signInSlow:
        "Signing in is taking longer than it should. Sign in with your email, or show a new code on the computer.",
    },
    scan: {
      hint: "Point at the QR code on the computer",
      /** Under the camera: the address, for whoever has no code to scan. */
      typeAddress: "Type the address",
      notOurs: "This QR code isn't from a TALOS server.",
      cameraTitle: "Use the camera",
      cameraText: "It's only used to read the QR code.",
      allow: "Allow camera",
      settings: "Open Settings",
    },
    /** Entrar's first screen: the computer's QR code brings the right server and the account. */
    qr: {
      title: "Using TALOS on a computer?",
      scan: "Scan QR code",
      /** `settings` and `pair`: the names the website shows (Settings, Open on your phone). */
      where: "On the computer: your photo › {{settings}} › {{pair}}",
      email: "Sign in with email",
    },
    /** The first question on a new phone, before the QR code and the e-mail (asked once). */
    where: {
      title: "Hi. Where is your TALOS?",
      lead: "You can change it later.",
      own: "My server",
      ownText: "Your company's, or one you installed.",
      tagline: "Where people and AI agents work together.",
      /** The first question's answers: one's own server, and TALOS Cloud, which only takes who was invited. */
      ownContinue: "Continue on {{host}}",
      ownOther: "Another server",
      cloud: "TALOS Cloud",
      cloudText: "Invitation only.",
      cloudSignIn: "Sign in to TALOS Cloud",
      neither: "Have neither?",
      /** Under the Cloud's button on the first question: who it is for. */
      cloudFor: "For people invited there, and companies the TALOS team set up.",
      cloudOnly: "If your company wasn't set up by the TALOS team and you weren't invited, your email won't work here.",
      findQr: "Where's the QR code?",
    },
  },
  org: {
    noneTitle: "You're not in a workspace yet",
    noneSubtitle: "Ask someone on your team for an invitation, or run TALOS on a server of your own.",
    openSite: "Open the website",
    signOut: "Sign out",
  },
  account: {
    deleteFailed: "Couldn't delete your account right now. Try again.",
    deleted: "Your account goes for good on {{date}}. Sign in before then to restore it.",
    signedOut: "You signed out.",
  },
  theme: {
    system: "System",
    light: "Light",
    dark: "Dark",
  },
  push: {
    channel: "Alerts",
    channelDescription: "What's waiting for you, mentions and conversations.",
    /** One event line in the conversation, after an agent said it will take a while. */
    offer: {
      line: "Want to know when {{name}} is done?",
      action: "Notify me",
    },
    ask: {
      title: "Know when an agent needs you",
      text: "They work while you do something else. We'll tell you when they need your ok, finish what you asked or call you.",
      on: "Turn on notifications",
      later: "Not now",
      done: "Notifications on",
      failed: "Couldn't turn on notifications on this phone.",
      someone: "An agent",
      examples: "Examples of notifications",
      now: "now",
      minutes: "{{n}} min",
      approval: { title: "{{name}} needs your ok", body: "Can I go ahead with what you asked?" },
      finished: { title: "{{name}} is done", body: "What you asked for is ready." },
      mention: { title: "{{name}} called you", body: "Can you take a look when you have a minute?" },
    },
  },
  a11y: {
    agent: "{{name}}, agent",
    agentWorking: "{{name}}, agent, working",
    agentPlain: "Agent",
    person: "{{name}}",
    loading: "Loading",
    grabber: "Drag down to close",
    closeSheet: "Close",
    send: "Send",
    attach: "Attach and more",
    hold: "Hold to confirm",
    clearSearch: "Clear search",
  },
  composer: {
    placeholder: "Write a message",
    join: "Add to the task in progress",
    now: "Stop and send",
    choice: "How to send while the agent works",
    /** Under the field while an agent works here, until the person has held the send button once. */
    holdToStop: "Hold to stop and send",
  },
  search: {
    placeholder: "Search",
  },
  picker: {
    /** A picker's search found none of its options. */
    none: "Nothing matches “{{text}}”.",
  },
};

/** Every language of these strings has this shape (English is the source). */
export type MobileTranslations = Widen<typeof mobileEn>;
