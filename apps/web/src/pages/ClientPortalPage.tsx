import { Button, Logo } from "@talos/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { portalActions, portalFiles, readPortal } from "./client-portal/api";
import { ClientPortalApp } from "./client-portal/ClientPortalApp";
import type { ClientPortalData } from "./client-portal/types";
import { clientLocale, WORDS } from "./client-portal/words";
import "./client-portal/client-portal.css";

/**
 * The client's page of the installation's approval portal (docs/adr/doug-0031-embedded-approval-portal.md, in the
 * team portal's structure since docs/adr/doug-0105-client-portal-loop.md): no account, the link's token the whole of
 * the access. It reads `/p/api/<token>` and never touches the app's signed-in API; it reads itself again every minute
 * while it is in view, and when the client comes back to it.
 */
export function ClientPortalPage({ token }: { token: string }) {
  const locale = useMemo(clientLocale, []);
  const w = WORDS[locale];
  const [phase, setPhase] = useState<"loading" | "ready" | "missing" | "failed">("loading");
  const [data, setData] = useState<ClientPortalData | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const loaded = useRef(false);

  const load = useCallback(async () => {
    try {
      const read = await readPortal(token);
      if (read === "missing") return setPhase("missing");
      setData(read);
      setNow(Date.now());
      loaded.current = true;
      setPhase("ready");
    } catch {
      // A page already open keeps what it shows; only a first read that fails says so.
      if (!loaded.current) setPhase("failed");
    }
  }, [token]);

  useEffect(() => {
    document.documentElement.lang = locale;
    void load();
  }, [load, locale]);
  useEffect(() => {
    const again = () => document.visibilityState === "visible" && void load();
    const timer = setInterval(again, 60_000);
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [load]);
  useEffect(() => {
    if (data) document.title = `${w.approvals} · ${data.client.name}`;
  }, [data, w]);

  const actions = useMemo(() => portalActions(token, load), [token, load]);
  const files = useMemo(() => (data ? portalFiles(token, data) : null), [token, data]);

  if (phase !== "ready" || !data || !files) {
    return (
      <main className="cp-message">
        <Logo size={28} />
        {phase === "loading" && <p className="cp-quiet">{w.loading}</p>}
        {phase === "missing" && (
          <>
            <h1 className="cp-title">{w.missingTitle}</h1>
            <p className="cp-quiet">{w.missingText}</p>
          </>
        )}
        {phase === "failed" && (
          <>
            <h1 className="cp-title">{w.failedTitle}</h1>
            <p className="cp-quiet">{w.failedText}</p>
            <Button variant="primary" onClick={() => void load()}>
              {w.retry}
            </Button>
          </>
        )}
      </main>
    );
  }
  return <ClientPortalApp data={data} files={files} actions={actions} w={w} locale={locale} now={now} />;
}
