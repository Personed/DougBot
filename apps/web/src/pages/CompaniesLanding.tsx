import { useDesktopLatest } from "@talos/client";
import { downloadHref } from "@talos/client/lib/machines";
import { PHONE_STORES } from "@talos/client/lib/phone-stores";
import { DOCS_SITE, MAUSBOT_SITE } from "@talos/i18n/docs";
import { Avatar, BotFace, Button, Icon, Logo, ProviderLogo, type TALOSNome, type TALOSOpcoes } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { install } from "./landing/actions";
import { CONNECTIONS, DESKTOP, GITHUB_URL, MODELS, SCREENS, SUPPORT_EMAIL, TEAM, WAYS } from "./landing/catalog";
import { Doug, Face, Signature } from "./landing/Doug";
import { watchDoug } from "./landing/gaze";
import { bindLanding } from "./landing/interactions";
import { bindWaitlist } from "./landing/waitlist";

/** The team as the identity draws it (IDENTIDADE.md §6), in the order the page shows them. */
const TEAM: TALOSNome[] = ["doug", "rosa", "sony", "mark", "chess", "kiara", "junin"];
/** One drawing option per bot, made once: `BotFace` redraws when its `bot` changes. */
const BOTS = Object.fromEntries(TEAM.map((b) => [b, { bot: b }])) as Record<TALOSNome, TALOSOpcoes>;
/** The names stay the identity's own in every language. */
const NAMES: Record<TALOSNome, string> = {
  doug: "Doug",
  rosa: "Rosa",
  sony: "Sony",
  mark: "Mark",
  chess: "Chess",
  kiara: "Kiara",
  junin: "Junin",
};

/** The comparison's rows: what a cloud bot service does (from its own page), and what TALOS does instead. */
const ROWS = ["where", "talk", "setup", "price"] as const;
const STEPS = ["join", "talk", "install"] as const;
/**
 * The one line that installs TALOS on a server of one's own. The installer speaks Portuguese where the server's
 * locale names no language (most fresh servers, install.sh), so a page in any other language asks it for English.
 */
const SELF_HOST_COMMAND = "curl -fsSL https://talos.app/install | sh";
const SELF_HOST_COMMAND_EN = `${SELF_HOST_COMMAND} -s -- --lang en`;
/** The official repository: the code, the issues and the pull requests (docs/adr/doug-0044-talos-official-repo.md). */
const GITHUB_URL = "https://github.com/TALOSAPP/TALOS";
/** Where people who run TALOS on their own server, and developers, write to the team. */
const SUPPORT_EMAIL = "dev@talos.app";

/**
 * Real screens of the app, the same set the repository's README shows, served from `/landing/<en|pt>-<file>.webp`:
 * Portuguese for a page in Portuguese, English for every other language.
 */
const SCREENS = [
  { key: "channel", file: "channel" },
  { key: "doug", file: "doug" },
  { key: "team", file: "team" },
  { key: "video", file: "video-review" },
  { key: "portal", file: "portal" },
  { key: "whatsapp", file: "whatsapp" },
] as const;
type ScreenKey = (typeof SCREENS)[number]["key"];

/**
 * Connections the catalog offers (`packages/engine/src/connectors/presets.ts`, the native ones and the mailboxes), by
 * their one-color icon in `/connectors` and the service's own name, which stays the same in every language.
 */
