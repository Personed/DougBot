import {
  ApiError,
  instanceQuery,
  invitationQuery,
  meQuery,
  type SignInOptions,
  type SignInProvider,
  useApi,
  useAuthConfig,
} from "@talos/client/boot";
import {
  emailTypoFix,
  isEmail,
  looksLikePassword,
  nameIsPassword,
  passwordState,
  webmailOf,
} from "@talos/client/lib/auth-text";
import { ACCOUNT_NOT_LINKED, EARLY_ACCESS_OTHER_EMAIL } from "@talos/client/lib/error-checks";
import { signInFor } from "@talos/client/lib/guards";
import { type HumanAction, isHumanCheckRefusal, withHumanCheck } from "@talos/client/lib/human-check";
import { legalLinkFor } from "@talos/client/lib/legal-links";
import { serverHost } from "@talos/client/lib/server";
import { Button, DougMark, Icon, Input, Locked } from "@talos/ui/boot";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type FormEvent, type KeyboardEvent, lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useAuth } from "@/auth/context";
import { AuthShell } from "@/components/AuthLayout";

const LazyOwnerPasswordCommand = lazy(() =>
  import("@/components/OwnerPasswordCommand").then((m) => ({ default: m.OwnerPasswordCommand })),
);
const LazyHostingSheet = lazy(() => import("@/components/HostingChoice").then((m) => ({ default: m.HostingSheet })));

import { LastUsed, lastSignIn, rememberSignIn, SocialButtons, useSocialProviders } from "@/components/SocialButtons";
import { announceAccountChange } from "@/lib/accounts";
import {
  browserSignInUrl,
  challengeOf,
  desktopPicksServer,
  inDesktopApp,
  newVerifier,
  SIGNED_IN_PATH,
  thisMac,
} from "@/lib/desktop-env";
import { useHumanCheck } from "@/lib/human-check";
import { STORAGE_KEYS, sessionStore, storage } from "@/lib/storage";

/**
 * Sign in and sign up in one flow: the e-mail
 * first, then the one next step the server says it needs (the password, the
 * provider the account signs in with, or the name and a new password).
 * "Esqueci a senha" happens in place. The agent reacts to what you do.
 * In the Mac app, Google/GitHub/Apple open in the browser and the window
 * waits for the sign-in to come back ("browser", ADR 0036). On the server the
 * app runs on this computer, its owner has no password: "Continue on this Mac"
 * asks the app, which signs them in (ADR 0060 §6).
 */
/** The steps where the terms line shows: the first of signing in and of signing up, and the new account's. */
const SHOWS_TERMS = new Set<Step>(["email", "newPassword"]);

type Step =
  | "email"
  | "password"
  | "social"
  | "noPassword"
  | "name"
  | "newPassword"
  | "closed"
  | "expired"
  | "forgot"
  /** "Forgot password" on a server that sends no email: the way back in, said (ADR 0158). */
  | "forgotHere"
  | "sent"
  | "browser"
  | "ownerWaits";

/** The steps that send something a bot could flood, and what their bot check is for (ADR 0075). */
const STEP_ACTIONS: Partial<Record<Step, HumanAction>> = {
  email: "email-lookup",
  password: "sign-in",
  newPassword: "sign-up",
  forgot: "password-reset",
};

/** How often the Mac app's window asks whether the browser finished, and for how long. */
const REDEEM_EVERY_MS = 2000;
const REDEEM_FOR_MS = 10 * 60_000;

/**
 * Continue on this Mac refused for a reason the page can name (`sign_in_window` in the desktop app): the server's
 * owner deleted their account, or no account is left and the app opened its own window to make the new owner.
 */
const ownerRefusal = (e: unknown) =>
  e === "owner_gone" ? "auth.desktopOwner.gone" : e === "owner_none" ? "auth.desktopOwner.none" : undefined;

import { resolvePostAuthRedirect } from "./auth-redirect";

export { resolvePostAuthRedirect };

/** Help under a new password, live: what's missing, or "Senha ok." */
export function passwordHelp(t: TFunction, password: string) {
  const state = passwordState(password);
  if (state === "empty") return { text: t("auth.passwordHelp"), invalid: false };
  if (state === "ok") return { text: t("auth.passwordOk"), invalid: false };
  if (state === "long") return { text: t("auth.passwordTooLong"), invalid: true };
  return { text: t("auth.passwordMissing", { count: 8 - password.length }), invalid: true };
}

