import { Icon } from "@talos/ui";
import {
  HELMET_EYE_COLOR,
  HELMET_EYE_HEIGHT,
  HELMET_EYE_WIDTH,
  HELMET_EYE_Y,
  HELMET_EYES,
  TALOS_HELMET_SHELL_URL,
} from "@talos/ui/brand/talos-helmet";
import { useTranslation } from "react-i18next";
import { TEAM } from "./catalog";

type Member = keyof typeof TEAM;
const ORBIT = ["mark", "chess", "sony", "rosa", "kiara", "junin"] as const;

export function Face({ bot }: { bot: Member }) {
  return (
    <span className={`lp-face lp-${bot}`} aria-hidden="true">
      {bot === "doug" && (
        <svg aria-hidden="true" viewBox="0 0 100 100" fill="none" stroke="white" strokeLinecap="round">
          <g className="lp-gaze">
            <path d="M36 49v7.5m20-8v7.5" strokeWidth="8" />
            <path d="M31 54q5-10 10 0m10-.5q5-10 10 0" strokeWidth="5" />
          </g>
        </svg>
      )}
    </span>
  );
}

export function Signature() {
  return (
    <span className="lp-brand">
      <span className="lp-brand-mark" aria-hidden="true">
        <img src={TALOS_HELMET_SHELL_URL} alt="" width={34} height={34} />
        <svg viewBox="0 0 120 120" aria-hidden="true">
          {HELMET_EYES.map((x) => (
            <rect
              key={x}
              x={x - HELMET_EYE_WIDTH / 2}
              y={HELMET_EYE_Y - HELMET_EYE_HEIGHT / 2}
              width={HELMET_EYE_WIDTH}
              height={HELMET_EYE_HEIGHT}
              rx={4}
              fill={HELMET_EYE_COLOR}
            />
          ))}
        </svg>
      </span>
      <span>
        <b>TALOS</b>
      </span>
    </span>
  );
}

function Orbit() {
  const { t } = useTranslation();
  return (
    <div className="lp-orbit">
      <div className="lp-sky" />
      <div className="lp-rings" />
      {ORBIT.map((bot) => (
        <a
          key={bot}
          href="#time"
          data-pick={bot}
          aria-label={`${TEAM[bot]} · ${t(`companies.landing.team.members.${bot}.role`)}`}
        >
          <Face bot={bot} />
          <span>{TEAM[bot]}</span>
        </a>
      ))}
    </div>
  );
}

export function Doug() {
  const { t } = useTranslation();
  const hero = "companies.landing.hero";
  const choices = [
    ["campaign", "video", t("companies.landing.chat.plan")],
    ["agenda", "doug", t(`${hero}.brief`)],
    ["customer", "whatsapp", `${t(`${hero}.suggestion`)} ${t("companies.landing.scenes.whatsapp.answer")}`],
  ] as const;
  return (
    <div className="lp-stage">
      <Orbit />
      <button
        type="button"
        className="lp-meet"
        aria-label={`${t(`${hero}.hello`)} ${t(`${hero}.talk`)}`}
        aria-expanded="false"
        aria-controls="lp-dialog"
      >
        <span className="lp-portrait">
          <Face bot="doug" />
        </span>
        <span className="lp-talk">
          <Icon name="message" />
          {t(`${hero}.talk`)}
          <Icon name="arrowRight" size={16} />
        </span>
      </button>
      <fieldset id="lp-dialog" aria-label={t(`${hero}.talk`)} hidden>
        <button type="button" className="lp-close" aria-label={t("common.close")}>
          <Icon name="close" />
        </button>
        <b>{t(`${hero}.hello`)}</b>
        <p aria-live="polite">{t(`${hero}.ask`)}</p>
        <div className="lp-options">
          {choices.map(([key, shot, answer]) => (
            <button type="button" key={key} aria-pressed="false" data-answer={answer} data-preview={shot}>
              {t(`${hero}.${key}`)}
            </button>
          ))}
        </div>
        <a href="#telas" hidden>
          {t(`${hero}.compare`)} <Icon name="arrowDown" size={16} />
        </a>
      </fieldset>
    </div>
  );
}
