import { useGrantJevCourtesy, useJevCourtesy } from "@talos/client";
import { errorCode, errorText } from "@talos/client/lib/errors";
import { formatFullDate } from "@talos/client/lib/format";
import { courtesyAskOf } from "@talos/client/lib/jev-courtesy";
import { Alert, Button, Card, EmptyState, Locked, ProviderLogo } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { CenteredLayout } from "@/components/AuthLayout";
import { LoadingLine } from "@/components/Loading";
import "@/components/ai-apps.css";

/**
 * `/jev-cortesia` on TALOS's own site (docs/adr/doug-0105-jev-courtesy-relay.md): a self-hosted server's owner,
 * signed in with a TALOS account, starts that account's one courtesy week of Jev for the server that sent them, or
 * hands the running week to it. The browser then goes back to that server, which keeps the week.
 */
export function JevCourtesyPage({ search }: { search: Record<string, unknown> }) {
  const { t, i18n } = useTranslation();
  const ask = courtesyAskOf(search);
  const courtesy = useJevCourtesy();
  const grant = useGrantJevCourtesy();
  const [leaving, setLeaving] = useState(false);
  const date = (iso: string) => formatFullDate(i18n.language, iso);

  const state = (icon: "block" | "waiting", title: string, text?: string) => (
    <Card padded as="div" className="consent">
      <EmptyState
        className="consent__state"
        icon={icon}
        title={title}
        actions={
          <Link to="/" className="ac-link small">
            {t("apps.consent.goHome")}
          </Link>
        }
      >
        {text}
      </EmptyState>
    </Card>
  );

  let body: React.ReactNode;
  if (!ask) body = state("block", t("jev.consent.invalid"));
  else if (courtesy.isPending) {
    body = (
      <Card padded as="div" className="consent" aria-busy="true">
        <LoadingLine width={260} />
        <LoadingLine width={200} />
      </Card>
    );
  } else if (!courtesy.data) body = state("block", t("jev.consent.unavailable"));
  else if (courtesy.data.trial?.ended) {
    body = state("waiting", t("jev.consent.ended", { date: date(courtesy.data.trial.endsAt) }));
  } else {
    const running = courtesy.data.trial;
    const failed = grant.error
      ? errorCode(grant.error) === "email_not_verified"
        ? t("jev.consent.unverified")
        : errorCode(grant.error) === "jev_trial_ended"
          ? t("jev.consent.ended", { date: date(running?.endsAt ?? new Date().toISOString()) })
          : errorText(t, grant.error)
      : null;
    body = (
      <Card padded as="div" className="consent">
        <Locked when={grant.isPending || leaving}>
          <div className="consent__app">
            <ProviderLogo id="typesafe" />
            <span className="list-col">
              <h1 className="consent__title">{t("jev.consent.title")}</h1>
              <span className="small muted">{t("jev.consent.for", { origin: ask.origin })}</span>
            </span>
          </div>
          <p>{t("jev.consent.text")}</p>
          <p className="small muted">{t("jev.consent.privacy")}</p>
          {running && <p className="small">{t("jev.consent.running", { date: date(running.endsAt) })}</p>}
          {failed && <Alert>{failed}</Alert>}
          <div className="consent__actions">
            <Button
              variant="primary"
              loading={grant.isPending || leaving}
              onClick={() =>
                grant.mutate(ask.input, {
                  onSuccess: ({ redirect }) => {
                    setLeaving(true);
                    window.location.assign(redirect);
                  },
                })
              }
            >
              {t(running ? "jev.consent.useHere" : "jev.consent.confirm")}
            </Button>
          </div>
        </Locked>
      </Card>
    );
  }
  return (
    <CenteredLayout narrow>
      <div className="consent-page">{body}</div>
    </CenteredLayout>
  );
}
