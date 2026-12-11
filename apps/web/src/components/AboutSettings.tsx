import { instanceQuery } from "@talos/client";
import { FIRECRAWL_SOURCE_URL, LICENSE_URL, PUBLIC_SOURCE_URL } from "@talos/client/lib/about";
import { shownAddress } from "@talos/client/lib/sites";
import { DOCS_SITE } from "@talos/i18n/docs";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { LoadingLine } from "@/components/Loading";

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
 * requires. Shown to everyone on every self-hosted server, with no setting that hides it (`showsAbout`). A quiet
 * footnote, not a card (the owner, 2026-11-27: it drew too much attention): every part and link still there.
 */
export function AboutSection() {
  const { t } = useTranslation();
  const instance = useQuery(instanceQuery(useApi()));
  // Before the server answers there is no address to show: the public repository's is by invitation.
  const source = instance.data ? (instance.data.sourceUrl ?? PUBLIC_SOURCE_URL) : null;
  return (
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
  );
}
