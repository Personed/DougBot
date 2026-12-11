import { instanceQuery, useDesktopLatest } from "@talos/client";
import { formatBytes } from "@talos/client/lib/files";
import { downloadHref, phoneOf } from "@talos/client/lib/machines";
import { PHONE_STORES } from "@talos/client/lib/phone-stores";
import { appPairsWith, serverHost } from "@talos/client/lib/server";
import { Button, DougMark, Icon, Logo, ProviderLogo, Segmented } from "@talos/ui";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useBuildName } from "@/components/devices/parts";
import { buildTarget, INSTALL_SYSTEMS, InstallSteps, type InstallSystem, macChecked } from "@/components/install/guide";
import { LanguageSelect } from "@/components/LanguageSelect";
import { DownloadSky } from "@/components/Sky";
import { useDesktopHere } from "@/hooks/useDesktopHere";
import { useDocumentTitle } from "@/lib/desktop";

/**
 * `/download`, public on every server (ADR 0036 §10). On a phone or a tablet, the phone app (`PhoneDownload`), unless
 * the address asks for a computer's system. On a computer: the app's newest build for this computer's system, why the
 * system asks the first time while the app is in beta, and each step with its drawing. The system switch shows the
 * other systems' steps and download; Windows and Linux also come for ARM64 (a link switches), and a link under the
 * download gets the Android APK while the server offers one (`ANDROID_APK_URL`). `initial` and
 * `initialArm` come from `?system=` and `?arch=arm64`; otherwise the computer's own.
 */
export function DownloadPage({ initial, initialArm }: { initial?: InstallSystem; initialArm?: boolean }) {
  const { t, i18n } = useTranslation();
  const here = useDesktopHere();
  const buildName = useBuildName();
  const [picked, setPicked] = useState<InstallSystem | undefined>(initial);
  const [armPicked, setArmPicked] = useState<boolean | undefined>(initialArm);
  const hereSystem: InstallSystem = here?.target === "darwin" ? "mac" : (here?.target ?? "mac");
  const system = picked ?? hereSystem;
  const arm = system !== "mac" && (armPicked ?? (system === hereSystem && here?.arch === "aarch64"));
  const target = buildTarget({ system, arm });
  const build = useDesktopLatest(target.target, target.arch);
  const release = build.data ?? null;
  const name = buildName({ target: target.target, arm });
  const instance = useQuery(instanceQuery(useApi())).data;
  const androidApk = instance?.androidApk ?? null;
  const phone = typeof navigator === "undefined" ? null : phoneOf(navigator.userAgent, navigator.maxTouchPoints);
  const hero = useRef<HTMLElement>(null);
  useDocumentTitle(t("install.page.docTitle"));
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  if (phone && !initial) return <PhoneDownload phone={phone} />;

  return (
    <div className="dlp">
      <DownloadSky clear={() => [hero.current]} />
      <DownloadBar />
      <main className="dlp__main">
        <section className="dlp__hero" ref={hero}>
          <DougMark size={76} className="dlp__icon" />
          <div>
            <h1>
              {t("install.page.title")}
              <span className="dlp__beta">
                <Icon name="bolt" size={14} />
                {t("install.page.beta")}
              </span>
            </h1>
            <p>{t("install.page.text")}</p>
          </div>
          <div className="dlp__get">
            {release ? (
              <>
                <Button asChild size="lg" variant="primary">
                  <a href={downloadHref(release.url, origin)} download>
                    <Icon name="download" />
                    {t("devices.downloadFor", { system: name })}
                  </a>
                </Button>
                <small>
                  {release.size
                    ? t("install.page.versionSize", {
                        version: release.version,
                        size: formatBytes(i18n.language, release.size),
                      })
                    : t("install.page.version", { version: release.version })}
                </small>
              </>
            ) : build.isPending ? (
              <Button size="lg" variant="primary" icon="download" loading disabled>
                {t("devices.downloadFor", { system: name })}
              </Button>
            ) : (
              <p className="dlp__get-note">
                {build.isError ? t("install.page.unavailable") : t("install.page.soon", { system: name })}
              </p>
            )}
            {system !== "mac" && (
              <button type="button" className="ac-link dlp__arch" onClick={() => setArmPicked(!arm)}>
                {arm ? t("install.page.useX64") : t("install.page.useArm")}
              </button>
            )}
            {androidApk && (
              <a className="ac-link dlp__arch" href={androidApk} download>
                {t("appsDownload.apkLink")}
              </a>
            )}
          </div>
        </section>

        <section className="dlp__why" aria-labelledby="dlp-why">
          <Icon name="shield" size={20} />
          <div>
            <h2 id="dlp-why">{t("install.page.whyTitle")}</h2>
            <p>{t(system === "mac" && macChecked(release) ? "install.page.whyTextChecked" : "install.page.whyText")}</p>
            <ul className="dlp__marks">
              <li>
                <Icon name="check" size={16} />
                {t("install.page.openSource")}
              </li>
              <li>
                <Icon name="check" size={16} />
                {t("install.page.onlyHere")}
              </li>
              <li>
                <Icon name="check" size={16} />
                {t("install.page.signedUpdates")}
              </li>
            </ul>
          </div>
        </section>

        <section aria-labelledby="dlp-steps">
          <div className="dlp__guide-head">
            <h2 id="dlp-steps">{t("install.page.installOn", { system: name })}</h2>
            <Segmented
              size="sm"
              label={t("install.page.system")}
              value={system}
              onValueChange={(s) => {
                setPicked(s);
                setArmPicked(undefined);
              }}
              options={INSTALL_SYSTEMS.map((s) => ({
                value: s,
                label: t(`machines.os.${buildTarget({ system: s, arm: false }).target}`),
              }))}
            />
          </div>
          <InstallSteps key={`${system}-${arm}`} build={{ system, arm }} release={release} />
        </section>
      </main>
    </div>
  );
}