const CONNECTIONS: { icon: string; name: string }[] = [
  { icon: "whatsapp", name: "WhatsApp" },
  { icon: "gmail", name: "Gmail" },
  { icon: "googlecalendar", name: "Google Calendar" },
  { icon: "googledrive", name: "Google Drive" },
  { icon: "googledocs", name: "Google Docs" },
  { icon: "googlesheets", name: "Google Sheets" },
  { icon: "notion", name: "Notion" },
  { icon: "github", name: "GitHub" },
  { icon: "linear", name: "Linear" },
  { icon: "jira", name: "Jira" },
  { icon: "asana", name: "Asana" },
  { icon: "clickup", name: "ClickUp" },
  { icon: "monday", name: "monday.com" },
  { icon: "airtable", name: "Airtable" },
  { icon: "hubspot", name: "HubSpot" },
  { icon: "stripe", name: "Stripe" },
  { icon: "mercadopago", name: "Mercado Pago" },
  { icon: "instagram", name: "Instagram" },
  { icon: "facebook", name: "Facebook" },
  { icon: "meta", name: "Meta Ads" },
  { icon: "tiktok", name: "TikTok" },
  { icon: "youtube", name: "YouTube" },
  { icon: "linkedin", name: "LinkedIn" },
  { icon: "x", name: "X" },
  { icon: "threads", name: "Threads" },
  { icon: "telegram", name: "Telegram" },
  { icon: "figma", name: "Figma" },
  { icon: "miro", name: "Miro" },
  { icon: "calendly", name: "Calendly" },
  { icon: "dropbox", name: "Dropbox" },
  { icon: "zendesk", name: "Zendesk" },
  { icon: "intercom", name: "Intercom" },
  { icon: "supabase", name: "Supabase" },
  { icon: "vercel", name: "Vercel" },
  { icon: "sentry", name: "Sentry" },
  { icon: "zapier", name: "Zapier" },
  { icon: "webflow", name: "Webflow" },
  { icon: "frameio", name: "Frame.io" },
  { icon: "klaviyo", name: "Klaviyo" },
  { icon: "todoist", name: "Todoist" },
  { icon: "posthog", name: "PostHog" },
];

/** The AI a workspace brings (a plan or an API key), by the maker's mark (`brand/marks.ts`) and name. */
const MODELS: { id: string; name: string }[] = [
  { id: "claude", name: "Claude" },
  { id: "openai", name: "ChatGPT" },
  { id: "gemini", name: "Gemini" },
  { id: "deepseek", name: "DeepSeek" },
  { id: "kimi", name: "Kimi" },
  { id: "zai", name: "Z.ai" },
  { id: "minimax", name: "MiniMax" },
  { id: "openrouter", name: "OpenRouter" },
];

/** Where TALOS installs, the install block's tabs: a server of one's own, or the desktop app on each system. */
type Way = "server" | "mac" | "windows" | "linux";
const WAYS: Way[] = ["server", "mac", "windows", "linux"];
/** Each system's build (`/api/app/desktop/latest`'s target, as `/download` asks for it) and its maker's mark. */
const DESKTOP: Record<Exclude<Way, "server">, { target: "darwin" | "windows" | "linux"; logo: string }> = {
  mac: { target: "darwin", logo: "apple" },
  windows: { target: "windows", logo: "windows" },
  linux: { target: "linux", logo: "linux" },
};

/** What the team is doing, on the moving strip under the hero: who, which line, and in which state. */
type State = "done" | "working" | "waiting";
const ACTIVITY: { bot: TALOSNome; key: string; state: State }[] = [
  { bot: "rosa", key: "a", state: "done" },
  { bot: "sony", key: "b", state: "working" },
  { bot: "mark", key: "c", state: "waiting" },
  { bot: "kiara", key: "d", state: "done" },
  { bot: "junin", key: "e", state: "working" },
  { bot: "chess", key: "f", state: "done" },
  { bot: "doug", key: "g", state: "working" },
];

/** The glass cards that float around the hero's window, each at its own depth (`z`) so they part as the page moves. */
const FLOATERS: { bot: TALOSNome; key: string; state: State; className: string; z: number }[] = [
  { bot: "rosa", key: "a", state: "done", className: "cl-float--a", z: 1 },
  { bot: "mark", key: "c", state: "waiting", className: "cl-float--b", z: 1.6 },
  { bot: "sony", key: "b", state: "working", className: "cl-float--c", z: 0.7 },
];

/** The bots that circle the Doug's icon in the hero, the team that comes with him. */
const ORBIT: TALOSNome[] = ["rosa", "sony", "mark", "chess", "kiara", "junin"];

/**
 * The public landing of `/empresas` (ADR doug-0033): what the team does that a chat of bots doesn't, the app's real
 * screens, the team that comes with it, the connections, how TALOS differs from cloud bot services, how to install it
 * for free (the open-source code on GitHub, a server's one-line install and the desktop apps), and the list for an
 * implementation by the TALOS team (`form`, one email field): TALOS is installed in each company by the team, not
 * sold as a cloud subscription. Always on the identity's dark stage, in glass: the Doug's icon comes in over the hero and scrolls away
 * with it (the bar keeps its own mark), a field of shards swirls around the pointer, a window the scroll brings
 * level, a sentence that lights up word by word, a camera that travels between four scenes, the team sliding by, and
 * pieces that come in as they reach the screen. Every piece that moves by itself stops with less motion. The window,
 * the scenes and the cards are drawings of the product, not live data.
 */
