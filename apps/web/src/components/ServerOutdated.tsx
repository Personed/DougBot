import type { ServerUpdateNotice } from "@talos/client";
import { hiddenKey, latestLabel, versionLabel } from "@talos/client/lib/server-outdated";
import { Button, codeAndBold, Dialog, DialogBody, DialogFooter, GroupHeading, Icon } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { CommandBlock } from "./machine-bits";

/**
 * A newer TALOS server is out (docs/adr/doug-0071-outdated-server-notice.md): a line on top of the work area for
 * whoever owns or configures a workspace here, until the server is updated. "Como atualizar" opens the one command and
 * the guide. On a phone it is one line (the short words, the button beside them). Hidden, it stays hidden until the page loads again (in memory only, so it can't be hidden for good).
 */
export function ServerOutdatedBanner() {
  const notice = useOrg().me.updateAvailable;
  return notice ? <Outdated notice={notice} /> : null;
}

/** The newer versions hidden since the page loaded: the next load shows them again. */
const hiddenNow = new Set<string>();

export function Outdated({ notice }: { notice: ServerUpdateNotice }) {
  const { t, i18n } = useTranslation();
  const key = hiddenKey(notice);
  const [hidden, setHidden] = useState(() => hiddenNow.has(key));
  const [open, setOpen] = useState(false);
  if (hidden) return null;
  const hide = () => {
    hiddenNow.add(key);
    setHidden(true);
  };
  return (
    <section className="outages" aria-label={t("serverOutdated.label")}>
      <div className="outage hold-banner server-outdated" role="status">
        <Icon name="update" size={20} className="outage__icon" />
        <span className="outage__text">
          <b className="server-outdated__title">
            {t("serverOutdated.title", { version: latestLabel(notice, i18n.language) })}
          </b>
          <b className="server-outdated__short" aria-hidden="true">
            {t("serverOutdated.label")}
          </b>
          <span>{t("serverOutdated.sub")}</span>
        </span>
        <span className="outage__acts">
          <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
            {t("serverOutdated.howTo")}
          </Button>
        </span>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="close"
          className="outage__close"
          aria-label={t("serverOutdated.hide")}
          onClick={hide}
        />
      </div>
      {open && <HowToUpdate notice={notice} onClose={() => setOpen(false)} />}
    </section>
  );
}

function HowToUpdate({ notice, onClose }: { notice: ServerUpdateNotice; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const current = versionLabel(notice.current);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("serverOutdated.dialogTitle")}
      subtitle={
        current
          ? t("serverOutdated.fromTo", { from: current, to: latestLabel(notice, i18n.language) })
          : latestLabel(notice, i18n.language)
      }
      description={codeAndBold(t(notice.howTo.pinned ? "serverOutdated.runPinned" : "serverOutdated.run"))}
      closeLabel={t("common.close")}
      width={480}
    >
      <DialogBody className="server-update">
        <CommandBlock command={notice.howTo.command} labelled />
        <p>{t("serverOutdated.kept")}</p>
        {notice.notes.length > 0 && (
          <section className="server-update__changes">
            <GroupHeading title={t("serverOutdated.news")} level={3} />
            <ul>
              {notice.notes.map((line, i) => (
                // Commit subjects repeat at times: the place keeps the key unique.
                // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list read once
                <li key={i}>{line}</li>
              ))}
            </ul>
          </section>
        )}
      </DialogBody>
      <DialogFooter>
        {notice.howTo.guideUrl && (
          <Button asChild>
            <a href={notice.howTo.guideUrl} target="_blank" rel="noreferrer">
              {t("serverOutdated.guide")}
            </a>
          </Button>
        )}
        <Button type="button" variant="primary" onClick={onClose}>
          {t("common.close")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
