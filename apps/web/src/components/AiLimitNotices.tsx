import type { AiLimit } from "@talos/client";
import { useAiLimits, useChooseBackup } from "@talos/client";
import { aiLimitAccount, aiLimitWords, backupWay, changeAiAgent, shownAiLimits } from "@talos/client/lib/ai-limits";
import { errorText } from "@talos/client/lib/errors";
import { Button, ProviderLogo, useNow } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChangeAiDialog } from "@/components/ai/ChangeAiDialog";
import { useConnectAi } from "@/components/ConnectAi";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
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
  return (
    <div className="outage ai-limit" role="status">
      <ProviderLogo id={a.provider ?? a.kind} size="sm" />
      <span className="outage__text">
        <b>{words.title}</b>
        <span>{words.sub}</span>
      </span>
      <span className="outage__acts">
        {agent ? (
          <Button size="sm" variant={way ? "default" : "primary"} onClick={() => setChanging(true)}>
            {t("aiLimit.change")}
          </Button>
        ) : (
          <Button asChild size="sm" variant={way ? "default" : "primary"}>
            <Link to="/org/$orgId/ai" params={{ orgId: org.id }}>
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
            <Button size="sm" variant="primary" onClick={() => connect.open({})}>
              {t("aiLimit.addBackup")}
            </Button>
          ) : (
            <Button asChild size="sm" variant="primary">
              <Link to="/org/$orgId/settings/$section" params={{ orgId: org.id, section: "usage" }}>
                {t("aiLimit.addBackup")}
              </Link>
            </Button>
          ))}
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
      {changing && agent && <ChangeAiDialog agent={agent} onClose={() => setChanging(false)} />}
    </div>
  );
}
