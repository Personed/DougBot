import { type Credential, useApi } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, ProviderLogo } from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";

export type OAuthProvider = "chatgpt" | "github";

interface ActiveFlow {
  provider: OAuthProvider;
  sessionId: string;
  userCode: string;
  verificationUri: string;
  interval: number;
}

const PROVIDER_META: Record<OAuthProvider, { label: string; logo: string }> = {
  chatgpt: { label: "ChatGPT (OAuth)", logo: "chatgpt" },
  github: { label: "GitHub (OAuth)", logo: "github" },
};

/**
 * One-click OAuth Device Flow sign-in for ChatGPT and GitHub AI credentials.
 * Tokens are exchanged and sealed server-side and never returned to the browser.
 */
export function OAuthAiLogin({
  orgId,
  disabled,
  providers = ["chatgpt", "github"],
  onConnected,
}: {
  orgId: string;
  disabled?: boolean;
  providers?: readonly OAuthProvider[];
  onConnected?: (credential: Credential) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const [starting, setStarting] = useState<OAuthProvider | null>(null);
  const [flow, setFlow] = useState<ActiveFlow | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onConnectedRef = useRef(onConnected);

  useEffect(() => {
    onConnectedRef.current = onConnected;
  }, [onConnected]);

  useEffect(() => {
    if (!flow) return;
    let canceled = false;
    let delayMs = Math.max(3, flow.interval) * 1000;

    const poll = async () => {
      try {
        const res = await api.agents.pollOAuthCredential(orgId, flow.provider, {
          sessionId: flow.sessionId,
        });
        if (canceled) return;
        if (res.status === "connected") {
          setFlow(null);
          setError(null);
          await qc.invalidateQueries({ queryKey: ["credentials", orgId] });
          await qc.invalidateQueries({ queryKey: ["aiStatus", orgId] });
          if (onConnectedRef.current) {
            if (!res.credential) throw new Error("Connected OAuth response did not include a credential");
            await onConnectedRef.current(res.credential);
          } else {
            toast.show(t("oauthAi.connected", { provider: PROVIDER_META[flow.provider].label }));
          }
          return;
        }
        if (res.status === "expired") {
          setFlow(null);
          setError(t("oauthAi.expired"));
          return;
        }
        if (res.status === "denied") {
          setFlow(null);
          setError(t("oauthAi.denied"));
          return;
        }
        if (res.status === "slow_down") {
          delayMs += 3000;
        }
      } catch (err) {
        if (canceled) return;
        setFlow(null);
        setError(errorText(t, err));
        return;
      }
      if (!canceled) {
        timerRef.current = setTimeout(poll, delayMs);
      }
    };

    timerRef.current = setTimeout(poll, delayMs);
    return () => {
      canceled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [api, flow, orgId, qc, t, toast]);

  async function start(provider: OAuthProvider) {
    setError(null);
    setCopied(false);
    setStarting(provider);
    try {
      const res = await api.agents.startOAuthCredential(orgId, provider);
      setFlow({
        provider,
        sessionId: res.sessionId,
        userCode: res.userCode,
        verificationUri: res.verificationUri,
        interval: res.interval,
      });
    } catch (err) {
      setError(errorText(t, err));
    } finally {
      setStarting(null);
    }
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="oauth-ai">
      <div className="oauth-ai__row">
        <span className="small muted">{t("oauthAi.connectLabel")}</span>
        {providers.map((provider) => (
          <Button
            key={provider}
            size="sm"
            disabled={disabled || starting !== null}
            loading={starting === provider}
            onClick={() => start(provider)}
          >
            <ProviderLogo id={PROVIDER_META[provider].logo} size="xs" />
            {PROVIDER_META[provider].label}
          </Button>
        ))}
      </div>
      {flow && (
        <div className="oauth-ai__box" role="status" aria-live="polite">
          <div className="oauth-ai__head">
            <strong>{PROVIDER_META[flow.provider].label}</strong>
            <Button size="sm" variant="ghost" onClick={() => setFlow(null)}>
              {t("oauthAi.cancel")}
            </Button>
          </div>
          <p className="small muted">{t("oauthAi.instructions")}</p>
          <div className="oauth-ai__code-row">
            <code className="oauth-ai__code">{flow.userCode}</code>
            <Button size="sm" onClick={() => copyCode(flow.userCode)}>
              {copied ? t("oauthAi.copied") : t("oauthAi.copyCode")}
            </Button>
            <a
              className="ac-btn ac-btn-primary ac-btn--sm"
              href={flow.verificationUri}
              target="_blank"
              rel="noreferrer"
            >
              {t("oauthAi.authorize")}
            </a>
          </div>
        </div>
      )}
      {error && <p className="small ac-error">{error}</p>}
    </div>
  );
}
