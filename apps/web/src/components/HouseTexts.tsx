import { useHouseAway } from "@talos/client";
import { type HouseAway, houseAwayKey, houseNoticeShows, mayAskHouseAgain } from "@talos/client/lib/house-texts";
import { can } from "@talos/client/lib/permissions";
import { Alert, Button, Icon } from "@talos/ui";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";

// A server that has the house's material by reference and not its text now
// (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): the pages that say "from the Doug team" say so, and
// its owner is told on top of the work area, except while the page itself is saying it: the sentence is on screen once.

/** How many places on screen say why the texts are away now. */
let saying = 0;
const listeners = new Set<() => void>();
const tell = () => {
  for (const l of listeners) l();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
/** Counts this place while it says it (`on`); before the paint, so the notice on top never shows beside it. */
function useSayingIt(on: boolean) {
  useLayoutEffect(() => {
    if (!on) return;
    saying++;
    tell();
    return () => {
      saying--;
      tell();
    };
  }, [on]);
}
const useSaidOnPage = () => useSyncExternalStore(subscribe, () => saying > 0);

/** Why the house's text is away, for the page of an agent or a skill made from it; null while it is here. */
export function useHouseAwayHere(house: boolean | undefined): HouseAway | null {
  const { i18n } = useTranslation();
  const { org } = useOrg();
  const { away } = useHouseAway(org.id, i18n.language, Boolean(house));
  return house ? away : null;
}

/**
 * Why the house's text is away, on the page of something made from it, with "Tentar de novo" for who may ask (the
 * notice on top steps aside meanwhile); nothing while it is here.
 */
export function HouseAwayAlert({ house }: { house: boolean | undefined }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const { away, retry, asking } = useHouseAway(org.id, i18n.language, Boolean(house));
  const shown = house ? away : null;
  useSayingIt(Boolean(shown));
  if (!shown) return null;
  return (
    <Alert tone="neutral" className="house-away-alert">
      <span className="ac-actline">
        <span>{t(houseAwayKey(shown))}</span>
        {mayAskHouseAgain(shown, org) && (
          <Button size="sm" loading={asking} onClick={retry}>
            {t("common.retry")}
          </Button>
        )}
      </span>
    </Alert>
  );
}

/** The line of a page about something made from the house's material: whose its text is, or why it's away now. */
export function HouseLine({ house, here }: { house: boolean | undefined; here: string }) {
  const away = useHouseAwayHere(house);
  if (!house) return null;
  return away ? <HouseAwayAlert house /> : <p className="muted">{here}</p>;
}

/** The notice hidden since the page loaded: the next load shows it again while it holds. */
let hiddenNow = false;

/** The owner's notice, with the other standing notices: the Doug team is here without its instructions and skills. */
export function HouseTextsNotice() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const asks = can(org, "manage_agents") && dir.agents.some((a) => a.houseInstructions);
  const { away, retry, asking } = useHouseAway(org.id, i18n.language, asks);
  const [hidden, setHidden] = useState(hiddenNow);
  const said = useSaidOnPage();
  if (!away || hidden || said || !houseNoticeShows(away, org, dir.agents)) return null;
  return (
    <section className="outages" aria-label={t("dougTeam.away.title")}>
      <div className="outage hold-banner house-away" role="status">
        <Icon name="alert" size={20} className="outage__icon" />
        <span className="outage__text">
          <span>{t(houseAwayKey(away))}</span>
        </span>
        {mayAskHouseAgain(away, org) && (
          <span className="outage__acts">
            <Button size="sm" loading={asking} onClick={retry}>
              {t("common.retry")}
            </Button>
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="close"
          className="outage__close"
          aria-label={t("common.close")}
          onClick={() => {
            hiddenNow = true;
            setHidden(true);
          }}
        />
      </div>
    </section>
  );
}
