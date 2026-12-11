import { type Routine, useRoutines } from "@talos/client";
import { ROUTINE_REPORT_SECTIONS, type RoutineReportParts } from "@talos/client/lib/routines";
import { Button, Icon, type IconName } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DetailsLink } from "@/components/details-link";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useRoutineControls, useWhen } from "@/pages/routines-helpers";
import { RoutineReport } from "./ChatNotices";
import "./routine-report-card.css";

/** Each list's mark: what it checked, what is missing, what comes next. */
const SECTION_MARK: Record<(typeof ROUTINE_REPORT_SECTIONS)[number], IconName> = {
  checked: "check",
  missing: "clock",
  next: "arrowRight",
};

/**
 * A routine's report as a card (`meta.routineReport`): what it is about and why it came (who set it up, when it runs),
 * then what it checked, what is missing and what comes next, what is out of its reach, and the full text on demand.
 * Nothing new since the last report: one line. The routine's own page opens in place.
 */
export function RoutineReportCard({
  routineId,
  name,
  parts,
  text,
}: {
  routineId: string;
  /** The name the message carries, when the routine itself isn't in the viewer's list. */
  name: string;
  parts: RoutineReportParts;
  /** The full report (the message's text). */
  text: string;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const routines = useRoutines(org.id);
  const routine = routines.data?.find((r) => r.id === routineId) ?? null;
  const [open, setOpen] = useState(false);
  const title = routine?.name.trim() || name;
  const full = text.trim() ? (
    <button type="button" className="rrc__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
      {open
        ? t("channel.routineCard.hideFull")
        : parts.nothingNew
          ? t("channel.routineCard.details")
          : t("channel.routineCard.full")}
      <Icon name={open ? "chevronUp" : "chevronDown"} size={14} />
    </button>
  ) : null;

  if (parts.nothingNew)
    return (
      <div className="rrc rrc--quiet">
        <Head title={title} routine={routine} />
        <p className="rrc__headline">{parts.headline}</p>
        {full}
        {open && <RoutineReport text={text} />}
      </div>
    );

  return (
    <div className="rrc">
      <Head title={title} routine={routine} />
      {routine && <Why routine={routine} />}
      {parts.headline && <p className="rrc__headline">{parts.headline}</p>}
      <dl className="rrc__parts">
        {ROUTINE_REPORT_SECTIONS.filter((k) => parts[k].length > 0).map((k) => (
          <div key={k} className="rrc__part" data-part={k}>
            <dt>
              <Icon name={SECTION_MARK[k]} size={14} />
              {t(`channel.routineCard.${k}`)}
            </dt>
            <dd>
              <ul>
                {parts[k].map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </dd>
          </div>
        ))}
      </dl>
      {parts.blocked && (
        <div className="rrc__blocked ac-iconline" role="note">
          <Icon name="alert" size={16} />
          <span>{parts.blocked}</span>
        </div>
      )}
      <div className="rrc__acts">
        {full}
        <DetailsLink item={{ kind: "routine", id: routineId }} className="rrc__link">
          {t("channel.routineCard.open")}
        </DetailsLink>
        {routine?.canManage && routine.active && <PauseButton routine={routine} />}
      </div>
      {open && <RoutineReport text={text} />}
    </div>
  );
}

/** The routine's mark, what it is about and when it runs. */
function Head({ title, routine }: { title: string; routine: Routine | null }) {
  const when = useWhen();
  return (
    <div className="rrc__head">
      <Icon name="routines" size={16} className="rrc__mark" />
      <span className="rrc__title">
        <b>{title}</b>
        {routine && <span className="rrc__when">{when(routine)}</span>}
      </span>
    </div>
  );
}

/** Why it came: who set it up, and when. */
function Why({ routine }: { routine: Routine }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const date = new Date(routine.createdAt).toLocaleDateString(i18n.language, { day: "numeric", month: "short" });
  const by = routine.createdByUserId;
  if (!by) return null;
  const line =
    by === me.user.id
      ? t("channel.routineCard.whyYou", { date })
      : t("channel.routineCard.whyOther", { date, name: dir.memberById.get(by)?.name ?? t("channel.unknownPerson") });
  return <p className="rrc__why">{line}</p>;
}

function PauseButton({ routine }: { routine: Routine }) {
  const { t } = useTranslation();
  const controls = useRoutineControls(routine);
  return (
    <Button size="sm" variant="ghost" loading={controls.action.isPending} onClick={() => controls.setActive(false)}>
      {t("channel.routineCard.pause")}
    </Button>
  );
}
