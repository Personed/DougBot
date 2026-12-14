import { type BillingPlanPrice, type BillingPlansResponse, useDesktopLatest } from "@talos/client";
import { downloadHref } from "@talos/client/lib/machines";
import { PHONE_STORES } from "@talos/client/lib/phone-stores";
import { DOCS_SITE, MAUSBOT_SITE } from "@talos/i18n/docs";
import { Avatar, BotFace, Button, Icon, Logo, ProviderLogo, type TALOSNome, type TALOSOpcoes } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { LanguageSelect } from "@/components/LanguageSelect";
import { CommandBlock } from "@/components/machine-bits";
import { Crew } from "./landing/Crew";
import { DougLogo } from "./landing/DougLogo";
import { GlassField } from "./landing/GlassField";
import { Manifesto } from "./landing/Manifesto";
import { usePointer, useReveal, useScrollFrame } from "./landing/motion";
import { WhyStage } from "./landing/WhyStage";
import "./companies-landing.css";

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
 * for free (the open-source code on GitHub, a server's one-line install and the desktop apps), and the Pix subscription
 * plans a self-service workspace buys here. Always on the identity's dark stage, in glass: the Doug's icon comes in
 * over the hero and scrolls away
 * with it (the bar keeps its own mark), a field of shards swirls around the pointer, a window the scroll brings
 * level, a sentence that lights up word by word, a camera that travels between four scenes, the team sliding by, and
 * pieces that come in as they reach the screen. Every piece that moves by itself stops with less motion. The window,
 * the scenes and the cards are drawings of the product, not live data.
 */
/** Where the waiting list stands on this visit: the field, the address just sent, or the address just confirmed. */
export type JoinState = "open" | "joined" | "confirmed";

export function CompaniesLanding({
  form,
  join,
  selfService = false,
}: {
  form: ReactNode;
  join: JoinState;
  selfService?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const inPt = i18n.language?.toLowerCase().startsWith("pt");
  const page = useRef<HTMLDivElement>(null);
  useReveal(page);

  return (
    <div className="cl" data-theme="dark" ref={page}>
      <Bar />
      <main>
        <Hero />
        <Activity />
        <Platform />
        <Screens />
        <Manifesto />
        <WhyStage />
        <Crew />
        <Connections />
        <Pricing />
        <Compare />
        <GetStarted />
        {!selfService && <Steps />}

        <section className="cl-section cl-join" id={selfService ? "comecar" : "lista"} aria-labelledby="cl-join">
          <div className="cl-join__aura" aria-hidden="true" />
          <div className="cl-join__text" data-reveal>
            <DougLogo className="cl-join__doug" face={join === "open" ? "normal" : "happy"} intro={false} />
            {selfService ? (
              <>
                <SectionHead
                  id="cl-join"
                  eyebrow={t("companies.landing.pricing.eyebrow" as never)}
                  title={t("companies.landing.hero.title")}
                  lead={t("companies.landing.pricing.lead" as never)}
                />
                <div className="cl-join__cta">
                  <Button asChild variant="primary" size="lg">
                    <Link to="/signup">{t("companies.landing.hero.join")}</Link>
                  </Button>
                </div>
                <ul className="cl-join__points">
                  {(["whatsapp", "mcp", "workspaces", "teams"] as const).map((k) => (
                    <li key={k}>
                      <Icon name="check" size={16} />
                      {t(`companies.landing.platform.features.${k}.title` as never)}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <SectionHead
                  id="cl-join"
                  eyebrow={t("companies.landing.join.eyebrow")}
                  title={
                    join === "joined"
                      ? t("companies.landing.join.doneTitle")
                      : join === "confirmed"
                        ? t("companies.landing.join.confirmedTitle")
                        : t("companies.landing.join.title")
                  }
                  lead={
                    join === "joined"
                      ? t("companies.landing.join.doneLead")
                      : join === "confirmed"
                        ? t("companies.landing.join.confirmedLead")
                        : t("companies.landing.join.lead")
                  }
                />
                {form && <JoinCard>{form}</JoinCard>}
                <ul className="cl-join__points">
                  {(["one", "two", "three"] as const).map((k) => (
                    <li key={k}>
                      <Icon name="check" size={16} />
                      {t(`companies.landing.join.points.${k}` as never)}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <span className="cl-join__team" aria-hidden="true">
              {TEAM.map((b, i) => (
                <span key={b} className="cl-join__face" style={{ "--beat": `${-i * 0.45}s` } as CSSProperties}>
                  <BotFace bot={BOTS[b]} guess={40} />
                </span>
              ))}
            </span>
          </div>
        </section>
      </main>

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
    </div>
  );
}

/** The floating glass bar: the logo, the sections, the language, the code on GitHub, sign in and the list. */
function Bar() {
  const { t } = useTranslation();
  return (
    <header className="cl-bar">
      <div className="cl-bar__in cl-glass">
        <Link to="/" className="cl-bar__logo" aria-label={t("companies.landing.home")}>
          <Logo size={24} />
        </Link>
        <nav className="cl-bar__nav" aria-label={t("companies.landing.navLabel")}>
          <a href="#telas">{t("companies.landing.nav.screens")}</a>
          <a href="#time">{t("companies.landing.nav.team")}</a>
          <a href="#conexoes">{t("companies.landing.nav.connections")}</a>
          <a href="#precos">{t("companies.landing.nav.pricing")}</a>
          <a href="#instalar">{t("companies.landing.nav.install")}</a>
        </nav>
        <span className="cl-bar__end">
          <span className="cl-bar__lang">
            <LanguageSelect signedIn={false} align="end" />
          </span>
          <Button asChild size="sm" variant="ghost" className="cl-bar__gh">
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" aria-label={t("companies.landing.github")}>
              <ProviderLogo id="github" size="xs" />
              <span className="cl-bar__gh-name">GitHub</span>
            </a>
          </Button>
          <Button asChild size="sm" variant="ghost" className="cl-bar__signin">
            <Link to="/login">{t("companies.landing.nav.signIn")}</Link>
          </Button>
          <Button asChild size="sm" variant="primary" className="cl-bar__join">
            <Link to="/signup">{t("companies.landing.hero.join")}</Link>
          </Button>
        </span>
      </div>
    </header>
  );
}

/**
 * The Doug's icon over the hero, big, with the team in orbit round it. It scrolls away with the hero like everything
 * else on the page: placing a fixed copy on every scroll frame lagged a frame behind the page and redrew its blurred
 * layers at a new size each time, which is what made the scroll stutter. The bar keeps its own mark.
 */
function Emblem() {
  return (
    <div className="cl-emblem">
      <Orbit side="back" />
      <div className="cl-emblem__spot">
        <DougLogo className="cl-emblem__logo" />
      </div>
      <Orbit side="front" />
    </div>
  );
}

/**
 * The ring the team circles on, drawn twice with the same orbit: the back half under the Doug's icon and the front
 * half over it, each bot shown in one of them at a time. A bot passes behind the icon at the top of the ring and in
 * front of it at the bottom, as a ring in 3D does, while the icon stays out of the ring's 3D space (its blurred layers
 * would flatten the ring's faces there).
 */
function Orbit({ side }: { side: "back" | "front" }) {
  return (
    <span className={`cl-emblem__ring cl-emblem__ring--${side}`} aria-hidden="true">
      <span className="cl-emblem__orbit">
        {ORBIT.map((b, i) => (
          <span key={b} className="cl-emblem__sat" style={{ "--i": i, "--n": ORBIT.length } as CSSProperties}>
            <span className="cl-emblem__bot">
              <BotFace bot={BOTS[b]} guess={44} />
            </span>
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * The hero: the Doug's icon, the words, then the app's window tilted back in 3D. Scrolling brings the window level and toward the
 * eye (the camera dollies in), the floating cards part at their own depths, and the pointer leans everything a
 * little, as through a lens.
 */
function Hero() {
  const { t } = useTranslation();
  const ref = useRef<HTMLElement>(null);
  usePointer(ref);
  const frame = useCallback((p: number, el: HTMLElement) => {
    // The hero starts at the page's top, so its progress starts near the middle: stretched to 0→1 from there.
    el.style.setProperty("--hp", Math.min(1, Math.max(0, (p - 0.45) / 0.4)).toFixed(4));
  }, []);
  useScrollFrame(ref, frame);

  return (
    <section className="cl-hero" ref={ref}>
      <GlassField className="cl-hero__field" />
      <div className="cl-hero__aurora" aria-hidden="true" />
      <Emblem />
      <div className="cl-hero__text">
        <p className="cl-eyebrow cl-rise" style={{ "--d": 0 } as CSSProperties}>
          <span className="cl-dot" aria-hidden="true" />
          {t("companies.landing.hero.eyebrow")}
          <LiveStatus />
        </p>
        <h1 className="cl-title cl-rise" style={{ "--d": 1 } as CSSProperties}>
          {t("companies.landing.hero.title")}
        </h1>
        <p className="cl-lead cl-rise" style={{ "--d": 2 } as CSSProperties}>
          {t("companies.landing.hero.lead")}
        </p>
        <div className="cl-ctas cl-rise" style={{ "--d": 3 } as CSSProperties}>
          <Button asChild variant="primary" size="lg">
            <Link to="/signup">{t("companies.landing.hero.join")}</Link>
          </Button>
          <a
            className="cl-ghost cl-glass"
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("companies.landing.github")}
          >
            <ProviderLogo id="github" size="xs" />
            GitHub
          </a>
          <AppStoreBadge />
        </div>
        <p className="cl-note cl-rise" style={{ "--d": 4 } as CSSProperties}>
          <Icon name="lock" size={16} />
          {t("companies.landing.hero.note")}
        </p>
      </div>

      <div className="cl-hero__stage cl-rise" style={{ "--d": 5 } as CSSProperties}>
        <div className="cl-hero__rig">
          <AppWindow />
          {FLOATERS.map((f) => (
            <span
              key={f.key}
              className={`cl-float cl-glass ${f.className}`}
              style={{ "--z": f.z } as CSSProperties}
              aria-hidden="true"
            >
              <BotFace bot={BOTS[f.bot]} guess={32} className="cl-float__face" />
              <span className="cl-float__words">
                <span className="cl-float__text">{t(`companies.landing.activity.items.${f.key}` as never)}</span>
                <span className="cl-state" data-state={f.state}>
                  {t(`companies.landing.stage.${f.state}` as never)}
                </span>
              </span>
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

/**
 * The hero's picture: the app as a window (the channels and the team on the side, a channel where a person asks
 * the Doug, he splits the work, Rosa delivers and Mark asks for the one approval that matters), read by screen
 * readers as one short description.
 */
function AppWindow() {
  const { t } = useTranslation();
  const k = "companies.landing.chat";
  return (
    <figure className="cl-window cl-glass cl-glass--thick" aria-label={t(`${k}.label` as never)}>
      <div className="cl-window__top" aria-hidden="true">
        <span className="cl-window__lights">
          <span />
          <span />
          <span />
        </span>
        <span className="cl-window__title">
          <Logo size={16} />
        </span>
      </div>
      <div className="cl-window__body" aria-hidden="true">
        <aside className="cl-window__side">
          {(["launch", "money", "support"] as const).map((c, i) => (
            <span key={c} className="cl-window__chan" data-on={i === 0 ? "" : undefined}>
              <Icon name="channel" size={14} />
              {c === "launch" ? t(`${k}.channel` as never) : t(`companies.landing.stage.channels.${c}` as never)}
            </span>
          ))}
          <span className="cl-window__group">{t("companies.landing.stage.team")}</span>
          {(["doug", "rosa", "sony", "mark"] as const).map((b) => (
            <span key={b} className="cl-window__member">
              <BotFace bot={BOTS[b]} guess={20} className="cl-window__mini" />
              {NAMES[b]}
              <span className="cl-window__dot" data-bot={b} />
            </span>
          ))}
        </aside>
        <div className="cl-window__main">
          <span className="cl-window__head">
            <Icon name="channel" size={16} />
            {t(`${k}.channel` as never)}
          </span>
          <div className="cl-window__chat">
            <ChatLine face={<Avatar kind="person" name="Ana" size="md" />} name="Ana" text={t(`${k}.ask` as never)} />
            <ChatLine
              face={<BotFace bot={BOTS.doug} guess={36} className="cl-msg__bot" />}
              name="Doug"
              text={t(`${k}.plan` as never)}
            />
            <ChatLine
              face={<BotFace bot={BOTS.rosa} guess={36} className="cl-msg__bot" />}
              name="Rosa"
              text={t(`${k}.delivered` as never)}
            >
              <span className="cl-files">
                <span />
                <span />
                <span />
              </span>
            </ChatLine>
            <ChatLine
              face={<BotFace bot={BOTS.mark} guess={36} className="cl-msg__bot" />}
              name="Mark"
              text={t(`${k}.askApproval` as never)}
            >
              <span className="cl-approval">
                <span className="cl-approval__title">
                  <Icon name="approve" size={16} />
                  {t(`${k}.approval` as never)}
                </span>
                <span className="cl-approval__acts">
                  <span className="cl-approval__btn cl-approval__btn--go">{t(`${k}.approve` as never)}</span>
                  <span className="cl-approval__btn">{t(`${k}.notNow` as never)}</span>
                </span>
              </span>
            </ChatLine>
          </div>
          <span className="cl-window__composer">
            {t("companies.landing.stage.composer")}
            <span className="cl-window__send">
              <Icon name="send" size={14} />
            </span>
          </span>
        </div>
      </div>
    </figure>
  );
}

function ChatLine({
  face,
  name,
  text,
  children,
}: {
  face: ReactNode;
  name: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <div className="cl-msg">
      <span className="cl-msg__face">{face}</span>
      <span className="cl-msg__main">
        <span className="cl-msg__name">{name}</span>
        <span className="cl-msg__text">{text}</span>
        {children}
      </span>
    </div>
  );
}

/** The strip under the hero: what the team is doing, sliding by; it stops under the pointer and with less motion. */
function Activity() {
  const { t } = useTranslation();
  const items = (copy: boolean) => (
    <ul className="cl-strip__list" aria-hidden={copy || undefined}>
      {ACTIVITY.map((a) => (
        <li key={a.key} className="cl-strip__item">
          <BotFace bot={BOTS[a.bot]} guess={24} className="cl-strip__face" />
          <span className="cl-strip__text">{t(`companies.landing.activity.items.${a.key}` as never)}</span>
          <span className="cl-state" data-state={a.state}>
            {t(`companies.landing.stage.${a.state}` as never)}
          </span>
        </li>
      ))}
    </ul>
  );
  return (
    <section className="cl-strip" aria-label={t("companies.landing.activity.label")}>
      <div className="cl-strip__track">
        {items(false)}
        {items(true)}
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
      </dl>
    </div>
  );
  return (
    <section className="cl-section" id="diferenca" aria-labelledby="cl-diff">
      <SectionHead
        id="cl-diff"
        eyebrow={t("companies.landing.compare.eyebrow")}
        title={t("companies.landing.compare.title")}
        lead={t("companies.landing.compare.lead")}
      />
      <div className="cl-versus">
        {side(false)}
        <span className="cl-versus__vs cl-glass" aria-hidden="true">
          vs
        </span>
        {side(true)}
      </div>
    </section>
  );
}

/** How it works: three steps on a line the scroll draws, each lit as the line reaches it. */
function Steps() {
  const { t } = useTranslation();
  const ref = useRef<HTMLElement>(null);
  const frame = useCallback((p: number, el: HTMLElement) => {
    el.style.setProperty("--line", Math.min(1, Math.max(0, (p - 0.2) / 0.4)).toFixed(4));
  }, []);
  useScrollFrame(ref, frame);
  return (
    <section className="cl-section" id="como" aria-labelledby="cl-how" ref={ref}>
      <SectionHead id="cl-how" eyebrow={t("companies.landing.how.eyebrow")} title={t("companies.landing.how.title")} />
      <div className="cl-steps">
        <span className="cl-steps__line" aria-hidden="true">
          <span />
        </span>
        <ol className="cl-steps__list">
          {STEPS.map((s, i) => (
            <li className="cl-step cl-glass" key={s} data-reveal style={{ "--d": i, "--at": i / 2 } as CSSProperties}>
              <span className="cl-step__n" aria-hidden="true">
                {i + 1}
              </span>
              <h3>{t(`companies.landing.how.steps.${s}.title` as never)}</h3>
              <p>{t(`companies.landing.how.steps.${s}.text` as never)}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

/**
 * Arrow keys move along a row of tabs (the WAI-ARIA tabs pattern, activation follows focus): the next or previous
 * value, wrapping at the ends, and the focus goes with it.
 */
function tabKeys<T extends string>(values: readonly T[], value: T, pick: (v: T) => void, attr: string) {
  return (e: KeyboardEvent<HTMLDivElement>) => {
    const i = values.indexOf(value);
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = values[(i + step + values.length) % values.length] as T;
    pick(next);
    e.currentTarget.querySelector<HTMLElement>(`[${attr}="${next}"]`)?.focus();
  };
}

/** The app as it is: a row of tabs over one real screen at a time, with what it shows in a line under it. */
function Screens() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language?.toLowerCase().startsWith("pt") ? "pt" : "en";
  const [shown, setShown] = useState<ScreenKey>("channel");
  const keys = SCREENS.map((s) => s.key);
  const screen = SCREENS.find((s) => s.key === shown) ?? SCREENS[0];
  const caption = t(`companies.landing.screens.items.${shown}.caption` as never) as string;
  return (
    <section className="cl-section" id="telas" aria-labelledby="cl-screens">
      <SectionHead
        id="cl-screens"
        eyebrow={t("companies.landing.screens.eyebrow")}
        title={t("companies.landing.screens.title")}
        lead={t("companies.landing.screens.lead")}
      />
      <div className="cl-screens" data-reveal>
        <div
          className="cl-tabs"
          role="tablist"
          aria-label={t("companies.landing.screens.label")}
          onKeyDown={tabKeys(keys, shown, setShown, "data-screen")}
        >
          {SCREENS.map((s) => (
            <button
              key={s.key}
              type="button"
              role="tab"
              className="cl-tab"
              id={`cl-screen-${s.key}`}
              data-screen={s.key}
              aria-selected={s.key === shown}
              aria-controls="cl-screen-panel"
              tabIndex={s.key === shown ? 0 : -1}
              onClick={() => setShown(s.key)}
            >
              {t(`companies.landing.screens.items.${s.key}.tab` as never)}
            </button>
          ))}
        </div>
        <figure
          className="cl-screens__frame cl-glass cl-glass--thick"
          id="cl-screen-panel"
          role="tabpanel"
          aria-labelledby={`cl-screen-${shown}`}
        >
          <img
            src={`/landing/${lang}-${screen.file}.webp`}
            alt={caption}
            width={1600}
            height={1000}
            loading="lazy"
            decoding="async"
          />
          <figcaption aria-hidden="true">{caption}</figcaption>
        </figure>
      </div>
    </section>
  );
}

/** What TALOS connects to: the catalog's apps as a grid of marks, any MCP server, and the AI each workspace brings. */
function Connections() {
  const { t } = useTranslation();
  return (
    <section className="cl-section" id="conexoes" aria-labelledby="cl-conn">
      <SectionHead
        id="cl-conn"
        eyebrow={t("companies.landing.connections.eyebrow")}
        title={t("companies.landing.connections.title")}
        lead={t("companies.landing.connections.lead")}
      />
      <ul className="cl-conn" aria-label={t("companies.landing.connections.label")} data-reveal>
        {CONNECTIONS.map((c) => (
          <li key={c.icon} className="cl-conn__item">
            <span
              className="cl-conn__logo"
              style={{ "--logo": `url(/connectors/${c.icon}.svg)` } as CSSProperties}
              aria-hidden="true"
            />
            <span className="cl-conn__name">{c.name}</span>
          </li>
        ))}
        <li className="cl-conn__item cl-conn__item--more">
          <Icon name="plug" size={16} />
          <span className="cl-conn__name">{t("companies.landing.connections.more")}</span>
        </li>
      </ul>
      <div className="cl-models" data-reveal>
        <span className="cl-models__lead">{t("companies.landing.connections.models")}</span>
        <ul className="cl-models__list">
          {MODELS.map((m) => (
            <li key={m.id} className="cl-models__item">
              <ProviderLogo id={m.id} size="chip" />
              {m.name}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** The live service badge in the hero, a small proof rather than decoration: the public API answering now. */
function LiveStatus() {
  const { t } = useTranslation();
  const [state, setState] = useState<"checking" | "online" | "offline">("checking");
  useEffect(() => {
    let alive = true;
    fetch("/api/health", { cache: "no-store" })
      .then((res) => {
        if (alive) setState(res.ok ? "online" : "offline");
      })
      .catch(() => {
        if (alive) setState("offline");
      });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <span className="cl-live" data-state={state}>
      <span className="cl-live__dot" aria-hidden="true" />
      {t(`companies.landing.hero.status.${state}` as never)}
    </span>
  );
}

const PLATFORM_FEATURES = [
  { key: "whatsapp", icon: "message" },
  { key: "mcp", icon: "plug" },
  { key: "workspaces", icon: "folder" },
  { key: "teams", icon: "agent" },
] as const;

/** The platform's four product capabilities, ahead of the app tour: what a tenant actually gets. */
function Platform() {
  const { t } = useTranslation();
  return (
    <section className="cl-section" id="plataforma" aria-labelledby="cl-platform">
      <SectionHead
        id="cl-platform"
        eyebrow={t("companies.landing.platform.eyebrow" as never)}
        title={t("companies.landing.platform.title" as never)}
        lead={t("companies.landing.platform.lead" as never)}
      />
      <ul className="cl-platform">
        {PLATFORM_FEATURES.map((feature, i) => (
          <li
            key={feature.key}
            className="cl-platform__card cl-glass"
            data-reveal
            style={{ "--d": i } as CSSProperties}
          >
            <span className="cl-platform__icon">
              <Icon name={feature.icon} size={20} />
            </span>
            <h3>{t(`companies.landing.platform.features.${feature.key}.title` as never)}</h3>
            <p>{t(`companies.landing.platform.features.${feature.key}.text` as never)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

const PLAN_ORDER = ["monthly", "quarterly", "semi_annual", "annual"] as const;
const FALLBACK_PLANS: BillingPlanPrice[] = PLAN_ORDER.map((planType) => {
  const baseAmountCents = { monthly: 1500, quarterly: 3800, semi_annual: 6800, annual: 11800 }[planType];
  const amountCents = baseAmountCents;
  return {
    planType,
    months: { monthly: 1, quarterly: 3, semi_annual: 6, annual: 12 }[planType],
    amountCents,
    baseAmountCents,
    savingsCents: 0,
    discounted: false,
    bestValue: planType === "annual",
    currency: "BRL",
    launchDiscountPercent: 30,
  };
});

function useBillingPlans() {
  const [data, setData] = useState<BillingPlansResponse | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/billing/plans", { cache: "no-store" })
      .then(async (res) => (res.ok ? ((await res.json()) as BillingPlansResponse) : null))
      .then((plans) => {
        if (alive) setData(plans);
      })
      .catch(() => {
        if (alive) setData(null);
      });
    return () => {
      alive = false;
    };
  }, []);
  return data;
}

/** Self-service pricing in BRL: the server's launch window decides whether the 30% discount is live. */
function Pricing() {
  const { t, i18n } = useTranslation();
  const data = useBillingPlans();
  const plans = data?.plans.length ? [...data.plans] : FALLBACK_PLANS;
  plans.sort((a, b) => PLAN_ORDER.indexOf(a.planType) - PLAN_ORDER.indexOf(b.planType));
  const discounted = plans.some((plan) => plan.discounted);
  const money = new Intl.NumberFormat(i18n.language, { style: "currency", currency: "BRL" });
  const format = (cents: number) => money.format(cents / 100);
  const launchUntil = data?.launchDiscountEndsAt ? new Date(data.launchDiscountEndsAt) : null;

  return (
    <section className="cl-section cl-pricing" id="precos" aria-labelledby="cl-pricing">
      <SectionHead
        id="cl-pricing"
        eyebrow={t("companies.landing.pricing.eyebrow" as never)}
        title={t("companies.landing.pricing.title" as never)}
        lead={t("companies.landing.pricing.lead" as never)}
      />
      {discounted && (
        <div className="cl-launch cl-glass">
          <Icon name="bolt" size={18} />
          <span>
            <strong>{t("companies.landing.pricing.launchBadge" as never)}</strong>
            {launchUntil && (
              <small>
                {t("companies.landing.pricing.launchUntil" as never, {
                  date: new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "long" }).format(launchUntil),
                })}
              </small>
            )}
          </span>
        </div>
      )}
      <ul className="cl-pricegrid">
        {plans.map((plan, i) => (
          <li
            key={plan.planType}
            className={`cl-pricecard cl-glass ${plan.bestValue ? "cl-pricecard--best cl-glass--thick" : ""}`}
            data-reveal
            style={{ "--d": i } as CSSProperties}
          >
            {plan.bestValue && (
              <span className="cl-pricecard__best">{t("companies.landing.pricing.bestValue" as never)}</span>
            )}
            <span className="cl-pricecard__plan">
              {t(`companies.landing.pricing.plans.${plan.planType}.name` as never)}
            </span>
            <span className="cl-pricecard__period">
              {t(`companies.landing.pricing.plans.${plan.planType}.period` as never)}
            </span>
            {plan.discounted && <del className="cl-pricecard__old">{format(plan.baseAmountCents)}</del>}
            <strong className="cl-pricecard__price">{format(plan.amountCents)}</strong>
            <span className="cl-pricecard__save">
              {plan.discounted
                ? t("companies.landing.pricing.save" as never, { amount: format(plan.savingsCents) })
                : t(`companies.landing.pricing.plans.${plan.planType}.note` as never)}
            </span>
            <Button asChild variant={plan.bestValue ? "primary" : "default"} className="cl-pricecard__cta">
              <Link to="/signup">{t("companies.landing.pricing.cta" as never)}</Link>
            </Button>
          </li>
        ))}
      </ul>
      <p className="cl-note cl-pricing__note" data-reveal>
        <Icon name="lock" size={16} />
        {t("companies.landing.pricing.note" as never)}
      </p>
    </section>
  );
}

/**
 * Install it yourself, as an open-source project's page does: tabs for a server of one's own (the one-line install)
 * and the desktop app on each system (its newest build, straight from here, and the full steps at `/download`), then
 * the code on GitHub, the docs and the team's address.
 */
function GetStarted() {
  const { t } = useTranslation();
  const [way, setWay] = useState<Way>("server");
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

/** A server of one's own: the one line to paste, and what happens after it. */
function ServerWay() {
  const { t, i18n } = useTranslation();
  const inPt = i18n.language?.toLowerCase().startsWith("pt");
  return (
    <div className="cl-way">
      <h3 className="cl-way__title">{t("companies.landing.start.serverTitle")}</h3>
      <p className="cl-way__lead">{t("companies.landing.self.lead")}</p>
      <CommandBlock command={inPt ? SELF_HOST_COMMAND : SELF_HOST_COMMAND_EN} labelled />
      <p className="cl-way__note">{t("companies.landing.start.serverNote")}</p>
    </div>
  );
}

/**
 * The desktop app on one system: its newest build as the button (the same release `/download` offers), or that page
 * while the release is being read or can't be; Windows and Linux also come for ARM64.
 */
function DesktopWay({ system }: { system: Exclude<Way, "server"> }) {
  const { t } = useTranslation();
  const [arm, setArm] = useState(false);
  const { target } = DESKTOP[system];
  const build = useDesktopLatest(target, system === "mac" || arm ? "aarch64" : "x86_64");
  const release = build.data ?? null;
  const name = t(`machines.os.${target}`);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const search = { system, ...(arm ? { arch: "arm64" as const } : {}) };
  return (
    <div className="cl-way">
      <h3 className="cl-way__title">{t("companies.landing.start.desktopTitle", { system: name })}</h3>
      <p className="cl-way__lead">{t("install.page.text")}</p>
      <div className="cl-way__get">
        <Button asChild variant="primary" size="lg">
          {release ? (
            <a href={downloadHref(release.url, origin)} download>
              <Icon name="download" />
              {t("devices.downloadFor", { system: name })}
            </a>
          ) : (
            <Link to="/download" search={search}>
              <Icon name="download" />
              {t("devices.downloadFor", { system: name })}
            </Link>
          )}
        </Button>
        {release && <span className="cl-way__version">{t("install.page.version", { version: release.version })}</span>}
      </div>
      <p className="cl-way__links">
        <Link className="ac-link" to="/download" search={search}>
          {t("install.fullGuide")}
        </Link>
        {system !== "mac" && (
          <button type="button" className="ac-link" onClick={() => setArm(!arm)}>
            {arm ? t("install.page.useX64") : t("install.page.useArm")}
          </button>
        )}
      </p>
    </div>
  );
}

/**
 * The iPhone app on the App Store, as the store's own badge reads ("Download on the" over "App Store", Apple's mark
 * before them), on the landing's glass.
 */
function AppStoreBadge() {
  const { t } = useTranslation();
  if (!PHONE_STORES.appStore) return null;
  return (
    <a
      className="cl-store cl-glass"
      href={PHONE_STORES.appStore}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t("companies.landing.appStore.label")}
    >
      <ProviderLogo id="apple" size="xs" className="cl-store__mark" />
      <span className="cl-store__words">
        <span className="cl-store__small">{t("companies.landing.appStore.small")}</span>
        <span className="cl-store__name">App Store</span>
      </span>
    </a>
  );
}

/** The waiting list's card: glass with a light that follows the pointer. */
function JoinCard({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  usePointer(ref);
  return (
    <div className="cl-join__card cl-glass cl-glass--thick" ref={ref} data-reveal>
      {children}
    </div>
  );
}

function SectionHead({ id, eyebrow, title, lead }: { id: string; eyebrow: string; title: string; lead?: string }) {
  return (
    <header className="cl-head" data-reveal>
      <p className="cl-eyebrow">{eyebrow}</p>
      <h2 className="cl-h2" id={id}>
        {title}
      </h2>
      {lead && <p className="cl-lead cl-lead--sm">{lead}</p>}
    </header>
  );
}
