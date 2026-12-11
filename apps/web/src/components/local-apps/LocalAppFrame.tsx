import type { LocalAppDocument } from "@talos/client";
import { useApi } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { LOCAL_APP_FRAME_SANDBOX, localAppPage, parseLocalAppMessage } from "@talos/client/lib/local-app-page";
import { Spinner } from "@talos/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePageUrl } from "@/components/artifacts/HtmlFrame";
import { useDarkTheme } from "@/lib/grow";
import { useLocalAppsWords } from "./words";

function randomToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tok_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`;
}

/**
 * Sandboxed opaque-origin iframe host + authenticated `postMessage` RPC bridge for a Mini-App document.
 * Adapted from OpenMausBot (`src/components/published-apps/LocalAppView.tsx`, Apache-2.0).
 */
export function LocalAppFrame({
  orgId,
  appId,
  title,
  doc,
  className,
}: {
  orgId: string;
  appId: string;
  title: string;
  doc: LocalAppDocument;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const dark = useDarkTheme();
  const w = useLocalAppsWords();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const engagedAtRef = useRef(0);
  const [ready, setReady] = useState(false);
  const initialThemeRef = useRef<"light" | "dark">(dark ? "dark" : "light");

  const token = useMemo(() => randomToken(), []);
  const page = useMemo(
    () =>
      localAppPage(doc.html, {
        appId,
        theme: initialThemeRef.current,
        locale: i18n.language,
        token,
        can: doc.can,
      }),
    [doc.html, doc.can, appId, i18n.language, token],
  );

  const { url, failed } = usePageUrl(page, ready);

  // Reset ready flag when the rendered HTML changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset readiness on every new document page
  useEffect(() => {
    setReady(false);
  }, [page]);

  // Forward live theme updates without reloading the iframe state.
  useEffect(() => {
    if (!ready) return;
    try {
      frameRef.current?.contentWindow?.postMessage(
        {
          talosAppHost: 1,
          token,
          type: "theme",
          theme: dark ? "dark" : "light",
        },
        "*",
      );
    } catch {
      // Ignore postMessage failure if the frame is unmounting.
    }
  }, [dark, ready, token]);

  useEffect(() => {
    let alive = true;
    const onMessage = (ev: MessageEvent) => {
      const targetWin = frameRef.current?.contentWindow;
      if (!targetWin || ev.source !== targetWin) return;
      const msg = parseLocalAppMessage(ev.data, token);
      if (!msg) return;

      if (msg.type === "ready") {
        setReady(true);
        return;
      }
      if (msg.type === "engaged") {
        engagedAtRef.current = Date.now();
        return;
      }

      if (msg.type === "rpc") {
        const engaged = msg.engaged || Date.now() - engagedAtRef.current < 10_000;
        void api.localApps
          .rpc(orgId, appId, {
            method: msg.method,
            params: msg.params,
            engaged,
          })
          .then(
            (res) => {
              if (!alive) return;
              const payload = res.ok
                ? { talosAppHost: 1, token, type: "rpc:res", id: msg.id, ok: true, result: res.result }
                : { talosAppHost: 1, token, type: "rpc:res", id: msg.id, ok: false, error: res.error };
              try {
                frameRef.current?.contentWindow?.postMessage(payload, "*");
              } catch {
                // Frame torn down before reply arrived.
              }
            },
            (err) => {
              if (!alive) return;
              // The app's page may show it: the request's failure in the person's words.
              const message = errorText(t, err);
              try {
                frameRef.current?.contentWindow?.postMessage(
                  {
                    talosAppHost: 1,
                    token,
                    type: "rpc:res",
                    id: msg.id,
                    ok: false,
                    error: { code: "rpc_error", message },
                  },
                  "*",
                );
              } catch {
                // Frame torn down before error reply arrived.
              }
            },
          );
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      alive = false;
      window.removeEventListener("message", onMessage);
    };
  }, [api, orgId, appId, token, t]);

  if (failed) {
    return (
      <div className="la-frame__state">
        <p>{w.frame.failed}</p>
      </div>
    );
  }

  if (!url) {
    return (
      <div className="la-frame__state" aria-busy="true">
        <Spinner />
        <span>{w.frame.loading}</span>
      </div>
    );
  }

  return (
    <iframe
      ref={frameRef}
      className={className ?? "la-frame"}
      src={url}
      title={title}
      sandbox={LOCAL_APP_FRAME_SANDBOX}
      referrerPolicy="no-referrer"
    />
  );
}
