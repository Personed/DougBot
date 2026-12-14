import { LogoWord } from "@talos/ui/boot";
import { DougStage } from "@talos/ui/components/DougStage";
import { DougBye, DougCarry, DougReady, DougTheme } from "@talos/ui/components/doug-scenes";
import { SWITCH } from "@talos/ui/motion/doug-walk";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { keepTypingUnderCurtain } from "@/lib/arrival-typing";
import { type DougMoment, endDougMoment, initialOf } from "@/lib/doug-moments";
import {
  arrivedAt,
  endWorkspaceSwitch,
  orgOfPath,
  SWITCH_NOTE_MS,
  type WorkspaceSwitchNote,
} from "@/lib/workspace-switch";

/** The tile's side on these screens. */
const TILE = 96;
/** The curtain stays at least this long, so "Switching workspace" can be read; then the Doug flies home and it goes. */
const SWITCH_MIN_MS = 1100;
/** The curtain fades this long after its scene played, then it goes. */
const MOMENT_FADE_MS = 260;

/** "…" that fills while it waits. */
const Dots = () => (
  <span className="db-dots" aria-hidden="true">
    <span>.</span>
    <span>.</span>
    <span>.</span>
  </span>
);

/** "Opening <b>name</b>", the name in the line's own words wherever the language puts it. */
function OpeningLine({ name }: { name: string }) {
  const { t } = useTranslation();
  const mark = "\u0001";
  const [before = "", after = ""] = t("sky.opening", { name: mark }).split(mark);
  return (
    <p className="db-boot__line">
      {before}
      <b>{name}</b>
      {after}
    </p>
  );
}

/** The words while a workspace switch goes on. */
function SwitchWords({ name }: { name: string }) {
  const { t } = useTranslation();
  return (
    <div className="db-boot__words">
      <p className="db-boot__title">
        {t("sky.switching")}
        <Dots />
      </p>
      {name ? <OpeningLine name={name} /> : null}
    </div>
  );
}

/** The sidebar's logo, where the opening lands. */
const sidebarLogo = () => document.querySelector(".sidebar__brand-logo, .sidebar__assina .ac-logo__mark");

/** The opening's words: the name as he becomes the logo, and the line. */
function OpeningWords() {
  const { t } = useTranslation();
  return (
    <div className="db-boot__words">
      <LogoWord className="db-boot__name" data-late="" aria-hidden="true" />
      <p className="db-boot__line">{t("sky.boot")}</p>
    </div>
  );
}

export function BootSplashScene({ note }: { note: WorkspaceSwitchNote | null }) {
  return (
    <div className="sky-boot" role="status" aria-live="polite">
      <div className="db-boot__in">
        <DougStage size={TILE} mode={note ? "switch" : "opening"} />
        {note ? <SwitchWords name={note.name} /> : <OpeningWords />}
      </div>
    </div>
  );
}

export function BootCurtainScene({ leaving, onLeft }: { leaving: boolean; onLeft: () => void }) {
  return (
    <div className="sky-boot db-curtain" data-leaving={leaving || undefined} role="status" aria-live="polite">
      <div className="db-curtain__ground" />
      <div className="db-boot__in">
        <DougStage size={TILE} leaving={leaving} landOn={sidebarLogo} onLeft={onLeft} />
        <OpeningWords />
      </div>
    </div>
  );
}

export function SwitchCurtainScene({ note }: { note: WorkspaceSwitchNote }) {
  const router = useRouter();
  const [arrived, setArrived] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const check = (pathname: string | undefined) => {
      if (!pathname) return;
      if (arrivedAt(note, pathname) || (note.reloaded && orgOfPath(pathname))) setArrived(true);
      else if (!orgOfPath(pathname)) setArrived(true);
    };
    if (router.state.status === "idle") check(router.state.resolvedLocation?.pathname);
    const off = router.subscribe("onResolved", ({ toLocation }) => check(toLocation.pathname));
    const cap = setTimeout(() => setArrived(true), SWITCH_NOTE_MS);
    return () => {
      off();
      clearTimeout(cap);
    };
  }, [router, note]);

  useEffect(() => {
    if (!arrived || leaving) return;
    const wait = Math.max(0, SWITCH_MIN_MS - (Date.now() - note.at));
    const timer = setTimeout(() => setLeaving(true), wait);
    return () => clearTimeout(timer);
  }, [arrived, leaving, note.at]);

  return (
    <div className="sky-boot db-switch" data-leaving={leaving || undefined} role="status" aria-live="polite">
      <div className="db-boot__in">
        <DougStage
          size={TILE}
          mode="switch"
          from={note.reloaded ? SWITCH.afterLoad : 0}
          leaving={leaving}
          onLeft={endWorkspaceSwitch}
        />
        <SwitchWords name={note.name} />
      </div>
    </div>
  );
}

export function DougMomentScene({ moment }: { moment: DougMoment }) {
  if (moment.kind === "theme" || moment.kind === "agent") return <MomentFloat key={moment.at} moment={moment} />;
  return <MomentCurtain key={moment.at} moment={moment} />;
}

function MomentFloat({ moment }: { moment: Extract<DougMoment, { kind: "theme" | "agent" }> }) {
  const { t } = useTranslation();
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(endDougMoment, MOMENT_FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  const played = () => setLeaving(true);
  return (
    <div className="db-float" data-kind={moment.kind} data-leaving={leaving || undefined} aria-hidden="true">
      {moment.kind === "theme" ? (
        <DougTheme toDark={moment.toDark} onDone={played} />
      ) : (
        <>
          <DougCarry color={moment.color} initial={initialOf(moment.name)} onDone={played} />
          <p className="db-float__words">{t("sky.agentMade", { name: moment.name })}</p>
        </>
      )}
    </div>
  );
}

function MomentCurtain({ moment }: { moment: DougMoment }) {
  const { t } = useTranslation();
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(endDougMoment, MOMENT_FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  const played = () => setLeaving(true);
  const covers = moment.kind === "ready";
  useEffect(() => (covers ? keepTypingUnderCurtain() : undefined), [covers]);
  return (
    <div className="sky-boot db-switch db-moment" data-leaving={leaving || undefined} role="status" aria-live="polite">
      <div className="db-boot__in">
        {moment.kind === "ready" ? (
          <>
            <DougReady size={TILE} logo={moment.logo} initial={initialOf(moment.name)} onDone={played} />
            <div className="db-boot__words db-moment__words">
              <p className="db-boot__title">{t("sky.ready", { name: moment.name })}</p>
              <p className="db-boot__line">{t("sky.readyLine")}</p>
            </div>
          </>
        ) : (
          <>
            <DougBye size={TILE} onDone={played} />
            <div className="db-boot__words">
              <p className="db-boot__title">{t("sky.bye")}</p>
              <p className="db-boot__line">{t("sky.byeLine")}</p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
