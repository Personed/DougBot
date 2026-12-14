import { instanceQuery } from "@talos/client";
import { FIRECRAWL_SOURCE_URL, LICENSE_URL, PUBLIC_SOURCE_URL } from "@talos/client/lib/about";
import { shownAddress } from "@talos/client/lib/sites";
import { DOCS_SITE } from "@talos/i18n/docs";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { UpdatesPanel, useUpdatesWords } from "@/components/updates/UpdatesPanel";
import "./about-changelog.css";
import { CHANGELOG, changesByDay, changeWords, dayMark } from "@talos/client/lib/changelog";
import { Button, Card, CardHeader, Icon, type IconName } from "@talos/ui";

/** How many recent release notes are shown inline before toggling the full history. */
export const ABOUT_CHANGELOG_INITIAL = 5;

/** An outside page in a new tab, in the house link style. */
function Out({ href, children }: { href: string; children?: ReactNode }) {
  return (
    <a className="ac-link" href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/**
 * Configurações › Sobre: AGPL-3.0's Appropriate Legal Notices and the attribution the 7(b) term in NOTICE
 * requires, followed by the curated update history from `CHANGELOG`. Shown to everyone on every self-hosted
 * server, with no setting that hides it (`showsAbout`).
 */
export function AboutSection() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const instance = useQuery(instanceQuery(useApi()));
  const updatesWords = useUpdatesWords();
  const [showAll, setShowAll] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  // Before the server answers there is no address to show: the public repository's is by invitation.
  const source = instance.data ? (instance.data.sourceUrl ?? PUBLIC_SOURCE_URL) : null;
  const visibleEntries = showAll ? CHANGELOG : CHANGELOG.slice(0, ABOUT_CHANGELOG_INITIAL);
  const days = changesByDay(visibleEntries);
  const hasMore = CHANGELOG.length > ABOUT_CHANGELOG_INITIAL;

  return (
    <div className="about-section">
      <section className="about-foot" aria-label={t("settings.section.about")}>
        <p>
          <Trans i18nKey="settings.about.basedOn" components={{ site: <Out href={DOCS_SITE} /> }} /> ·{" "}
          {t("settings.about.version")}{" "}
          {instance.data ? <span className="ac-num">{instance.data.version}</span> : <LoadingLine width={48} />} ·{" "}
          {t("settings.about.source")}:{" "}
          {source ? <Out href={source}>{shownAddress(source)}</Out> : <LoadingLine width={120} />}
        </p>
        <p>
          <Trans i18nKey="settings.about.license" components={{ license: <Out href={LICENSE_URL} /> }} />{" "}
          {t("settings.about.copyright")}
        </p>
        {instance.data?.firecrawlLocal && (
          <p>
            <Trans i18nKey="settings.about.firecrawlLocal" components={{ repo: <Out href={FIRECRAWL_SOURCE_URL} /> }} />
          </p>
        )}
      </section>

      {CHANGELOG.length > 0 && (
        <Card aria-labelledby="about-history-title">
          <CardHeader
            id="about-history-title"
            icon="news"
            title={t("settings.about.historyTitle")}
            action={
              <Button size="sm" variant="ghost" icon="news" onClick={() => setPanelOpen(true)}>
                {t("settings.about.historyOpenPanel")}
              </Button>
            }
          />
          <div className="about-history__days">
            {days.map((day) => (
              <section key={day.date} className="about-history__day">
                <h4 className="about-history__date">{dayMark(day.date, i18n.language)}</h4>
                <ul className="about-history__list">
                  {day.entries.map((entry) => {
                    const words = changeWords(entry, i18n.language);
                    return (
                      <li key={entry.id} className="about-history__row">
                        <div className="about-history__line">
                          <h5 className="about-history__title">
                            <Icon name={entry.icon as IconName} size={16} inline />
                            {words.title}
                          </h5>
                          <span className="about-history__kind" data-kind={entry.kind}>
                            {updatesWords.kinds[entry.kind]}
                          </span>
                        </div>
                        <p className="about-history__body">{words.body}</p>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
          {hasMore && (
            <div className="about-history__foot">
              <Button size="sm" variant="ghost" onClick={() => setShowAll((prev) => !prev)}>
                {showAll
                  ? t("settings.about.historyShowLess")
                  : t("settings.about.historyShowAll", { count: CHANGELOG.length })}
              </Button>
            </div>
          )}
        </Card>
      )}

      {panelOpen && <UpdatesPanel orgId={org.id} onClose={() => setPanelOpen(false)} />}
    </div>
  );
}
