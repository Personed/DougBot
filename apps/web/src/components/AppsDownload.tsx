import { instanceQuery } from "@talos/client";
import { formatBytes } from "@talos/client/lib/files";
import { PHONE_STORES } from "@talos/client/lib/phone-stores";
import { appPairsWith, serverHost } from "@talos/client/lib/server";
import { Button, Card, ComputerPortrait, Icon, type PortraitKind, ProviderLogo } from "@talos/ui";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { DownloadButtons, useDesktopDownloads } from "@/components/devices/parts";
import { OpenOnPhoneDialog } from "@/components/OpenOnPhone";
import { useDesktopHere } from "@/hooks/useDesktopHere";
import { inDesktopApp } from "@/lib/desktop";
import "./apps-download.css";

/** TestFlight in the App Store: the iPhone app's beta opens there (docs/adr/doug-0055-plug-and-play-install.md). */
const TESTFLIGHT_APP = "https://apps.apple.com/app/testflight/id899247664";

/** The iPhone app's TestFlight link and code this server offers (`IOS_TESTFLIGHT_URL`), and its own address. */
export function useIphoneBeta() {
  const instance = useQuery(instanceQuery(useApi())).data;
  return {
    testflight: instance?.testflight ?? null,
    androidApk: instance?.androidApk ?? null,
    host: serverHost(instance?.url ?? window.location.origin),
    // The phone apps open https servers only, never this computer's own address.
    pairs: appPairsWith(instance?.url ?? window.location.origin),
    cloud: instance?.cloud === true,
  };
}

/**
 * Configurações › Apps do TALOS: the desktop app for the computer this page is open on (its build, version and
 * size, the other systems in a menu, the public `/download` page for the install steps), the iPhone app through
 * TestFlight while the server offers it (doug-0055), the Android APK while the server offers one, and the phone apps
 * once the stores list them. Inside the desktop app, the computer part says so instead of offering it again.
 */
