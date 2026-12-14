import type { DougTeamUnavailable } from "@talos/client";
import { dougUnavailableKey, dougUnavailableTitleKey } from "@talos/client/lib/team-plan";
import { Button, DougMark } from "@talos/ui";
import { useTranslation } from "react-i18next";
import "./team-plan.css";

/**
 * The Doug team on a server that should offer it and can't for now
 * (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): its card where the team would be, not to be picked,
 * saying why and with a way to try again. Never left out in silence, nor another team in its place.
 */
export function DougUnavailable({
  unavailable,
  asking,
  onRetry,
}: {
  unavailable: DougTeamUnavailable;
  asking: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="doug-away">
      <span className="doug-away__face" aria-hidden="true">
        <DougMark size={40} />
      </span>
      <span className="doug-away__text" role="status">
        <b>{t(dougUnavailableTitleKey(unavailable))}</b>
        <span>{t(dougUnavailableKey(unavailable))}</span>
      </span>
      <Button type="button" size="sm" loading={asking} onClick={onRetry}>
        {t("common.retry")}
      </Button>
    </div>
  );
}
