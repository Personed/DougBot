import type { DougTeamTemplate, TeamTemplate } from "@talos/client";
import {
  BUSINESS_TYPES,
  type BusinessType,
  dougLeadHere,
  dougPickHandles,
  dougPickList,
} from "@talos/client/lib/team-plan";
import { AgentSticker, Avatar, Button, Chip, Icon, type IconName, Spinner, type StickerMood } from "@talos/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import "./first-run.css";

/*
 * The first run's pieces (docs/adr/doug-0042-onboarding-curto.md, addendum 2026-11-26): the same screen as TALOS's
 * desktop first run, the team in a row over a big title, one short line and one or two choices to tap, with dots for
 * the steps after the first and the team again, with a scribble, while the workspace opens.
 */

/** The house's bots, the Doug in the middle and tallest: the identity's own faces (`BOTS_DO_TIME`). */
const TEAM = ["rosa", "sony", "mark", "doug", "chess", "kiara", "junin"] as const;
const bot = (handle: string) => ({
  name: handle.toUpperCase(),
  handle,
  builtin: handle === "doug" ? "right_hand" : null,
});

/** The team in a row, sizes rising to the Doug in the middle. Decorative: the title says it. */
export function FirstRunTeam({
  small = false,
  beat = 0,
  mood = "wave",
}: {
  small?: boolean;
  /** Counts the steps taken: each new one makes the team hop, one after the other. */
  beat?: number;
  mood?: StickerMood;
}) {
  return (
    <div className="frun__crew" data-small={small ? "" : undefined} aria-hidden="true">
      <div className="frun__team">
        {TEAM.map((handle, i) => (
          <span key={handle} className="frun__member" style={{ animationDelay: `${i * 60}ms` }}>
            {/* Two names for one hop: switching between them on each beat plays it again, nothing remounted. */}
            <span
              className="frun__bob"
              data-beat={beat === 0 ? undefined : beat % 2 === 0 ? "a" : "b"}
              style={{ animationDelay: `${i * 50}ms` }}
            >
              <AgentSticker who={bot(handle)} mood={mood} size={SIZES[i] ?? 52} seed={handle} />
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}
const SIZES = [40, 52, 68, 104, 68, 52, 40];

/** How long the team cheers a step taken before it goes back to waving. */
const CHEER_MS = 1400;

/**
 * What stays on screen while the steps change under it: the team (big on the first screen, smaller after), which hops
 * and cheers each step taken, and the dots, which slide to the step on screen instead of being drawn again.
 */
export function FirstRunHead({
  screen,
  big,
  dots,
}: {
  /** The screen on view: a new one is a step taken. */
  screen: string;
  big: boolean;
  /** The steps after the first, as the desktop's dots: `at` is 0-based. */
  dots?: { at: number; total: number; label: string };
}) {
  const [beat, setBeat] = useState(0);
  const [cheer, setCheer] = useState(false);
  const last = useRef(screen);
  useEffect(() => {
    if (last.current === screen) return;
    last.current = screen;
    setBeat((b) => b + 1);
    setCheer(true);
    const done = window.setTimeout(() => setCheer(false), CHEER_MS);
    return () => window.clearTimeout(done);
  }, [screen]);
  return (
    <div className="frun__head">
      <FirstRunTeam small={!big} beat={beat} mood={cheer ? "celebrate" : "wave"} />
      {dots && (
        <div className="frun__dots" role="img" aria-label={dots.label}>
          {Array.from({ length: dots.total }, (_, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: the dots are positions, nothing else.
              key={i}
              data-state={i === dots.at ? "on" : i < dots.at ? "done" : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** The page's column: the title and its line, the step's answer, its notes and actions. */
export function FirstRunStep({
  title,
  lead,
  big = false,
  wide = false,
  titleRef,
  children,
}: {
  title: string;
  lead?: string;
  /** The first screen's title, bigger. */
  big?: boolean;
  /** A step whose answer is a list or a grid: the column grows to it. */
  wide?: boolean;
  titleRef?: React.Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  return (
    <section className="frun__step" data-wide={wide ? "" : undefined}>
      <h1 className="frun__title" data-big={big ? "" : undefined} ref={titleRef} tabIndex={-1}>
        {title}
      </h1>
      {lead && <p className="frun__lead">{lead}</p>}
      {children}
    </section>
  );
}

/** Pessoal or Profissional (ADR 0159's `mode`), two big cards, one tap each. */
export function TypeCards({
  disabled,
  pending,
  you,
  onPick,
}: {
  disabled: boolean;
  /** The card being made into a workspace: its spinner. */
  pending: "personal" | "team" | null;
  you: { name: string; image: string | null };
  onPick: (mode: "personal" | "team") => void;
}) {
  const { t } = useTranslation();
  const card = (mode: "personal" | "team", art: ReactNode) => (
    <button
      type="button"
      className="frun__card"
      disabled={disabled}
      aria-busy={pending === mode ? true : undefined}
      onClick={() => onPick(mode)}
    >
      <span className="frun__card-art" aria-hidden="true">
        {art}
      </span>
      <span className="frun__card-text">
        <b>{t(mode === "personal" ? "onboarding.first.personal" : "onboarding.first.pro")}</b>
        <span>{t(mode === "personal" ? "onboarding.first.personalText" : "onboarding.first.proText")}</span>
      </span>
      {pending === mode ? <Spinner size={16} /> : <Icon name="chevronRight" className="frun__card-end" />}
    </button>
  );
  return (
    <div className="frun__cards">
      {card(
        "personal",
        <>
          <Avatar kind="person" name={you.name} imageUrl={you.image} size="md" />
          <AgentSticker who={bot("doug")} mood="wave" size={36} seed="doug-personal" />
        </>,
      )}
      {card(
        "team",
        ["doug", "rosa", "mark", "sony"].map((h) => (
          <AgentSticker key={h} who={bot(h)} mood="wave" size={36} seed={`${h}-team`} />
        )),
      )}
    </div>
  );
}

/** Each business type's chip leads with its icon (the company step's, `steps.tsx`). */
const BUSINESS_ICONS: Record<BusinessType, IconName> = {
  agency: "bulb",
  store: "archiveBox",
  clinic: "calendar",
  software: "code",
  support: "message",
  services: "document",
  realestate: "home",
  infoproduct: "book",
  creator: "video",
  other: "more",
};

/** What the company does: one chip to tap. */
export function BusinessChips({
  value,
  onChange,
}: {
  value: BusinessType | null;
  onChange: (next: BusinessType | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="tp-chips__row frun__chips">
      {BUSINESS_TYPES.map((b) => (
        <button
          key={b}
          type="button"
          className="tp-chip"
          aria-pressed={b === value}
          onClick={() => onChange(b === value ? null : b)}
        >
          <Icon name={BUSINESS_ICONS[b]} size={14} />
          <span>{t(`teamPlan.business.${b}`)}</span>
        </button>
      ))}
    </div>
  );
}

/** One ready-made team to tap: its faces, its name, what it is for, how many agents. */
export interface TemplateChoice {
  id: string;
  name: string;
  sub: string;
  agents: { name: string; handle: string; role: string }[];
  recommended: boolean;
  /** Kept in code, shown as such: the Doug team that should make it is away on this server. */
  basic?: boolean;
}

/** The Doug team whole first (a company's), then the gallery's (a business's, or a personal workspace's own). */
export function templateChoices(
  doug: DougTeamTemplate | null,
  gallery: readonly TeamTemplate[],
  business: BusinessType | null,
): TemplateChoice[] {
  const fromGallery = gallery
    .filter((x) => x.id !== "doug")
    .map((x) => ({
      id: x.id,
      name: x.name,
      sub: x.sub,
      agents: x.team.agents.map((a) => ({ name: a.name, handle: a.handle, role: a.role })),
      // A stand-in is nobody's recommendation.
      recommended: !x.basic && business !== null && x.id === business,
      ...(x.basic ? { basic: true } : {}),
    }));
  const whole = doug?.members.length
    ? [
        {
          id: "doug",
          name: doug.name,
          sub: doug.sub,
          agents: doug.members
            .filter((m) => !m.rightHand)
            .map((m) => ({ name: m.name, handle: m.handle, role: m.role })),
          recommended: !fromGallery.some((c) => c.recommended),
        },
      ]
    : [];
  const all = [...whole, ...fromGallery];
  // The one for this business first, so it is the first card the eye meets.
  return [...all.filter((c) => c.recommended), ...all.filter((c) => !c.recommended)];
}

/** How many faces a card shows before "+N". */
const FACES = 4;
/** How many teams show before "Ver todos os times": the one for the business, the Doug team and a few more. */
const FIRST_TEAMS = 6;

export function TemplateGrid({
  choices,
  pending,
  disabled,
  onPick,
  away,
}: {
  choices: readonly TemplateChoice[];
  pending: string | null;
  disabled: boolean;
  onPick: (id: string) => void;
  /** The Doug team's card while it can't be picked (`DougUnavailable`): first, where the team would be. */
  away?: ReactNode;
}) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const shown = all ? choices : choices.slice(0, FIRST_TEAMS);
  return (
    <>
      <div className="frun__grid">
        {away}
        {shown.map((c) => (
          <button
            key={c.id}
            type="button"
            className="frun__tpl"
            data-recommended={c.recommended ? "" : undefined}
            disabled={disabled}
            aria-busy={pending === c.id ? true : undefined}
            onClick={() => onPick(c.id)}
          >
            <span className="frun__tpl-faces" aria-hidden="true">
              {c.agents.slice(0, FACES).map((a) => (
                <AgentAvatar key={a.handle} name={a.name} agent={a} size="md" />
              ))}
              {c.agents.length > FACES && <span className="frun__tpl-more">+{c.agents.length - FACES}</span>}
            </span>
            <span className="frun__tpl-text">
              <b>{c.name}</b>
              <span>{c.sub}</span>
              {c.basic && <span className="frun__tpl-basic">{t("dougTeam.unavailable.basic")}</span>}
            </span>
            <span className="frun__tpl-foot">
              <span className="muted">{t("onboarding.first.agents", { count: c.agents.length })}</span>
              {pending === c.id ? <Spinner size={14} /> : c.recommended && <Chip>{t("hosting.recommended")}</Chip>}
            </span>
          </button>
        ))}
      </div>
      {shown.length < choices.length && (
        <div className="frun__actions">
          <Button variant="default" block onClick={() => setAll(true)} disabled={disabled}>
            {t("onboarding.first.allTeams")}
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * The Doug team agent by agent (docs/adr/doug-0051-team-by-business.md, addendum 2026-12-06): each one a card to check,
 * the business's checked first and first in the list, the ones the workspace has already shown as such and not
 * pressable. "Criar" makes the checked ones (with the right hand's role); the rest wait in the Marketplace's highlight.
 */
export function DougTeamPick({
  doug,
  business,
  pending,
  disabled,
  onCreate,
}: {
  doug: DougTeamTemplate;
  business: BusinessType | null;
  pending: boolean;
  disabled: boolean;
  onCreate: (handles: string[]) => void;
}) {
  const { t } = useTranslation();
  const list = dougPickList(doug, business);
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set(list.checked));
  const shown = list.members;
  const free = shown.filter((m) => !dougLeadHere(list, m.handle)).map((m) => m.handle);
  const allOn = free.length > 0 && free.every((h) => checked.has(h));
  const toggle = (h: string) =>
    setChecked((now) => {
      const next = new Set(now);
      if (next.has(h)) next.delete(h);
      else next.add(h);
      return next;
    });
  const count = dougPickHandles(list, checked).length - list.rightHand.length;
  return (
    <>
      <fieldset className="frun__grid frun__picks" aria-label={t("onboarding.first.pickGroup")}>
        {shown.map((m) => {
          const here = dougLeadHere(list, m.handle);
          const crew = list.crew[m.handle]?.length ?? 0;
          const on = here || checked.has(m.handle);
          return (
            <button
              key={m.handle}
              type="button"
              className="frun__tpl frun__pick"
              aria-pressed={on}
              data-here={here ? "" : undefined}
              disabled={disabled || here}
              onClick={() => toggle(m.handle)}
            >
              <span className="frun__pick-head ac-iconline">
                <AgentAvatar name={m.name} agent={{ name: m.name, handle: m.handle, role: m.role }} size="md" />
                <b className="frun__pick-name">{m.name}</b>
                <span className="frun__pick-mark" aria-hidden="true">
                  {on && <Icon name="check" size={14} />}
                </span>
              </span>
              <span className="frun__tpl-text">
                <span className="frun__pick-role">{m.role}</span>
                <span>{m.line}</span>
                {crew > 0 && <span className="frun__tpl-basic">{t("onboarding.first.pickCrew", { count: crew })}</span>}
                {here && <span className="frun__tpl-basic">{t("onboarding.first.pickHere")}</span>}
              </span>
            </button>
          );
        })}
      </fieldset>
      <div className="frun__actions">
        <Button
          variant="primary"
          size="lg"
          block
          disabled={disabled || count === 0}
          loading={pending}
          onClick={() => onCreate(dougPickHandles(list, checked))}
        >
          {t("onboarding.first.pickCreate", { count })}
        </Button>
        {free.length > 1 && (
          <Button variant="ghost" block disabled={disabled} onClick={() => setChecked(new Set(allOn ? [] : free))}>
            {t(allOn ? "onboarding.first.pickClear" : "onboarding.first.pickAll")}
          </Button>
        )}
      </div>
    </>
  );
}

/** The scribble the desktop's launch screen fills while it opens. */
const SCRIBBLE =
  "3 10 10 4 13 10 21 4 24 10 32 4 35 10 43 4 46 10 54 4 57 10 65 4 68 10 76 4 79 10 87 4 90 10 98 4 101 10 109 4";

/** The team, and the scribble under it, while the workspace opens: the last screen before the conversation. */
export function FirstRunLaunch() {
  const { t } = useTranslation();
  return (
    <div className="frun-launch">
      <FirstRunTeam mood="celebrate" />
      <div className="frun-launch__loader">
        <svg className="frun-launch__scribble" viewBox="0 0 112 14" aria-hidden="true">
          <polyline className="frun-launch__track" points={SCRIBBLE} pathLength={1} />
          <polyline className="frun-launch__fill" points={SCRIBBLE} pathLength={1} />
        </svg>
        <p className="frun-launch__label" role="status">
          {t("onboarding.first.opening")}
        </p>
      </div>
    </div>
  );
}
