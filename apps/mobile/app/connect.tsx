import { checkServer, needsHttps, normalizeServer, type ServerCheck, serverHost } from "@talos/client/lib/server";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Quiet } from "@/features/auth/AuthFlow";
import { connectToServer, problemText } from "@/features/server";
import { ALLOW_HTTP, placeKey, serverUrl, signedInServers } from "@/lib/server";
import { connectPlan, placeOn, serverOf } from "@/lib/server-choice";
import { useSession } from "@/providers/session";
import { AuthScaffold, CENTER } from "@/ui/auth/AuthScaffold";
import { Button } from "@/ui/Button";
import { haptics } from "@/ui/haptics";
import { router } from "@/ui/navigation";
import { Text } from "@/ui/Text";

/** How long the token's session gets to arrive before the screen says so (never a screen that waits forever). */
const SIGN_IN_WAIT_MS = 15_000;
/** The sign-in at its e-mail step, past the QR code it would otherwise lead with. */
const EMAIL_SIGN_IN = { pathname: "/sign-in", params: { via: "email" } } as const;

/**
 * The code the person confirmed, kept outside the screen: signing in on another server remounts the whole app (a fresh
 * tree per server), this screen with it, which must go on waiting for the session, never ask to connect again (a second
 * tap would spend a used code).
 */
let followed: string | null = null;
/** The same for a server entered with no code: which link asked, and the server to land on once its session answers. */
let entering: { link: string; to: string } | null = null;

/**
 * A connect link, `agenteschat://connect?server=…[&token=…]` (the web app's QR code, the self-host setup):
 * the server is checked and shown under the question, on that server's own sky (dusk on a team's own: you see where
 * you are going), and nothing changes until the person confirms, so a QR code never points the app somewhere else on
 * its own. With a token, the app lands signed in.
 */
export default function Connect() {
  const { t } = useTranslation();
  const session = useSession();
  const params = useLocalSearchParams<{ server?: string; token?: string }>();
  const address = typeof params.server === "string" ? params.server : "";
  const server = normalizeServer(address, { allowHttp: ALLOW_HTTP });
  // A server the app refuses only for being plain http: said, with the next step, never "not a link".
  const httpHost = needsHttps(address, { allowHttp: ALLOW_HTTP });
  const token = typeof params.token === "string" && params.token ? params.token : undefined;
  const [attempt, setAttempt] = useState(0);
  const [check, setCheck] = useState<ServerCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const [signingIn, setSigningIn] = useState(() => token !== undefined && followed === token);
  const [slow, setSlow] = useState(false);
  const [heading, setHeading] = useState(() => (entering?.link === address ? entering.to : null));

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again (Tentar de novo)
  useEffect(() => {
    if (!server) return;
    let alive = true;
    setCheck(null);
    void checkServer(server).then((c) => {
      if (alive) setCheck(c);
    });
    return () => {
      alive = false;
    };
  }, [server, attempt]);

  // The token's session arrives a moment after the answer: into the app once it has.
  useEffect(() => {
    if (!signingIn || !session.signedIn) return;
    followed = null;
    router.replace("/");
  }, [signingIn, session.signedIn]);
  useEffect(() => {
    if (!signingIn || session.signedIn) return;
    const timer = setTimeout(() => {
      followed = null;
      haptics.warning();
      setSlow(true);
    }, SIGN_IN_WAIT_MS);
    return () => clearTimeout(timer);
  }, [signingIn, session.signedIn]);

  // Into the app on that server: its workspaces when signed in there, else its sign-in at the e-mail (a code was just
  // read, and the sign-in's first screen would only send the person back to the camera). Only once that server's session
  // answered: before it, the sign-in's screens are still closed and the address would be dropped.
  useEffect(() => {
    if (!heading || session.pending) return;
    entering = null;
    router.replace(signedInServers().some((place) => serverOf(place) === heading) ? "/" : EMAIL_SIGN_IN);
  }, [heading, session.pending]);

  const leave = () => {
    entering = null;
    followed = null;
    router.replace(session.signedIn ? "/" : "/sign-in");
  };

  if (!server)
    return (
      <AuthScaffold
        title={t(httpHost ? "mobile.auth.server.title" : "mobile.auth.connect.notALink")}
        subtitle={httpHost ? t("mobile.auth.server.needsHttps", { host: httpHost }) : undefined}
        onBack={leave}
      >
        <Button variant="primary" wide label={t("mobile.common.back")} onPress={leave} />
      </AuthScaffold>
    );

  const target = check?.server ?? server;
  const host = serverHost(target);
  // Every other server stays signed in (ADR 0154); a token replaces only whoever is in on this one.
  const signedInThere = signedInServers().includes(placeOn(target, placeKey(), signedInServers()));
  const plan = connectPlan(serverUrl(), { server: target, token }, signedInThere);

  const enter = async (to: string) => {
    followed = null;
    entering = { link: address, to };
    setBusy(true);
    await connectToServer({ server: to });
    setHeading(to);
  };

  const confirm = async () => {
    if (!check?.ok) return;
    if (!token) return enter(check.server);
    setBusy(true);
    followed = token;
    if (await connectToServer({ server: check.server, token })) return setSigningIn(true);
    followed = null;
    haptics.warning();
    setBusy(false);
    setRefused(true);
  };

  const problem = check && !check.ok ? t(problemText(check.problem, target), { host }) : null;
  // The token was refused, or its session never arrived: on to signing in with the email.
  const stuck = refused || slow;
  return (
    <AuthScaffold
      // The question is the title; the address in ink under it, one line (a long host is cut in the middle).
      title={t(token ? "mobile.auth.connect.titleSignIn" : "mobile.auth.connect.title")}
      subtitle={host}
      subtitleStrong
      skyHost={host}
      onBack={leave}
      agentMode={!check || busy || signingIn || heading ? "run" : "idle"}
    >
      {plan.signOut && !stuck && !busy && !signingIn && !heading ? (
        <Text tone="muted" variant="footnote" style={CENTER}>
          {t("mobile.auth.connect.leave")}
        </Text>
      ) : null}
      {stuck || problem ? (
        <Text tone="danger" variant="small" style={CENTER}>
          {refused
            ? t(signedInThere ? "mobile.auth.connect.tokenFailedStill" : "mobile.auth.connect.tokenFailed")
            : slow
              ? t("mobile.auth.connect.signInSlow")
              : problem}
        </Text>
      ) : null}
      {stuck ? (
        <Button
          variant="primary"
          wide
          label={t("mobile.common.continue")}
          loading={busy}
          onPress={() => void enter(target)}
        />
      ) : problem ? (
        <Button variant="primary" wide label={t("mobile.common.retry")} onPress={() => setAttempt((a) => a + 1)} />
      ) : (
        <Button
          variant="primary"
          wide
          label={check ? t("mobile.auth.connect.confirm") : t("mobile.auth.connect.checking")}
          loading={!check || busy || signingIn || heading !== null}
          onPress={() => void confirm()}
        />
      )}
      {/* "Agora não" as a quiet line under the one button, never a second button of the same weight. */}
      {stuck ? null : <Quiet label={t("mobile.auth.connect.notNow")} onPress={leave} />}
    </AuthScaffold>
  );
}
