import type { AiLimit } from "@talos/client";
import { useAiLimits, useChooseBackup } from "@talos/client";
import {
  aiLimitAccount,
  aiLimitWhen,
  aiLimitWords,
  backupWay,
  changeAiAgent,
  shownAiLimits,
} from "@talos/client/lib/ai-limits";
import { errorText } from "@talos/client/lib/errors";
import { Button, Dialog, DialogBody, ProviderLogo, useNow } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChangeAiDialogHost } from "@/components/ai/ChangeAiDialogHost";
import { useConnectAi } from "@/components/ConnectAi";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useMatchMedia } from "@/hooks/useMatchMedia";
import { STORAGE_KEYS, storage, storedStrings } from "@/lib/storage";
import { useToast } from "@/lib/toast";

/**
 * "Sua conta chegou ao limite" (ADR doug-0003, addendum 2026-11-27): at the top of the work area, beside the other
 * notices, while an AI account of the person's is at its plan's limit with agents stopped on it and nothing standing in.
 * Its two ways out: "Trocar a IA" (one agent's change opens right here, over the page; several go to the Painel de IA) and the backup ("Usar … como
 * backup" in one click when the person has an account that could be, else Connect an AI). Closing hides that episode
 * only; it goes by itself when the account has room again.
 */
export function AiLimitNotices() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const limits = useAiLimits(org.id);
  // Its reset passes while it shows: gone that minute, before the list reads again.
  const now = useNow(limits.data?.alerts.length ? 30_000 : false);
  const [dismissed, setDismissed] = useState(() => storedStrings(STORAGE_KEYS.aiLimitsDismissed));
  // Forget the closed ones that ended: the list holds only live episodes.
  const live = (limits.data?.alerts ?? []).map((a) => a.id).join(",");
  useEffect(() => {
    if (!limits.data) return;
    const ids = new Set(live ? live.split(",") : []);
    setDismissed((d) => {
      const kept = d.filter((id) => ids.has(id));
      if (kept.length === d.length) return d;
      storage.set(STORAGE_KEYS.aiLimitsDismissed, JSON.stringify(kept));
      return kept;
    });
  }, [limits.data, live]);
  const shown = shownAiLimits(limits.data?.alerts, dismissed, now);
  if (shown.length === 0) return null;
  const dismiss = (a: AiLimit) => {
    const next = [...dismissed, a.id];
    storage.set(STORAGE_KEYS.aiLimitsDismissed, JSON.stringify(next));
    setDismissed(next);
  };
  return (
    <section className="outages" aria-label={t("aiLimit.region")} data-count={shown.length}>
      {shown.map((a) => (
        <AiLimitNotice key={a.id} alert={a} now={now} onDismiss={() => dismiss(a)} />
      ))}
    </section>
  );
}

function AiLimitNotice({ alert: a, now, onDismiss }: { alert: AiLimit; now: number; onDismiss: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const connect = useConnectAi();
  const toast = useToast();
  const use = useChooseBackup(org.id);
  const words = aiLimitWords(t, i18n.language, a, new Date(now));
  const way = backupWay(a);
  const agentId = changeAiAgent(a);
  const dir = useDirectory(org.id);
  const agent = agentId ? dir.agentById.get(agentId) : undefined;
  const [changing, setChanging] = useState(false);
  const [details, setDetails] = useState(false);
  const compact = useMatchMedia("(max-width: 760px)");
  const activeUntil = a.until && Date.parse(a.until) > now ? a.until : null;
  const stopped =
    a.agents.length === 1 && a.agents[0]
      ? t("ux.aiPausedAgent", { agent: a.agents[0].name })
      : t("ux.aiPaused", { count: a.agents.length });
  const summary = activeUntil
    ? t("ux.aiPausedUntil", {
        status: stopped,
        when: aiLimitWhen(i18n.language, activeUntil, new Date(now)),
      })
    : stopped;
  const useBackup = () => {
    if (!a.backup) return;
    const account = aiLimitAccount(a.backup);
    use.mutate(
      { accountId: a.accountId, backupId: a.backup.accountId },
      {
        onSuccess: () => toast.show(t("aiLimit.backupSet", { account }), "success"),
        onError: (e) => toast.show(errorText(t, e), "error"),
      },
    );
  };
  const actions = (
    <>
      {agent ? (
        <Button
          size="sm"
          variant={way ? "default" : "primary"}
          onClick={() => {
            setDetails(false);
            setChanging(true);
          }}
        >
          {t("aiLimit.change")}
        </Button>
      ) : (
        <Button asChild size="sm" variant={way ? "default" : "primary"}>
          <Link to="/org/$orgId/ai" params={{ orgId: org.id }} search={{ account: a.accountId }}>
            {t("aiLimit.change")}
          </Link>
        </Button>
      )}
      {way === "use" && a.backup && (
        <Button size="sm" variant="primary" loading={use.isPending} onClick={useBackup}>
          {t("aiLimit.useBackup", { account: aiLimitAccount(a.backup) })}
        </Button>
      )}
      {way === "add" &&
        (connect ? (
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              setDetails(false);
              connect.open({});
            }}
          >
            {t("aiLimit.addBackup")}
          </Button>
        ) : (
          <Button asChild size="sm" variant="primary">
            <Link to="/org/$orgId/settings/$section" params={{ orgId: org.id, section: "usage" }}>
              {t("aiLimit.addBackup")}
            </Link>
          </Button>
        ))}
    </>
  );
  return (
    <div className="outage ai-limit" role="status">
      <ProviderLogo id={a.provider ?? a.kind} size="sm" />
      <span className="outage__text">
        <b>{compact ? summary : words.title}</b>
        {!compact && <span>{words.sub}</span>}
      </span>
      <span className="outage__acts">
        {compact ? (
          <Button size="sm" onClick={() => setDetails(true)}>
            {t("ux.aiResolve")}
          </Button>
        ) : (
          actions
        )}
      </span>
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        icon="close"
        className="outage__close"
        aria-label={t("aiLimit.dismiss")}
        onClick={onDismiss}
      />
      {compact && details && (
        <Dialog open={details} onOpenChange={setDetails} title={words.title} closeLabel={t("common.close")}>
          <DialogBody>
            <p>{words.sub}</p>
            {activeUntil && (
              <time dateTime={activeUntil} className="small muted">
                {new Intl.DateTimeFormat(i18n.language, {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: "UTC",
                  timeZoneName: "short",
                }).format(new Date(activeUntil))}
              </time>
            )}
            <div className="ac-acts">{actions}</div>
            <Button asChild variant="link">
              <Link
                to="/org/$orgId/ai"
                params={{ orgId: org.id }}
                search={{ account: a.accountId }}
                onClick={() => setDetails(false)}
              >
                {t("ux.aiAccountDetails")}
              </Link>
            </Button>
          </DialogBody>
        </Dialog>
      )}
      {changing && agent && <ChangeAiDialogHost agent={agent} onClose={() => setChanging(false)} />}
    </div>
  );
}
