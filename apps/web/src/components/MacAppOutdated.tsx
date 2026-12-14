import { useDesktopLatest } from "@talos/client";
import { Button, Icon } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isNewerVersion, oldMacApp } from "@/lib/desktop";
import { STORAGE_KEYS, storage } from "@/lib/storage";

/**
 * Only inside the older (Tauri) desktop app on a Mac (docs/adr/doug-0104-desktop-electron.md, addendum 2026-12-03): the
 * new app is out and it needs macOS 13, which this app can't tell from the system it runs on, so it says so and
 * sends the person to the download page. Hidden for the version it names until a newer one comes out.
 */
export function MacAppOutdatedBanner() {
  const old = oldMacApp();
  return old ? <Notice current={old.version} /> : null;
}

function Notice({ current }: { current: string | null }) {
  const { t } = useTranslation();
  const latest = useDesktopLatest("darwin", "aarch64").data?.version ?? null;
  const [hiddenFor, setHiddenFor] = useState(() => storage.get(STORAGE_KEYS.macAppNoticeHidden));
  if (!latest || (current && !isNewerVersion(latest, current)) || hiddenFor === latest) return null;
  const hide = () => {
    storage.set(STORAGE_KEYS.macAppNoticeHidden, latest);
    setHiddenFor(latest);
  };
  return (
    <section className="outages" aria-label={t("macAppOutdated.label")}>
      <div className="outage hold-banner server-outdated" role="status">
        <Icon name="download" size={20} className="outage__icon" />
        <span className="outage__text">
          <b className="server-outdated__title">{t("macAppOutdated.title", { version: latest })}</b>
          <b className="server-outdated__short" aria-hidden="true">
            {t("macAppOutdated.label")}
          </b>
          <span>{t("macAppOutdated.sub")}</span>
        </span>
        <span className="outage__acts">
          <Button asChild size="sm" variant="primary">
            <a href={new URL("/download?system=mac", window.location.origin).href} target="_blank" rel="noreferrer">
              {t("macAppOutdated.download")}
            </a>
          </Button>
        </span>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="close"
          className="outage__close"
          aria-label={t("macAppOutdated.hide")}
          onClick={hide}
        />
      </div>
    </section>
  );
}
