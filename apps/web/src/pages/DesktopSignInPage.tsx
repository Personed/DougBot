import { type SignInProvider, useAuthConfig } from "@talos/client";
import { signInRefusalText } from "@talos/client/lib/errors";
import { Button, DougMark } from "@talos/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/context";
import { AuthShell } from "@/components/AuthLayout";
import { googleRelayStart, useGoogleRelay } from "@/components/SocialButtons";
import { BROWSER_SIGN_IN_PATH } from "@/lib/desktop";
import { navigateAway } from "@/lib/navigate";

/**
 * In the browser, for the Mac app's window (ADR 0036): goes to the provider, and
 * when it comes back (`done`), shows the request's code and asks the person to
 * confirm it matches the code on their computer. The hand-over happens only after
 * that explicit confirmation, so a link that jumps straight here signs no one in.
 * A refusal (`error`, the provider's or the server's) comes back here too: why, and
 * back to the app to try again, never the provider once more.
 * `access`: an early-access link's token the app's window had, for the sign-up this makes.
 */
export function DesktopSignInPage({
  provider,
  request,
  done,
  error,
  access,
}: {
  provider?: SignInProvider;
  request?: string;
  done: boolean;
  error?: string;
  access?: string;
}) {
  const { t } = useTranslation();
  const auth = useAuth();
  // A refusal points to a password reset only where this server can mail its link.
  const config = useAuthConfig();
  const canReset = config.data?.passwordReset === true;
  // Google through TALOS's relay where this server has no Google client of its own (doug-0061, addendum 2026-12-07).
  const relay = useGoogleRelay();
  const known = config.data !== undefined;
  const [state, setState] = useState<"opening" | "confirm" | "done" | "expired" | "refused">("opening");
  const [code, setCode] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    // The provider's way is decided by the server's settings: read first.
    if (started.current || !known) return;
    started.current = true;
    if (error) {
      setState("refused");
      return;
    }
    if (!provider || !request) {
      setState("expired");
      return;
    }
    if (!done) {
      const back = `${BROWSER_SIGN_IN_PATH}?${new URLSearchParams({ provider, request, done: "1" })}`;
      const refused = `${BROWSER_SIGN_IN_PATH}?${new URLSearchParams({ provider, request })}`;
      if (provider === "google" && relay) {
        navigateAway(googleRelayStart(back, access));
        return;
      }
      void auth.signInSocial(provider, back, access, refused).then((r) => {
        if (!r.ok) setState("expired");
      });
      return;
    }
    void auth.desktopRequestCode(request).then((c) => {
      if (!c) setState("expired");
      else {
        setCode(c);
        setState("confirm");
      }
    });
  }, [auth, provider, request, done, error, access, known, relay]);

  const confirm = async () => {
    if (!request || working) return;
    setWorking(true);
    const r = await auth.desktopHandoff(request).catch(() => ({ ok: false }));
    setState(r.ok ? "done" : "expired");
  };

  const name = provider ? t(`auth.provider.${provider}`) : "";
  const [title, lead] =
    state === "done"
      ? [t("auth.desktop.done"), t("auth.desktop.doneLead")]
      : state === "confirm"
        ? [t("auth.desktop.confirm"), t("auth.desktop.confirmLead")]
        : state === "expired"
          ? [t("auth.desktop.expired"), t("auth.desktop.expiredLead", { provider: name })]
          : state === "refused" && error
            ? [t("auth.desktop.refused"), `${signInRefusalText(t, error, canReset)} ${t("auth.desktop.refusedLead")}`]
            : [t("auth.desktop.opening", { provider: name }), ""];

  return (
    <AuthShell>
      <div className="auth__form">
        <header className="auth__ask">
          <DougMark size={44} className="auth__mark" data-busy={state === "opening" || working || undefined} />
          <div className="auth__bubble" key={state} aria-live="polite">
            <h1 className="auth__title">{title}</h1>
            {lead && <p className="auth__lead">{lead}</p>}
          </div>
        </header>
        {/* Expired or refused: the way back is an action, not only words. The app's own link brings its window
            forward (`talos://open`, deep-link.ts), where the person picks the provider again. */}
        {(state === "expired" || state === "refused") && (
          <Button asChild variant="primary" size="lg" block>
            <a href="talos://open">{t("auth.desktop.backToApp")}</a>
          </Button>
        )}
        {state === "confirm" && code && (
          <div className="auth__step">
            <div className="auth__code">
              <span className="auth__codeValue">{code}</span>
            </div>
            <Button type="button" size="lg" block onClick={() => void confirm()} disabled={working}>
              {t("auth.desktop.confirmYes")}
            </Button>
            <button type="button" className="auth__quiet" onClick={() => setState("expired")} disabled={working}>
              {t("auth.desktop.confirmNo")}
            </button>
          </div>
        )}
      </div>
    </AuthShell>
  );
}