/** Where the waiting list stands on this visit: the field, the address just sent, or the address just confirmed. */
export type JoinState = "open" | "joined" | "confirmed";

export function CompaniesLanding({ form, join }: { form: ReactNode; join: JoinState }) {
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

/** Grok Bot beside TALOS, row by row: the rows come in one after another, the team's side lit. */
function Compare() {
  const { t } = useTranslation();
  const side = (us: boolean) => (
    <div
      className={`cl-versus__col cl-glass ${us ? "cl-versus__col--us cl-glass--thick" : "cl-versus__col--them"}`}
      data-reveal
      style={{ "--d": us ? 1 : 0 } as CSSProperties}
    >
      <span className="cl-versus__name">
        {us ? (
          <>
            <BotFace bot={BOTS.doug} guess={28} className="cl-versus__face" />
            TALOS
          </>
        ) : (
          <>
            {t("companies.landing.compare.them")}
            <small>{t("companies.landing.compare.themNote")}</small>
          </>
        )}
      </span>
      <dl className="cl-versus__rows">
        {ROWS.map((row, i) => (
          <div key={row} className="cl-versus__row" data-reveal style={{ "--d": i + (us ? 2 : 1) } as CSSProperties}>
            <dt>{t(`companies.landing.compare.rows.${row}.label` as never)}</dt>
            <dd>
              <Icon name={us ? "check" : "dash"} size={16} />
              {t(`companies.landing.compare.rows.${row}.${us ? "us" : "them"}` as never)}
            </dd>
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

/** What TALOS connects to: the catalog's apps as a grid of marks, any MCP server, and the AI each workspace brings. */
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
    <section className="cl-section cl-start" id="instalar" aria-labelledby="cl-start">
      <SectionHead
        id="cl-start"
        eyebrow={t("companies.landing.start.eyebrow")}
        title={t("companies.landing.start.title")}
        lead={t("companies.landing.start.lead")}
      />
      <div className="cl-start__card cl-glass cl-glass--thick" data-reveal>
        <div
          className="cl-tabs"
          role="tablist"
          aria-label={t("companies.landing.start.label")}
          onKeyDown={tabKeys(WAYS, way, setWay, "data-way")}
        >
          {WAYS.map((w) => (
            <button
              key={w}
              type="button"
              role="tab"
              className="cl-tab"
              id={`cl-way-${w}`}
              data-way={w}
              aria-selected={w === way}
              aria-controls="cl-way-panel"
              tabIndex={w === way ? 0 : -1}
              onClick={() => setWay(w)}
            >
              {w === "server" ? <Icon name="cloud" size={16} /> : <ProviderLogo id={DESKTOP[w].logo} size="xs" />}
              {w === "server" ? t("companies.landing.start.server") : t(`machines.os.${DESKTOP[w].target}`)}
            </button>
          ))}
        </div>
        <div className="cl-start__panel" role="tabpanel" id="cl-way-panel" aria-labelledby={`cl-way-${way}`}>
          {way === "server" ? <ServerWay /> : <DesktopWay key={way} system={way} />}
        </div>
      </div>
      <div className="cl-start__more" data-reveal>
        <div className="cl-start__get">
          <a className="cl-repo cl-glass" href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
            <ProviderLogo id="github" size="sm" />
            <span className="cl-repo__name">TALOSAPP/TALOS</span>
            <Icon name="external" size={16} />
          </a>
          <AppStoreBadge />
        </div>
        <p className="cl-start__links">
          <Link className="ac-link" to="/docs">
            {t("companies.landing.start.docs")}
          </Link>
          <Link className="ac-link" to="/docs/$slug" params={{ slug: "install-on-a-server" }}>
            {t("companies.landing.self.guide")}
          </Link>
          <a className="ac-link" href={`mailto:${SUPPORT_EMAIL}`}>
            {SUPPORT_EMAIL}
          </a>
        </p>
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
    <div className="lp" data-theme="dark" ref={page} lang={i18n.language} style={cast}>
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