/** A new password's help: one pixel per character up to the 8 needed, then "Senha ok." */
export function PasswordHelp({ password }: { password: string }) {
  const { t } = useTranslation();
  const help = passwordHelp(t, password);
  const ok = passwordState(password) === "ok";
  return (
    <span className={help.invalid ? "auth__help auth__help--bad" : ok ? "auth__help auth__help--ok" : "auth__help"}>
      <span className="auth__meter" aria-hidden="true" data-done={ok || undefined}>
        {Array.from({ length: 8 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: eight fixed cells
          <i key={i} data-on={i < password.length || undefined} />
        ))}
      </span>
      {help.text}
    </span>
  );
}

/** Under a name step's field: a soft line, never a block, when what's typed there looks like a password. */
export function NameHint({ name }: { name: string }) {
  const { t } = useTranslation();
  if (!looksLikePassword(name)) return null;
  return (
    <span className="auth__help" role="status">
      {t("auth.flow.nameLooksLikePassword")}
    </span>
  );
}

export function AuthPage({
  start,
  redirect,
  email: initialEmail,
  access,
  refused,
  adding = false,
}: {
  start: "in" | "up";
  redirect?: string;
  email?: string;
  /** An early-access link's token (`/signup?access=`): it opens sign-up for the address it was sent to. */
  access?: string;
  /**
   * The code of a provider sign-in that didn't finish or the server refused (`/login?error=`), said in the person's
   * words. An unconfirmed password account's comes with its address in `email`, to make a new password from here.
   */
  refused?: string;
  /** Opened by "Add account" (ADR 0183): someone is signed in and stays so; the page offers the way back to them. */
  adding?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const auth = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const config = useAuthConfig();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState(initialEmail ?? "");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [options, setOptions] = useState<SignInOptions | null>(null);
  const canReset = config.data?.passwordReset === true;
  const [refusal, setRefusal] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!refused) {
      setRefusal(null);
      return;
    }
    let cancelled = false;
    void import("@talos/client/lib/errors").then((m) => {
      if (cancelled) return;
      const text = m.signInRefusalText(t, refused, canReset);
      setRefusal(text);
      setError((prev) => prev ?? text);
    });
    return () => {
      cancelled = true;
    };
  }, [refused, canReset, t]);
  const [wrong, setWrong] = useState(false);
  const [pending, setPending] = useState(false);
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const [passFocus, setPassFocus] = useState(false);
  const [wink, setWink] = useState(false);
  const header = useRef<HTMLElement>(null);
  const human = useHumanCheck(config.data?.ownerClaim ? null : (STEP_ACTIONS[step] ?? null));
  const linkedProviders = useSocialProviders(options?.providers);
  const allProviders = useSocialProviders();
  const ownOrigin = window.location.origin;
  const termsUrl = config.data?.termsUrl
    ? legalLinkFor(config.data.termsUrl, "terms", i18n.language, ownOrigin)
    : undefined;
  const privacyUrl = config.data?.privacyUrl
    ? legalLinkFor(config.data.privacyUrl, "privacy", i18n.language, ownOrigin)
    : undefined;
  const desktop = inDesktopApp();
  const instance = useQuery(instanceQuery(api));
  const [hosting, setHosting] = useState(false);
  const lastId = useId();
  // The e-mail's Continue carries "Último usado" too, on the first step, as the providers' buttons do.
  const emailWasLast = step === "email" && lastSignIn() === "email";
  // Where this sign-in leads, in place of the general line, read from the address alone: only what the page before
  // already showed (an invitation's workspace, by its token; the ready email's Connect your AI or Create an agent).
  const goal = signInFor(redirect);
  const invite = goal && "invite" in goal ? goal.invite : "";
  const invitation = useQuery({ ...invitationQuery(api, invite), enabled: invite !== "" });
  const joining = invitation.data && !invitation.data.closed ? invitation.data : null;
  const purpose =
    goal && "connect" in goal
      ? t("auth.flow.toConnectAi")
      : goal && "create" in goal
        ? t("auth.flow.toCreateAgent")
        : goal && "authorize" in goal
          ? t("auth.flow.toAuthorizeApp")
          : joining
            ? t(joining.kind === "link" ? "auth.flow.toAsk" : "auth.flow.toJoin", { org: joining.orgName })
            : null;
  const [browser, setBrowser] = useState<{
    provider: SignInProvider;
    verifier: string;
    requestId: string;
    code: string;
  } | null>(null);
  // This server runs inside the app here: the app signs its owner in.
  const [local, setLocal] = useState(false);
  // In the app, until it said whether this is its own server: the provider buttons wait, never shown then taken away.
  const [placeKnown, setPlaceKnown] = useState(!desktop);
  const [ownerPending, setOwnerPending] = useState(false);
  // The server's owner deleted their account: Continue on this Mac signs nobody in, so it is offered no more.
  const [ownerGone, setOwnerGone] = useState(false);
  // The server the app runs on this computer: its owner signs in with Continue on this Mac, and a provider's sign-in
  // needs an address registered with that provider, which a computer's own server doesn't have.
  const offeredProviders = local || !placeKnown ? [] : allProviders;
  useEffect(() => {
    if (!desktop) return;
    void thisMac
      .status()
      .then((s) => setLocal(s.local === true))
      .catch(() => {})
      .finally(() => setPlaceKnown(true));
  }, [desktop]);
  const continueHere = async () => {
    setOwnerPending(true);
    setError(null);
    try {
      // The app moves this window to the sign-in it made; nothing to do here after.
      await thisMac.signIn();
    } catch (e) {
      setError(t(ownerRefusal(e) ?? "common.unknownError"));
      setOwnerGone(e === "owner_gone");
      setOwnerPending(false);
    }
  };
  // The owner's session ended (it expired, or this window never had one) on the server the app runs here: the app
  // signs them in again at once, as Continue on this Mac does. Not after Sign out by hand, nor when the page came for
  // something else (an invitation, a provider's refusal, an address to sign in with): the screen waits then.
  const ownerAgain = local && start === "in" && !refused && !goal && !initialEmail && !adding;
  const ownerTried = useRef(false);
  useEffect(() => {
    if (!ownerAgain || ownerTried.current || storage.get(STORAGE_KEYS.signedOut) === "1") return;
    ownerTried.current = true;
    setOwnerPending(true);
    // Refused (too soon after another, the server not up yet): the screen stays, its button one click away.
    void thisMac.signIn().catch((e) => {
      setOwnerPending(false);
      const why = ownerRefusal(e);
      if (why) setError(t(why));
      setOwnerGone(e === "owner_gone");
    });
  }, [ownerAgain, t]);

  // "Add account": whoever is signed in stays so, one click back.
  const stays = useQuery({ ...meQuery(api), enabled: adding }).data ?? null;

  const go = (next: Step) => {
    setError(null);
    setWrong(false);
    setShow(false);
    setStep(next);
  };

  // A provider's refusal still in view says nothing against the address in the field. An unconfirmed account's has its
  // address, and on a server that emails, a new password is a click away. Never a new confirmation: that would keep
  // the password of whoever made the account (ADR 0006).
  const providerRefused = refusal !== null && error === refusal;
  // Nor does Continue on this Mac's refusal: no address typed here makes its owner sign in.
  const ownerRefused = error === t("auth.desktopOwner.gone") || error === t("auth.desktopOwner.none");
  const offerReset = providerRefused && refused === ACCOUNT_NOT_LINKED && canReset && isEmail(email);

  const fail = (e: unknown) => {
    if (e instanceof ApiError && e.status === 429) {
      setError(t("auth.tooManyTries"));
      return;
    }
    void import("@talos/client/lib/errors").then((m) => setError(m.errorText(t, e)));
  };

  /** Who is this e-mail: the next step follows from the server's answer. */
  const lookUp = async (value = email) => {
    setPending(true);
    setError(null);
    try {
      const found = await withHumanCheck(human.check, (token) =>
        api.account.signInOptions({ email: value.trim(), ...(access ? { access } : {}) }, token),
      );
      setOptions(found);
      setPassword("");
      if (found.account) go(found.password ? "password" : found.providers.length > 0 ? "social" : "noPassword");
      else go(found.canSignUp ? "name" : found.accessExpired ? "expired" : "closed");
    } catch (e) {
      fail(e);
    } finally {
      setPending(false);
    }
  };

  // Came with the e-mail (an invitation's "Entrar"): straight to the next step. Back from a refused provider, the
  // refusal stays in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the e-mail in the link
  useEffect(() => {
    if (initialEmail && isEmail(initialEmail) && !refused) void lookUp(initialEmail);
  }, []);

  // `to` is a path with its query (an email's `?open=`, `?connect=ai`): an href, not a route. One under /api/ (an
  // OAuth callback that waited for this sign-in) is the server's: a full load.
  const enter = async (to: string) => {
    const burstTarget = header.current ?? document.body;
    void import("@/components/Sky").then((m) => m.prepareBurst(burstTarget)());
    // An account added beside another (ADR 0183): the browser's other tabs were the other one's.
    if (adding) announceAccountChange();
    qc.clear();
    if (to.startsWith("/api/")) return window.location.assign(to);
    const me = /^\/org\/[^/?#]+/.test(to) ? await qc.ensureQueryData(meQuery(api)).catch(() => null) : null;
    await navigate({ href: resolvePostAuthRedirect(me, to) });
  };

  const signIn = async () => {
    setPending(true);
    setError(null);
    // The e-mail's lookup passed the bot check: its pass stands for this step's (ADR 0075), so nobody is asked twice.
    const result = await withHumanCheck(
      human.check,
      (token) => auth.signIn({ email: email.trim(), password }, token),
      options?.pass,
    );
    setPending(false);
    if (!result.ok) {
      setWrong(result.status === 401);
      // Checked by code: a refused origin is a 403 too, and its own words tell an admin what to fix.
      if (result.status === 401) {
        setError(null);
      } else {
        const { authErrorText } = await import("@talos/client/lib/errors");
        setError(authErrorText(t, result));
      }
      return;
    }
    rememberSignIn("email");
    await enter(redirect ?? "/");
  };

  const signUp = async () => {
    setPending(true);
    setError(null);
    const result = await withHumanCheck(
      human.check,
      (token) =>
        auth.signUp({ name: name.trim(), email: email.trim(), password, ...(access ? { access } : {}) }, token),
      options?.pass,
    );
    setPending(false);
    if (!result.ok) {
      // The bot check's 403 and an early-access link for another address say so by their codes: only another 403
      // means sign-up is closed.
      if (result.status === 403 && !isHumanCheckRefusal(result.code) && result.code !== EARLY_ACCESS_OTHER_EMAIL)
        return go("closed");
      const { authErrorText } = await import("@talos/client/lib/errors");
      setError(authErrorText(t, result));
      return;
    }
    rememberSignIn("email");
    // A server that sends email sent this address a link to confirm it: the onboarding says where it went.
    if (canReset) sessionStore.set(STORAGE_KEYS.confirmationSent, email.trim().toLowerCase());
    await enter(redirect ?? "/onboarding");
  };

  const sendReset = async () => {
    setPending(true);
    setError(null);
    const result = await withHumanCheck(
      human.check,
      (token) =>
        auth.requestPasswordReset(
          { email: email.trim(), redirectTo: `${window.location.origin}/reset-password` },
          token,
        ),
      options?.pass,
    );
    setPending(false);
    if (!result.ok) {
      const { authErrorText } = await import("@talos/client/lib/errors");
      setError(authErrorText(t, result));
      return;
    }
    go("sent");
  };

  const ready =
    step === "email" || step === "forgot"
      ? isEmail(email)
      : step === "password"
        ? password.length > 0
        : step === "name"
          ? name.trim().length > 0
          : step === "newPassword"
            ? passwordState(password) === "ok"
            : false;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready || pending) return;
    if (step === "email") void lookUp();
    else if (step === "password") void signIn();
    else if (step === "name") go("newPassword");
    else if (step === "newPassword" && nameIsPassword(name, password)) {
      // The name step got the password: no account with a password for a name.
      setPassword("");
      go("name");
      setError(t("auth.flow.nameIsPassword"));
    } else if (step === "newPassword") void signUp();
    else if (step === "forgot") void sendReset();
  };

  /** The Mac app: the provider in the browser; this window keeps the verifier, shows the code and waits. */
  const signInInBrowser = async (provider: SignInProvider) => {
    const verifier = newVerifier();
    const challenge = await challengeOf(verifier);
    const opened = await auth.desktopOpen(challenge).catch(() => null);
    if (!opened) return;
    setBrowser({ provider, verifier, requestId: opened.requestId, code: opened.code });
    go("browser");
    window.location.assign(browserSignInUrl(provider, opened.requestId, access));
  };
  const reopenBrowser = () => {
    if (browser) window.location.assign(browserSignInUrl(browser.provider, browser.requestId, access));
  };

  // Asks every 2 s and whenever the window comes back to the front; a full load after, so everything starts signed in.
  useEffect(() => {
    if (step !== "browser" || !browser) return;
    let stopped = false;
    const check = async () => {
      if (stopped || !(await auth.desktopRedeem(browser.verifier).catch(() => false)) || stopped) return;
      // The code is matched in the browser, so once the session arrives the window just loads signed in.
      stopped = true;
      window.location.assign(`${SIGNED_IN_PATH}?${new URLSearchParams({ to: redirect ?? "/" })}`);
    };
    const timer = setInterval(() => void check(), REDEEM_EVERY_MS);
    const giveUp = setTimeout(() => clearInterval(timer), REDEEM_FOR_MS);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(giveUp);
      window.removeEventListener("focus", onFocus);
    };
  }, [step, browser, auth, redirect]);

  const capsKey = (e: KeyboardEvent<HTMLInputElement>) => setCaps(e.getModifierState?.("CapsLock") ?? false);
  const toggleShow = () => {
    setShow((s) => !s);
    if (!show) {
      setWink(true);
      setTimeout(() => setWink(false), 900);
    }
  };

  const here = window.location.origin;
  const cloudHere = instance.data?.cloud;
  // TALOS's own server with sign-up by invitation: this page signs in, and its words offer no account (an
  // invitation's or an early-access link's own words aside, docs/adr/doug-0060-animations.md, addendum 2026-12-05).
  const invitedOnly = cloudHere === true && instance.data?.signup === "invite" && !access;
  // An e-mail with no account here, in the desktop app: the account is most likely on another server, which the app's
  // window of servers opens. The web has no such door: the page is its server.
  const otherServer = desktop && desktopPicksServer();
  const pickOtherServer = () => void thisMac.otherServer().catch(() => {});
  const placeName = serverHost(here);

  // The agent: eyes shut while you type a hidden password, a wink when you show it, a frown when it's wrong.
  const secret = (step === "password" || step === "newPassword") && passFocus && !show;
  const expression = wrong ? "cross" : wink ? "wink" : secret ? "closed" : step === "sent" ? "happy" : undefined;

  const first = name.trim().split(/\s+/)[0] ?? "";
  const providerNames = linkedProviders.map((p) => t(`auth.provider.${p}`)).join(" · ");
  // A step with nothing to add under its question has no lead: the field and its help line say the rest.
  const bubble: Record<Step, [string, string?]> = {
    email:
      start === "up" && !invitedOnly
        ? [t("auth.flow.emailUp")]
        : [
            t("auth.flow.email"),
            purpose ?? (invitedOnly ? t("auth.flow.emailLeadSignIn", { server: placeName }) : t("auth.flow.emailLead")),
          ],
    password: wrong ? [t("auth.flow.wrong")] : [t("auth.flow.password"), purpose ?? t("auth.flow.passwordLead")],
    social: [t("auth.flow.social", { providers: providerNames }), t("auth.flow.socialLead")],
    noPassword: [t("auth.flow.noPassword"), local ? t("auth.desktopOwner.text") : t("auth.flow.noPasswordLead")],
    name: [t("auth.flow.name"), t("auth.flow.nameLead")],
    newPassword: [first ? t("auth.flow.newPasswordNamed", { name: first }) : t("auth.flow.newPassword")],
    // In the app, where the server can change, the likely case first: an account on one's own server, not this one.
    closed: otherServer
      ? [
          local ? t("auth.flow.closedOnDevice") : t("auth.flow.closedOn", { server: placeName }),
          t("auth.flow.closedOnLead"),
        ]
      : invitedOnly
        ? [t("auth.flow.closedOn", { server: placeName }), t("auth.flow.closedInvite", { server: placeName })]
        : [t("auth.flow.closed"), t("auth.flow.closedLead")],
    expired: [
      t("auth.flow.expired"),
      config.data?.supportEmail
        ? t("auth.flow.expiredLead", { email: config.data.supportEmail })
        : t("auth.flow.expiredLeadAsk"),
    ],
    forgot: [t("auth.flow.forgot"), t("auth.flow.forgotLead")],
    forgotHere: local
      ? [t("auth.forgotHere.ownerTitle"), t("auth.forgotHere.ownerLead")]
      : [t("auth.forgotHere.title"), t("auth.forgotHere.lead")],
    sent: [t("auth.flow.sent", { email: email.trim() }), t("auth.flow.sentLead")],
    browser: [
      t("auth.desktop.browser"),
      t("auth.desktop.browserLead", { provider: browser ? t(`auth.provider.${browser.provider}`) : "" }),
    ],
    ownerWaits: [t("auth.flow.ownerWaits"), t("auth.flow.ownerWaitsLead")],
  };
  // No account yet, and only the installer's owner link makes the first one: nothing to sign in to here.
  const shown: Step = config.data?.ownerClaim ? "ownerWaits" : step;
  const [initialShown] = useState<Step>(shown);
  const [hasStepTransitioned, setHasStepTransitioned] = useState(false);
  useEffect(() => {
    if (!hasStepTransitioned && (shown !== initialShown || wrong)) {
      setHasStepTransitioned(true);
    }
  }, [hasStepTransitioned, shown, initialShown, wrong]);
  const skipInitialEntrance = !hasStepTransitioned && shown === initialShown && !wrong;
  const noEntranceStyle = skipInitialEntrance ? { transition: "none" } : undefined;
  const [title, lead] = bubble[shown];

  const fix = step === "email" || step === "forgot" ? emailTypoFix(email) : null;
  const help = passwordHelp(t, password);
  const mail = webmailOf(email);
  const who = step !== "email" && step !== "forgot" && step !== "sent" && (
    <span className="auth__who">
      <Icon name="mail" size={14} />
      <span className="auth__who-email">{email.trim()}</span>
      {step !== "closed" && (
        <button type="button" className="auth__who-change" onClick={() => go("email")}>
          {t("auth.flow.change")}
        </button>
      )}
    </span>
  );

  // Which server this signs in to, on every step, with Change: the desktop app's window of servers (it keeps several,
  // and the same screen on another one looks the same, ADR 0158), or on the web "Onde fica o seu workspace?". Said
  // once the server said whether it is the Cloud (and, in the app, whether it is the app's own).
  // Change is on every server's sign-in, on the web too: whoever runs a server of one's own must be able to point
  // this page at it from wherever they land, not only from the Cloud's page. On a server of one's own the sheet opens
  // on "No seu servidor", with this address filled in; the desktop app keeps its window of servers.
  const changes = desktop ? desktopPicksServer() : true;
  const serverLine = cloudHere !== undefined && placeKnown && (
    <p className="auth__place">
      <Icon name={local ? "computer" : cloudHere ? "cloud" : "globe"} size={14} />
      <span className="auth__place-where">
        {local ? (
          <Trans i18nKey="auth.server.intoHere" components={{ b: <b /> }} />
        ) : cloudHere ? (
          <Trans i18nKey="auth.server.intoCloud" components={{ b: <b /> }} />
        ) : (
          <Trans i18nKey="auth.server.into" values={{ server: serverHost(here) }} components={{ b: <b /> }} />
        )}
      </span>
      {changes && (
        <>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            className="ac-link auth__place-change"
            aria-label={t("auth.server.change")}
            onClick={() => (desktop ? pickOtherServer() : setHosting(true))}
          >
            {t("auth.flow.change")}
          </button>
        </>
      )}
    </p>
  );

  const passwordInput = (fresh: boolean) => (
    <div className="auth__pass">
      <Input
        className="auth__big"
        type={show ? "text" : "password"}
        aria-label={fresh ? t("invite.createPassword") : t("auth.password")}
        autoComplete={fresh ? "new-password" : "current-password"}
        value={password}
        onChange={(e) => {
          setPassword(e.target.value);
          setWrong(false);
        }}
        onKeyDown={capsKey}
        onKeyUp={capsKey}
        onFocus={() => setPassFocus(true)}
        onBlur={() => setPassFocus(false)}
        invalid={wrong || (fresh && help.invalid)}
        autoFocus
      />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        iconOnly
        icon={show ? "eyeOff" : "eye"}
        aria-label={show ? t("auth.hidePassword") : t("auth.showPassword")}
        aria-pressed={show}
        className="auth__eye"
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggleShow}
      />
    </div>
  );

  const capsNote = caps && passFocus && (
    <span className="auth__caps">
      <Icon name="arrowUp" size={14} />
      {t("auth.capsLock")}
    </span>
  );

  const submitLabel: Partial<Record<Step, string>> = {
    email: t("auth.flow.continue"),
    password: "Authenticate",
    name: t("auth.flow.continue"),
    newPassword: t("auth.createAccount"),
    forgot: t("auth.flow.sendLink"),
  };

  return (
    <AuthShell>
      <form className="auth__form" onSubmit={submit} noValidate>
        <header className="auth__ask" ref={header} data-burst>
          {/* The official logo, the peek icon (docs/adr/doug-0055-redesign-vidro.md), at rest and at work alike: the
              work shows as its breath (`data-busy`), never the older front head. */}
          <DougMark
            size={56}
            className="auth__mark"
            data-busy={pending || step === "browser" || undefined}
            data-mood={expression}
          />
          <div className="auth__bubble" key={`${shown}-${wrong}`} style={noEntranceStyle} aria-live="polite">
            <h1 className="auth__title">{title}</h1>
            {lead && <p className="auth__lead">{lead}</p>}
          </div>
        </header>

        {shown !== "ownerWaits" && (
          <div className="auth__step" key={shown} style={noEntranceStyle}>
            <Locked when={pending || ownerPending}>
              {who}

              {local && !ownerGone && (step === "email" || step === "noPassword") && (
                <>
                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    block
                    loading={ownerPending}
                    onClick={() => void continueHere()}
                  >
                    {t("auth.desktopOwner.continue")}
                  </Button>
                  {step === "email" && (
                    <>
                      <p className="auth__fine">{t("auth.desktopOwner.text")}</p>
                      <div className="auth__or">{t("common.or")}</div>
                    </>
                  )}
                </>
              )}

              {(step === "email" || step === "forgot") && (
                <div className="auth__field">
                  <label className="auth__email-label" htmlFor="auth-login-email">
                    {t("auth.email")}
                  </label>
                  <Input
                    id="auth-login-email"
                    className="auth__big"
                    type="email"
                    inputMode="email"
                    aria-label={t("auth.email")}
                    autoComplete="email"
                    placeholder={t("auth.flow.emailPlaceholder")}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    invalid={error !== null && !providerRefused && !ownerRefused}
                    autoFocus
                  />
                  {fix && (
                    <button type="button" className="auth__fix" onClick={() => setEmail(fix)}>
                      {t("auth.flow.didYouMean", { email: fix })}
                    </button>
                  )}
                </div>
              )}

              {step === "password" && (
                <div className="auth__field">
                  {passwordInput(false)}
                  {capsNote}
                </div>
              )}

              {step === "name" && (
                <div className="auth__field">
                  <Input
                    className="auth__big"
                    aria-label={t("auth.yourName")}
                    autoComplete="name"
                    spellCheck={false}
                    placeholder={t("auth.flow.namePlaceholder")}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoFocus
                  />
                  {!error && <NameHint name={name} />}
                </div>
              )}

              {step === "newPassword" && (
                <div className="auth__field">
                  {passwordInput(true)}
                  <PasswordHelp password={password} />
                  {capsNote}
                </div>
              )}

              {submitLabel[step] && human.slot}

              {error && (
                <p className="auth__error ac-iconline" role="alert">
                  <Icon name="alert" size={14} />
                  {offerReset ? (
                    <span>
                      {error}
                      <br />
                      <button type="button" className="ac-link" onClick={() => go("forgot")}>
                        {t("auth.unconfirmedReset")}
                      </button>
                    </span>
                  ) : (
                    error
                  )}
                </p>
              )}

              {submitLabel[step] && (
                <div className="auth-last-host">
                  <Button
                    type="submit"
                    variant={local && !ownerGone && step === "email" ? "default" : "primary"}
                    size="lg"
                    block
                    kbd={["↵"]}
                    loading={pending}
                    disabled={!ready}
                    aria-describedby={emailWasLast ? lastId : undefined}
                  >
                    {submitLabel[step]}
                  </Button>
                  {emailWasLast && <LastUsed id={lastId} />}
                </div>
              )}

              {step === "email" && offeredProviders.length > 0 && (
                <>
                  <div className="auth__or">{t("common.or")}</div>
                  <SocialButtons
                    callbackURL={redirect ?? "/"}
                    providers={offeredProviders}
                    onSocial={desktop ? (p) => void signInInBrowser(p) : undefined}
                    earlyAccess={access}
                  />
                </>
              )}

              {step === "password" && (
                <button type="button" className="auth__quiet" onClick={() => go(canReset ? "forgot" : "forgotHere")}>
                  {t("auth.forgotPassword")}
                </button>
              )}

              {step === "social" && (
                <>
                  <SocialButtons
                    callbackURL={redirect ?? "/"}
                    providers={linkedProviders}
                    onSocial={desktop ? (p) => void signInInBrowser(p) : undefined}
                  />
                  <button type="button" className="auth__quiet" onClick={() => go(canReset ? "forgot" : "forgotHere")}>
                    {t("auth.flow.createPassword")}
                  </button>
                </>
              )}

              {step === "browser" && (
                <>
                  {browser && (
                    <div className="auth__code">
                      <span className="auth__codeValue">{browser.code}</span>
                      <p className="auth__fine">{t("auth.desktop.codeHint")}</p>
                    </div>
                  )}
                  <Button type="button" size="lg" block onClick={reopenBrowser}>
                    {t("auth.desktop.reopen")}
                  </Button>
                  <button type="button" className="auth__quiet" onClick={() => go("email")}>
                    {t("auth.desktop.otherWay")}
                  </button>
                </>
              )}

              {step === "closed" && (
                <>
                  {otherServer && (
                    <Button type="button" variant="primary" size="lg" block onClick={pickOtherServer}>
                      {t("auth.flow.otherServer")}
                    </Button>
                  )}
                  {/* No account on TALOS's own server: the way to one's own, and how to have one. */}
                  {!desktop && invitedOnly && (
                    <>
                      <Button type="button" variant="primary" size="lg" block onClick={() => setHosting(true)}>
                        {t("auth.flow.ownServer")}
                      </Button>
                      <Button asChild size="lg" block>
                        <Link to="/docs/$slug" params={{ slug: "install-on-a-server" }}>
                          {t("auth.flow.getServer")}
                        </Link>
                      </Button>
                    </>
                  )}
                  {otherServer || (!desktop && invitedOnly) ? (
                    <button type="button" className="auth__quiet" onClick={() => go("email")}>
                      {t("auth.flow.fixEmail")}
                    </button>
                  ) : (
                    <Button type="button" size="lg" block onClick={() => go("email")}>
                      {t("auth.flow.fixEmail")}
                    </Button>
                  )}
                </>
              )}

              {(step === "expired" || step === "noPassword") && (
                <Button type="button" size="lg" block onClick={() => go("email")}>
                  {t("auth.flow.otherEmail")}
                </Button>
              )}

              {step === "forgotHere" &&
                (local ? (
                  <>
                    <Button
                      type="button"
                      variant="primary"
                      size="lg"
                      block
                      loading={ownerPending}
                      onClick={() => {
                        // Once signed in, the account menu opens "Create a new password" (`newPasswordAsk`).
                        sessionStore.set(STORAGE_KEYS.newPasswordAsk, "1");
                        void continueHere();
                      }}
                    >
                      {t("auth.desktopOwner.continue")}
                    </Button>
                    <p className="auth__fine">{t("auth.forgotHere.notOwner")}</p>
                    <button type="button" className="auth__quiet" onClick={() => go("password")}>
                      {t("auth.flow.back")}
                    </button>
                  </>
                ) : (
                  <>
                    <Suspense fallback={null}>
                      <LazyOwnerPasswordCommand email={email} />
                    </Suspense>
                    <Button type="button" size="lg" block onClick={() => go(options?.password ? "password" : "email")}>
                      {t("auth.forgotHere.back")}
                    </Button>
                  </>
                ))}

              {step === "forgot" && (
                <button
                  type="button"
                  className="auth__quiet"
                  onClick={() => go(options?.password ? "password" : "email")}
                >
                  {t("auth.flow.back")}
                </button>
              )}

              {step === "sent" && (
                <>
                  {mail && (
                    <Button asChild variant="primary" size="lg" block>
                      <a href={mail.url} target="_blank" rel="noopener noreferrer">
                        {t("auth.flow.openMail", { app: mail.name })}
                      </a>
                    </Button>
                  )}
                  <Button type="button" size="lg" block onClick={() => go("password")}>
                    {t("auth.flow.backToSignIn")}
                  </Button>
                </>
              )}

              {SHOWS_TERMS.has(step) && termsUrl && privacyUrl && (
                <p className="auth__fine">
                  {t("auth.termsBefore")}
                  <a href={termsUrl}>{t("auth.terms")}</a>
                  {t("auth.termsMiddle")}
                  <a href={privacyUrl}>{t("auth.privacy")}</a>
                  {t("auth.termsAfter")}
                </p>
              )}
            </Locked>
          </div>
        )}
        {serverLine}
        {/* Whoever uses this server over a network is offered its source (docs/adr/doug-0125-source-offer.md). */}
        {SHOWS_TERMS.has(step) && config.data?.sourceDownload && (
          <p className="auth__fine auth__source">
            <a href={config.data.sourceDownload} rel="noopener noreferrer">
              {t("settings.about.source")}
            </a>
          </p>
        )}
        {!desktop && cloudHere && step === "email" && !adding && (
          <Link className="ac-link auth__selfhost" to="/docs/$slug" params={{ slug: "install-on-a-server" }}>
            {t("companies.landing.self.jump")}
          </Link>
        )}
        {stays && (
          <button type="button" className="auth__quiet" onClick={() => void navigate({ to: "/" })}>
            {t("auth.flow.backToAccount", { name: stays.user.name })}
          </button>
        )}
      </form>
      {!desktop && cloudHere !== undefined && hosting && (
        <Suspense fallback={null}>
          <LazyHostingSheet open={hosting} onOpenChange={setHosting} here={here} cloud={cloudHere} />
        </Suspense>
      )}
    </AuthShell>
  );
}
