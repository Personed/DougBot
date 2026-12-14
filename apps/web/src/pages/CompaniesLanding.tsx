import { desktopBuildDisplayName } from "@talos/client/lib/machines";
import { PHONE_STORES } from "@talos/client/lib/phone-stores";
import { DOCS_SITE, MAUSBOT_SITE } from "@talos/i18n/docs";
import { type AppLocale, isAppLocale, readyLocales } from "@talos/i18n/locale";
import { Button, Icon, Input, ProviderLogo } from "@talos/ui";
import { type CSSProperties, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { install } from "./landing/actions";
import { CONNECTIONS, DESKTOP, GITHUB_URL, MODELS, SCREENS, SUPPORT_EMAIL, TEAM, WAYS } from "./landing/catalog";
import { Doug, Face, Signature } from "./landing/Doug";
import { watchDoug } from "./landing/gaze";
import { bindLanding } from "./landing/interactions";
import { bindWaitlist } from "./landing/waitlist";

const SELF_HOST_COMMAND = "curl -fsSL https://talos.app/install | sh";
const NAV = { telas: "screens", time: "team", conexoes: "connections", instalar: "install" } as const;
const prefix = "companies.landing";
const cast = {
  "--lp-cast": "url(/landing/bots.webp)",
  "--lp-compact": "url(/landing/bots-small.webp)",
} as CSSProperties;
type JoinState = "open" | "joined" | "confirmed";

function Top({ onLocale }: { onLocale?: (code: AppLocale) => void }) {
  const { t, i18n } = useTranslation();
  return (
    <header className="lp-top">
      <a href="/" aria-label={t(`${prefix}.home`)}>
        <Signature />
      </a>
      <button
        type="button"
        className="lp-menu"
        aria-controls="lp-nav"
        aria-expanded="false"
        aria-label={t(`${prefix}.navLabel`)}
      >
        <Icon name="menu" />
      </button>
      <nav id="lp-nav" aria-label={t(`${prefix}.navLabel`)}>
        {Object.entries(NAV).map(([id, label]) => (
          <a key={id} href={`#${id}`}>
            {t(`${prefix}.nav.${label}`)}
          </a>
        ))}
      </nav>
      <div className="lp-tools">
        <label className="lp-lang">
          <span aria-hidden="true">{i18n.language.split("-")[0]?.toUpperCase()}</span>
          <select
            aria-label={t("shell.language")}
            defaultValue={i18n.language}
            onChange={(event) => {
              const code = event.currentTarget.value;
              if (isAppLocale(code)) onLocale?.(code);
            }}
          >
            {readyLocales().map(({ code, native }) => (
              <option key={code} value={code}>
                {native}
              </option>
            ))}
          </select>
        </label>
        <a href="/login">{t(`${prefix}.nav.signIn`)}</a>
        <Button variant="primary" asChild>
          <a href="#lista">{t(`${prefix}.nav.join`)}</a>
        </Button>
      </div>
    </header>
  );
}

function Stores() {
  const { t } = useTranslation();
  return (
    <>
      <Button asChild>
        <a href={GITHUB_URL} aria-label={t(`${prefix}.github`)} target="_blank" rel="noopener noreferrer">
          <ProviderLogo id="github" size="xs" /> GitHub
        </a>
      </Button>
      {PHONE_STORES.appStore && (
        <Button asChild>
          <a href={PHONE_STORES.appStore} target="_blank" rel="noopener noreferrer">
            <ProviderLogo id="apple" size="xs" />
            <span>
              <small>{t(`${prefix}.appStore.small`)} </small>App Store
            </span>
          </a>
        </Button>
      )}
    </>
  );
}

function Hero() {
  const { t } = useTranslation();
  const hero = `${prefix}.hero`;
  return (
    <section className="cl-hero">
      <Doug />
      <div className="lp-pitch">
        <a className="lp-kicker" href="#instalar">
          {t(`${hero}.eyebrow`)}
        </a>
        <h1>{t(`${hero}.title`)}</h1>
        <p>{t(`${hero}.lead`)}</p>
        <div className="lp-actions">
          <Button size="lg" variant="primary" asChild>
            <a href="#lista">
              {t(`${hero}.join`)}
              <Icon name="arrowRight" />
            </a>
          </Button>
          <Stores />
        </div>
        <p className="lp-note">
          <Icon name="lock" size={16} />
          {t(`${hero}.note`)}
        </p>
      </div>
    </section>
  );
}

function Intro({ section }: { section: "team" | "screens" | "connections" | "compare" | "start" }) {
  const { t } = useTranslation();
  return (
    <div className="lp-intro">
      {section === "screens" && <Face bot="doug" />}
      {section === "connections" && (
        <>
          <Face bot="sony" />
          <Face bot="junin" />
        </>
      )}
      {section === "start" && <Face bot="chess" />}
      <span className="lp-kicker">{t(`${prefix}.${section}.eyebrow`)}</span>
      <h2>{t(`${prefix}.${section}.title`)}</h2>
      <p>{t(`${prefix}.${section}.lead`)}</p>
    </div>
  );
}

function Story() {
  const { t } = useTranslation();
  return (
    <section className="lp-story" aria-label={t(`${prefix}.chat.label`)}>
      <div>
        <div className="lp-speakers" aria-hidden="true">
          <Face bot="doug" />
          <Face bot="rosa" />
          <Face bot="mark" />
        </div>
        <h2>{t(`${prefix}.manifesto`)}</h2>
        <div className="lp-chat">
          {(["ask", "plan", "delivered", "askApproval"] as const).map((line, index) => {
            const bot = ([null, "doug", "rosa", "mark"] as const)[index];
            return (
              <p key={line}>
                {bot && <Face bot={bot} />}
                <span>
                  <b>{bot ? TEAM[bot] : "Ana"}</b>
                  {t(`${prefix}.chat.${line}`)}
                </span>
              </p>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function Crew() {
  const { t } = useTranslation();
  const lineup = ["chess", "mark", "sony", "doug", "rosa", "kiara", "junin"] as const;
  return (
    <section id="time" className="lp-block">
      <Intro section="team" />
      <div className="lp-crew">
        {lineup.map((bot) => (
          <article key={bot}>
            <button type="button" data-member={bot} aria-pressed={bot === "doug"} aria-controls="lp-bio">
              <Face bot={bot} />
              {TEAM[bot]}
            </button>
          </article>
        ))}
      </div>
      <div id="lp-bio" aria-live="polite">
        {lineup.map((bot) => (
          <div key={bot} data-bio={bot} hidden={bot !== "doug"}>
            <h3>{t(`${prefix}.team.members.${bot}.role`)}</h3>
            <p>{t(`${prefix}.team.members.${bot}.text`)}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function Screens({ standalone }: { standalone: boolean }) {
  const { t, i18n } = useTranslation();
  const image = (file: string) => `/landing/${i18n.language === "pt-BR" ? "pt" : "en"}-${file}.webp`;
  const caption = (key: (typeof SCREENS)[number]["key"]) => t(`${prefix}.screens.items.${key}.caption`);
  return (
    <section className="lp-block" id="telas">
      <Intro section="screens" />
      <div className="lp-tabs" role="tablist" aria-label={t(`${prefix}.screens.label`)}>
        {SCREENS.map(({ key, file }, index) => (
          <button
            type="button"
            key={key}
            role="tab"
            aria-selected={!index}
            tabIndex={index ? -1 : 0}
            aria-controls="cl-screen-panel"
            id={`shot-${key}`}
            data-shot={image(file)}
            data-caption={caption(key)}
          >
            {t(`${prefix}.screens.items.${key}.tab`)}
          </button>
        ))}
      </div>
      <div id="cl-screen-panel" role="tabpanel" aria-labelledby="shot-channel">
        <a href={image("channel")} target="_blank" rel="noopener noreferrer">
          <img
            width="1600"
            height="1000"
            decoding="async"
            src={standalone ? undefined : image("channel")}
            data-src={standalone ? image("channel") : undefined}
            data-small={standalone ? "" : undefined}
            alt={caption("channel")}
          />
        </a>
        <p aria-live="polite">{caption("channel")}</p>
      </div>
    </section>
  );
}

function Connections() {
  const { t } = useTranslation();
  return (
    <section className="lp-block" id="conexoes">
      <Intro section="connections" />
      <ul className="lp-apps" aria-label={t(`${prefix}.connections.label`)}>
        {CONNECTIONS.slice(0, 10).map(({ icon, name }) => (
          <li key={icon}>
            <img width="24" height="24" alt="" data-src={`/connectors/${icon}.svg`} />
            {name}
          </li>
        ))}
        <li className="cl-conn__item--more">
          <details>
            <summary>
              +{CONNECTIONS.length - 10} · {t(`${prefix}.connections.eyebrow`)}
            </summary>
            <p>
              {CONNECTIONS.slice(10)
                .map(({ name }) => name)
                .join(" · ")}
            </p>
          </details>
          <span>{t(`${prefix}.connections.more`)}</span>
        </li>
      </ul>
      <p>{t(`${prefix}.connections.models`)}</p>
      <strong>{MODELS.join("  ·  ")}</strong>
    </section>
  );
}

function Compare() {
  const { t } = useTranslation();
  return (
    <section className="lp-block" id="diferenca">
      <Intro section="compare" />
      <div className="lp-compare">
        {(["them", "us"] as const).map((side) => (
          <article key={side}>
            <h3>
              {side === "us" ? <Signature /> : t(`${prefix}.compare.them`)}
              <small>{t(`${prefix}.compare.${side}Note`)}</small>
            </h3>
            <dl>
              {(["hosting", "models", "security", "audit"] as const).map((row) => (
                <div key={row}>
                  <dt>{t(`${prefix}.compare.rows.${row}.label`)}</dt>
                  <dd>{t(`${prefix}.compare.rows.${row}.${side}`)}</dd>
                </div>
              ))}
            </dl>
          </article>
        ))}
      </div>
    </section>
  );
}

function Install() {
  const { t, i18n } = useTranslation();
  return (
    <section className="lp-block" id="instalar">
      <div>
        <Intro section="start" />
        <div className="lp-actions">
          <Stores />
        </div>
      </div>
      <div className="lp-installer">
        <div className="lp-tabs" role="tablist" aria-label={t(`${prefix}.start.label`)}>
          {WAYS.map((way, index) => {
            const target = way === "server" ? undefined : DESKTOP[way];
            const system = target ? t(`machines.os.${target}`) : t(`${prefix}.start.server`);
            const download = (arm: boolean) =>
              target &&
              t("devices.downloadFor", {
                system: desktopBuildDisplayName(target, arm, system, t("devices.armBuild", { system })),
              });
            return (
              <button
                type="button"
                key={way}
                role="tab"
                aria-controls="cl-way-panel"
                id={`way-${way}`}
                data-way={way}
                data-target={target}
                data-title={target && t(`${prefix}.start.desktopTitle`, { system })}
                data-amd64={download(false)}
                data-arm64={download(true)}
                aria-selected={!index}
                tabIndex={index ? -1 : 0}
              >
                {system}
              </button>
            );
          })}
        </div>
        <div id="cl-way-panel" role="tabpanel" aria-labelledby="way-server">
          <div className="lp-server">
            <h3>{t(`${prefix}.start.serverTitle`)}</h3>
            <p>{t(`${prefix}.self.lead`)}</p>
            <div className="lp-command">
              <pre>{i18n.language === "pt-BR" ? SELF_HOST_COMMAND : `${SELF_HOST_COMMAND} -s -- --lang en`}</pre>
              <button type="button" data-copied={t("common.copied")}>
                <Icon name="copy" size={16} />
                <span aria-live="polite">{t("common.copy")}</span>
              </button>
            </div>
            <p>{t(`${prefix}.start.serverNote`)}</p>
          </div>
          <div className="lp-desktop" hidden>
            <h3>{t(`${prefix}.start.desktopTitle`, { system: t("machines.os.darwin") })}</h3>
            <p>{t("install.page.text")}</p>
            <div className="lp-actions">
              <span data-download-link="" />
              <span data-version="" />
            </div>
            <button type="button" data-arm={t("install.page.useArm")} data-x64={t("install.page.useX64")} />
            <div data-guide={t("install.fullGuide")} />
          </div>
        </div>
        <div className="lp-links">
          <a href="/docs">{t(`${prefix}.start.docs`)}</a>
          <a href="/docs/install-on-a-server">{t(`${prefix}.self.guide`)}</a>
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
        </div>
      </div>
    </section>
  );
}

function Join({ join, formScript }: { join: JoinState; formScript?: string }) {
  const { t, i18n } = useTranslation();
  const key = `${prefix}.join`;
  const state = join === "confirmed" ? "confirmed" : "done";
  const [before, link, after] = t(`${key}.privacy`).split(/<\/?link>/);
  return (
    <section id="lista" className="lp-block">
      <div>
        <Face bot="doug" />
        <span className="lp-kicker">{t(`${key}.eyebrow`)}</span>
        <h2 tabIndex={-1} data-done={t(`${key}.doneTitle`)}>
          {t(join === "open" ? `${key}.title` : `${key}.${state}Title`)}
        </h2>
        <p data-done={t(`${key}.doneLead`)}>{t(join === "open" ? `${key}.lead` : `${key}.${state}Lead`)}</p>
      </div>
      {join === "open" && (
        <form
          method="post"
          noValidate
          data-module={formScript}
          data-failed={t("companies.page.failed")}
          data-invalid={t("companies.page.invalidEmail")}
          data-blocked={t("errors.humanCheckBlocked")}
          data-check={t("errors.humanCheck")}
          data-limited={t("common.tooMany")}
        >
          <label htmlFor="lp-email">{t(`${key}.emailLabel`)}</label>
          <Input
            id="lp-email"
            type="email"
            inputMode="email"
            autoComplete="email"
            aria-describedby="lp-error"
            required
            placeholder={t("companies.page.emailExample")}
          />
          <div className="human-check" style={{ display: "contents" }} />
          <Button variant="primary" type="submit" size="lg">
            {t(`${key}.submit`)}
            <Icon name="arrowRight" />
          </Button>
          <p role="alert" id="lp-error" hidden />
          <p>
            {before}
            <a href={i18n.language === "pt-BR" ? "/privacidade" : "/privacy"} target="_blank" rel="noreferrer">
              {link}
            </a>
            {after}
          </p>
        </form>
      )}
      {formScript && (
        <noscript>
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
        </noscript>
      )}
    </section>
  );
}

function Footer() {
  const { t, i18n } = useTranslation();
  const portuguese = i18n.language === "pt-BR";
  return (
    <footer>
      <a href="/" aria-label={t(`${prefix}.home`)}>
        <Signature />
      </a>
      <div className="lp-links">
        <a href="/docs">{t(`${prefix}.foot.docs`)}</a>
        <a href="/download">{t(`${prefix}.foot.download`)}</a>
        <a href={`mailto:${SUPPORT_EMAIL}`}>{t(`${prefix}.foot.support`)}</a>
        <a href={portuguese ? "/termos" : "/terms"}>{t("companies.page.terms")}</a>
        <a href={portuguese ? "/privacidade" : "/privacy"}>{t("companies.page.privacy")}</a>
        <a href="/login">{t(`${prefix}.nav.signIn`)}</a>
      </div>
      <p>
        {t(`${prefix}.foot.credits`)} <a href={DOCS_SITE}>agentes.chat</a> · <a href={MAUSBOT_SITE}>MausBot</a>
      </p>
    </footer>
  );
}

export function CompaniesLanding({
  join,
  siteKey,
  onJoined,
  formScript,
  onLocale,
}: {
  join: JoinState;
  siteKey?: string | null;
  onJoined?: () => void;
  formScript?: string;
  onLocale?: (code: AppLocale) => void;
}) {
  const page = useRef<HTMLDivElement>(null);
  const { i18n } = useTranslation();
  useEffect(() => {
    if (!page.current) return;
    return bindLanding(page.current, install, watchDoug);
  }, []);
  useEffect(() => {
    const form = page.current?.querySelector("form");
    if (join === "open" && form && onJoined) return bindWaitlist(form, i18n.language, onJoined, siteKey).dispose;
    if (join !== "open") page.current?.querySelector<HTMLElement>("#lista h2")?.focus();
  }, [i18n.language, join, onJoined, siteKey]);
  return (
    <div id="lp" className="lp" data-theme="dark" ref={page} lang={i18n.language} style={cast}>
      <Top onLocale={onLocale} />
      <main>
        <Hero />
        <Screens standalone={!!formScript} />
        <Story />
        <Crew />
        <Connections />
        <Compare />
        <Install />
        <Join join={join} formScript={formScript} />
      </main>
      <Footer />
    </div>
  );
}