function DownloadBar() {
  const { t } = useTranslation();
  return (
    <header className="dlp__bar">
      <Link to="/" aria-label={t("legal.home")}>
        <Logo size={24} />
      </Link>
      <span className="dlp__bar-end">
        <LanguageSelect signedIn={false} align="end" />
        <Button asChild size="sm" variant="ghost">
          <Link to="/">{t("install.page.open")}</Link>
        </Button>
      </span>
    </header>
  );
}

/**
 * `/download` on a phone or a tablet: the app this device takes as the one button (Android: the APK this server offers;
 * iPhone: the App Store, else this server's TestFlight invitation), else why there is none, then what to type in it. The phone app opens https
 * servers only, and says so here in place of an address it would refuse.
 */
function PhoneDownload({ phone }: { phone: "ios" | "android" }) {
  const { t } = useTranslation();
  const instance = useQuery(instanceQuery(useApi())).data;
  const hero = useRef<HTMLElement>(null);
  useDocumentTitle(t("install.page.docTitle"));
  const address = instance?.url ?? (typeof window === "undefined" ? "" : window.location.origin);
  const testflight = instance?.testflight ?? null;
  const apk = instance?.androidApk ?? null;
  const offered = phone === "android" ? apk !== null : PHONE_STORES.appStore !== null || testflight !== null;
  return (
    <div className="dlp">
      <DownloadSky clear={() => [hero.current]} />
      <DownloadBar />
      <main className="dlp__main">
        <section className="dlp__hero" ref={hero}>
          <DougMark size={76} className="dlp__icon" />
          <div>
            <h1>{t("install.page.phoneTitle")}</h1>
            <p>{t("install.page.phoneText")}</p>
          </div>
          <div className="dlp__get">
            {!instance ? (
              <Button size="lg" variant="primary" icon="download" loading disabled>
                {t("install.page.phoneTitle")}
              </Button>
            ) : phone === "android" && apk ? (
              <>
                <Button asChild size="lg" variant="primary">
                  <a href={apk} download>
                    <ProviderLogo id="android" size="xs" />
                    {t("appsDownload.apkLink")}
                  </a>
                </Button>
                <p className="dlp__get-note">{t("install.page.phoneApkHow")}</p>
              </>
            ) : phone === "ios" && PHONE_STORES.appStore ? (
              <Button asChild size="lg" variant="primary">
                <a href={PHONE_STORES.appStore} target="_blank" rel="noopener noreferrer">
                  <ProviderLogo id="apple" size="xs" />
                  {t("appsDownload.appStore")}
                </a>
              </Button>
            ) : phone === "ios" && testflight ? (
              <>
                <Button asChild size="lg" variant="primary">
                  <a href={testflight.url} target="_blank" rel="noopener noreferrer">
                    <ProviderLogo id="apple" size="xs" />
                    {t("appsDownload.openInvite")}
                  </a>
                </Button>
                <p className="dlp__get-note">{t("install.page.phoneTestflightHow", { code: testflight.code })}</p>
              </>
            ) : (
              <p className="dlp__get-note">
                {t(phone === "android" ? "install.page.phoneNoAndroid" : "install.page.phoneNoIos")}
              </p>
            )}
            {instance && offered && !instance.cloud && (
              <p className="dlp__get-note">
                {appPairsWith(address) ? (
                  <Trans
                    i18nKey="install.page.phoneServer"
                    values={{ host: serverHost(address) }}
                    components={[<b key="host" />]}
                  />
                ) : (
                  t("install.page.phoneNeedsHttps")
                )}
              </p>
            )}
            <Button asChild variant="ghost">
              <Link to="/">{t("install.page.phoneBrowser")}</Link>
            </Button>
          </div>
        </section>
        <p className="dlp__get-note">{t("install.page.phoneComputer")}</p>
      </main>
    </div>
  );
}
