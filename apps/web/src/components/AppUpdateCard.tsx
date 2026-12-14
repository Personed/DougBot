import { Button, codeAndBold, DougSide } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { type AppUpdateStore, appDownloadUrl, appUpdate, progressOf, useAppUpdate } from "@/lib/app-update";

/**
 * The desktop app's new version, at the corner where toasts land (`lib/app-update.ts`): the Doug rises over the card's
 * edge and looks at its button, the version, what it brings, and "Atualizar agora", which downloads it here with its
 * progress and reopens the app on it. "Depois" puts it away for a day.
 */
export function AppUpdateCard({ store = appUpdate }: { store?: AppUpdateStore }) {
  const { t } = useTranslation();
  const card = useAppUpdate(store);
  if (!card) return null;
  const { stage } = card;
  const busy = stage.kind === "downloading" || stage.kind === "reopening";
  const installFailed = stage.kind === "failed" && !stage.offline;
  const progress = stage.kind === "downloading" ? progressOf(stage.got, stage.total) : null;
  /** How full the meter is, when that is known: the percent, or all of it while the app reopens. */
  const known = stage.kind === "reopening" ? 100 : (progress?.percent ?? null);
  const progressText =
    stage.kind === "reopening"
      ? t("common.appUpdateReopening")
      : progress?.percent !== null && progress?.percent !== undefined
        ? t("common.appUpdateProgress", { percent: progress.percent })
        : t("common.appUpdateProgressSize", { size: progress?.size ?? 0 });
  return (
    <section
      className="ac-toast ac-appup"
      data-stage={stage.kind}
      role="status"
      aria-labelledby="ac-appup-title"
      aria-busy={busy || undefined}
    >
      <span className="ac-appup__doug" aria-hidden="true">
        <DougSide />
      </span>
      <div className="ac-appup__body">
        <div className="ac-appup__head">
          <b className="ac-toast__title ac-appup__title" id="ac-appup-title">
            {t("common.appUpdateTitle", { version: card.version })}
          </b>
          <span className="ac-appup__line">
            {stage.kind === "failed"
              ? t(stage.offline ? "common.appUpdateFailed" : "common.appUpdateInstallFailed")
              : t("common.appUpdateBody")}
          </span>
        </div>
        {card.notes.length > 0 && stage.kind !== "failed" && (
          <div className="ac-update__news">
            <span className="ac-eyebrow">{t("common.updateNews")}</span>
            <ul className="ac-update__notes">
              {card.notes.map((note) => (
                <li key={note}>{codeAndBold(note)}</li>
              ))}
            </ul>
          </div>
        )}
        {busy ? (
          <div className="ac-appup__progress">
            <div
              className="ac-appup__meter"
              role="progressbar"
              aria-label={progressText}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={known ?? undefined}
              data-known={known ?? undefined}
            >
              <span className="ac-appup__fill" style={known === null ? undefined : { inlineSize: `${known}%` }} />
            </div>
            <small className="ac-appup__step">{progressText}</small>
          </div>
        ) : (
          <div className="ac-acts">
            {/* The install failed with the internet fine: trying again in the app fails the same way where its updater is
                broken, so the site's installer, which works whatever the app does, takes the button's place. */}
            {installFailed ? (
              <Button asChild size="sm" variant="primary">
                <a href={appDownloadUrl()} target="_blank" rel="noopener noreferrer">
                  {t("common.appUpdateDownload")}
                </a>
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={() => void store.install()}>
                {stage.kind === "failed" ? t("common.retry") : t("common.appUpdateNow")}
              </Button>
            )}
            <Button size="sm" onClick={() => store.later()}>
              {t("common.updateLater")}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