export function AppsDownloadSection() {
  const { t, i18n } = useTranslation();
  const here = useDesktopHere();
  const { latest, mine } = useDesktopDownloads();
  const release = mine ? latest[mine.id].data : null;
  const kind: PortraitKind = here?.target === "windows" ? "windows" : here?.target === "linux" ? "linux" : "mac";
  const inApp = inDesktopApp();
  const beta = useIphoneBeta();
  const stores = [
    { id: "appStore", href: PHONE_STORES.appStore, mark: "apple" },
    { id: "googlePlay", href: PHONE_STORES.googlePlay, mark: "android" },
  ].filter((s): s is { id: "appStore" | "googlePlay"; href: string; mark: string } => Boolean(s.href));
  return (
    <div className="gapps">
      <Card padded aria-labelledby="gapps-computer">
        <div className="ac-faceline">
          <ComputerPortrait kind={kind} state="online" />
          <div className="gapps__main">
            <h2 id="gapps-computer" className="gapps__title ac-captop">
              {t("appsDownload.computer")}
            </h2>
            <p className="gapps__text">{t(inApp ? "appsDownload.inApp" : "appsDownload.computerText")}</p>
            {!inApp && (
              <div className="gapps__acts">
                <DownloadButtons primary />
                {release && (
                  <span className="gapps__meta">
                    {release.size
                      ? t("install.page.versionSize", {
                          version: release.version,
                          size: formatBytes(i18n.language, release.size),
                        })
                      : t("install.page.version", { version: release.version })}
                  </span>
                )}
              </div>
            )}
            <a className="ac-link gapps__more" href="/download" target="_blank" rel="noopener noreferrer">
              {t("appsDownload.howTo")}
            </a>
          </div>
        </div>
      </Card>
      {beta.testflight && !PHONE_STORES.appStore && (
        <IphoneBetaCard
          testflight={beta.testflight}
          host={beta.cloud ? null : beta.host}
          pairs={beta.cloud || beta.pairs}
        />
      )}
      {beta.androidApk && !PHONE_STORES.googlePlay && <AndroidApkCard href={beta.androidApk} />}
      {stores.length > 0 && (
        <Card padded aria-labelledby="gapps-phone">
          <div className="ac-faceline">
            <span className="gapps__phones" aria-hidden="true">
              {PHONE_STORES.appStore && <ComputerPortrait kind="iphone" state="online" />}
              {PHONE_STORES.googlePlay && <ComputerPortrait kind="android" state="online" />}
            </span>
            <div className="gapps__main">
              <h2 id="gapps-phone" className="gapps__title ac-captop">
                {t("appsDownload.phone")}
              </h2>
              <p className="gapps__text">{t("appsDownload.phoneText")}</p>
              <div className="gapps__acts">
                {stores.map((s) => (
                  <Button key={s.id} asChild size="sm">
                    <a href={s.href} target="_blank" rel="noopener noreferrer">
                      <ProviderLogo id={s.mark} size="xs" />
                      {t(`appsDownload.${s.id}`)}
                    </a>
                  </Button>
                ))}
              </div>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}

/**
 * The iPhone app before the App Store lists it: TestFlight, the invitation or its code, then this server's address in
 * the app's own words ("Trocar", "No seu servidor"), or "Parear celular" for its QR code, which signs the app in. At an
 * address the app can't open (plain http, this computer's own), what "Parear celular" says instead: nothing to type.
 */
function IphoneBetaCard({
  testflight,
  host,
  pairs,
}: {
  testflight: { url: string; code: string };
  host: string | null;
  pairs: boolean;
}) {
  const { t } = useTranslation();
  const [pairing, setPairing] = useState(false);
  return (
    <Card padded aria-labelledby="gapps-iphone">
      <div className="ac-faceline">
        <ComputerPortrait kind="iphone" state="online" />
        <div className="gapps__main">
          <h2 id="gapps-iphone" className="gapps__title ac-captop">
            {t("appsDownload.iphone")}
          </h2>
          <p className="gapps__text">{t("appsDownload.iphoneText")}</p>
          <ol className="machine-pair__steps small gapps__steps">
            <li>
              <span>
                <Trans
                  i18nKey="appsDownload.stepTestflight"
                  components={[
                    // biome-ignore lint/a11y/useAnchorContent: Trans puts the words inside
                    <a key="app" className="ac-link" href={TESTFLIGHT_APP} target="_blank" rel="noopener noreferrer" />,
                  ]}
                />
              </span>
            </li>
            <li>
              <span>
                <Trans
                  i18nKey="appsDownload.stepInvite"
                  values={{ code: testflight.code }}
                  components={[<b key="code" />]}
                />
              </span>
            </li>
            {/* The Cloud is where the app opens: only another server is typed in (`host` null there). */}
            {host && (
              <li>
                <span>
                  {pairs ? (
                    <Trans i18nKey="appsDownload.stepServer" values={{ host }} components={[<b key="host" />]} />
                  ) : (
                    t("common.joinSentences", {
                      a: t("openOnPhone.needsHttps", { host }),
                      b: t("openOnPhone.needsHttpsHow"),
                    })
                  )}
                </span>
              </li>
            )}
          </ol>
          <div className="gapps__acts">
            <Button asChild size="sm" variant="primary">
              <a href={testflight.url} target="_blank" rel="noopener noreferrer">
                <ProviderLogo id="apple" size="xs" />
                {t("appsDownload.openInvite")}
              </a>
            </Button>
            {/* In the desktop app it also turns access from the phone on, so it stays there whatever the address. */}
            {(pairs || inDesktopApp()) && (
              <Button size="sm" onClick={() => setPairing(true)}>
                {t("shell.openOnPhone")}
              </Button>
            )}
          </div>
        </div>
      </div>
      <OpenOnPhoneDialog open={pairing} onClose={() => setPairing(false)} />
    </Card>
  );
}

/** The Android app before Google Play lists it: the APK this server offers (`ANDROID_APK_URL`). */
function AndroidApkCard({ href }: { href: string }) {
  const { t } = useTranslation();
  return (
    <Card padded aria-labelledby="gapps-android">
      <div className="ac-faceline">
        <ComputerPortrait kind="android" state="online" />
        <div className="gapps__main">
          <h2 id="gapps-android" className="gapps__title ac-captop">
            {t("appsDownload.android")}
          </h2>
          <p className="gapps__text">{t("appsDownload.androidText")}</p>
          <div className="gapps__acts">
            <Button asChild size="sm" variant="primary">
              <a href={href} download>
                <ProviderLogo id="android" size="xs" />
                {t("appsDownload.downloadApk")}
              </a>
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
}

/** Per person on this browser: the Home's card about the apps, once closed or followed, never comes back. */
const nudgeKey = (userId: string) => `talos.appsNudge.${userId}`;

function nudgeSeen(userId: string): boolean {
  try {
    return window.localStorage.getItem(nudgeKey(userId)) === "1";
  } catch {
    return false;
  }
}

/**
 * Início's one line about the apps (docs/adr/doug-0055-plug-and-play-install.md): TALOS on the Mac, Windows and the
 * iPhone, to Configurações › Apps do TALOS. Closed or followed, it is gone on this browser for good.
 */
export function AppsNudge({ orgId, userId }: { orgId: string; userId: string }) {
  const { t } = useTranslation();
  const here = useDesktopHere();
  const [seen, setSeen] = useState(() => nudgeSeen(userId));
  if (seen) return null;
  const done = () => {
    try {
      window.localStorage.setItem(nudgeKey(userId), "1");
    } catch {
      // Private mode: it shows again next time, nothing else breaks.
    }
    setSeen(true);
  };
  const icon = inDesktopApp() ? "phone" : here?.target === "windows" ? "computerWindows" : "computerMac";
  return (
    <section className="home-continue ac-mediarow ac-mediarow--row home-apps" aria-labelledby="home-apps">
      <span className="ac-mediarow__face">
        <Icon name={icon} size={20} />
      </span>
      <span id="home-apps" className="ac-mediarow__head">
        {t("home.apps.title")}
      </span>
      <span className="ac-mediarow__end ac-acts">
        <Link
          className="ac-link"
          to="/org/$orgId/settings/$section"
          params={{ orgId, section: "download" }}
          onClick={done}
        >
          {t("home.apps.action")}
        </Link>
        <Button variant="ghost" size="sm" iconOnly icon="close" aria-label={t("common.close")} onClick={done} />
      </span>
    </section>
  );
}
