import { DOCS_SITE, MAUSBOT_SITE } from "@talos/i18n/docs";
import { Button, Logo, ProviderLogo } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { LanguageSelect } from "@/components/LanguageSelect";
import { useMarketplaceWords } from "@/components/marketplace/words";
import { GITHUB_URL, SUPPORT_EMAIL } from "./landing/catalog";
import "./shared-item-frame.css";

export function LandingFoot({ marketplace: showMarketplace = false }: { marketplace?: boolean }) {
  const { t, i18n } = useTranslation();
  const marketplace = useMarketplaceWords();
  const inPt = i18n.language?.toLowerCase().startsWith("pt");
  return (
    <footer className="cl-foot">
      <span className="cl-foot__brand">
        <Logo size={20} />
        <span>{t("companies.landing.foot.line")}</span>
      </span>
      <span className="cl-foot__links">
        <span className="cl-foot__lang">
          <LanguageSelect signedIn={false} align="end" />
        </span>
        <a className="ac-link" href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
          GitHub
        </a>
        {showMarketplace && (
          <Link className="ac-link" to="/marketplace">
            {marketplace.explore.open}
          </Link>
        )}
        <Link className="ac-link" to="/docs">
          {t("companies.landing.foot.docs")}
        </Link>
        <Link className="ac-link" to="/download">
          {t("companies.landing.foot.download")}
        </Link>
        <a className="ac-link" href={`mailto:${SUPPORT_EMAIL}`}>
          {t("companies.landing.foot.support")}
        </a>
        <Link className="ac-link" to={inPt ? "/termos" : "/terms"}>
          {t("companies.page.terms")}
        </Link>
        <Link className="ac-link" to={inPt ? "/privacidade" : "/privacy"}>
          {t("companies.page.privacy")}
        </Link>
        <Link className="ac-link cl-foot__signin" to="/login">
          {t("companies.landing.nav.signIn")}
        </Link>
      </span>
      <p className="cl-foot__credits">
        {t("companies.landing.foot.credits")}{" "}
        <a className="ac-link" href={DOCS_SITE} target="_blank" rel="noopener noreferrer">
          agentes.chat
        </a>
        {" · "}
        <a className="ac-link" href={MAUSBOT_SITE} target="_blank" rel="noopener noreferrer">
          MausBot
        </a>
      </p>
    </footer>
  );
}

/**
 * The floating glass bar: the logo, the sections, the language, the code on GitHub, sign in and the list. On another
 * page of the site (`away`) the sections and the list are the landing's own anchors, and a server with no landing
 * (`sections: false`) shows none of them.
 */
export function LandingBar({
  away = false,
  sections = true,
  signIn = true,
  marketplace: showMarketplace = false,
}: {
  away?: boolean;
  sections?: boolean;
  /** Someone signed in sees no "Entrar". */
  signIn?: boolean;
  /** The Marketplace's grid, for someone signed in (docs/adr/doug-0114, addendum 2026-12-11). */
  marketplace?: boolean;
}) {
  const { t } = useTranslation();
  const marketplace = useMarketplaceWords();
  const at = (id: string) => (away ? `/#${id}` : `#${id}`);
  return (
    <header className="cl-bar">
      <div className="cl-bar__in cl-glass">
        <Link to="/" className="cl-bar__logo" aria-label={t("companies.landing.home")}>
          <Logo size={24} />
        </Link>
        {sections && (
          <nav className="cl-bar__nav" aria-label={t("companies.landing.navLabel")}>
            <a href={at("telas")}>{t("companies.landing.nav.screens")}</a>
            <a href={at("time")}>{t("companies.landing.nav.team")}</a>
            <a href={at("conexoes")}>{t("companies.landing.nav.connections")}</a>
            <a href={at("instalar")}>{t("companies.landing.nav.install")}</a>
          </nav>
        )}
        <span className="cl-bar__end">
          <span className="cl-bar__lang">
            <LanguageSelect signedIn={false} align="end" />
          </span>
          {showMarketplace && (
            <Button asChild size="sm" variant="ghost" className="cl-bar__market">
              <Link to="/marketplace">{marketplace.explore.open}</Link>
            </Button>
          )}
          <Button asChild size="sm" variant="ghost" className="cl-bar__gh">
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" aria-label={t("companies.landing.github")}>
              <ProviderLogo id="github" size="xs" />
              <span className="cl-bar__gh-name">GitHub</span>
            </a>
          </Button>
          {signIn && (
            <Button asChild size="sm" variant="ghost" className="cl-bar__signin">
              <Link to="/login">{t("companies.landing.nav.signIn")}</Link>
            </Button>
          )}
          {sections && (
            <Button asChild size="sm" variant="primary" className="cl-bar__join">
              <a href={at("lista")}>{t("companies.landing.nav.join")}</a>
            </Button>
          )}
        </span>
      </div>
    </header>
  );
}
