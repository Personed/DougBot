import { ApiError, instanceQuery, keys } from "@talos/client";
import { formatTimeLeft } from "@talos/client/lib/actions";
import { appPairsWith, connectLink, isLoopback, isTailnet, serverHost } from "@talos/client/lib/server";
import { Alert, Button, Chip, Dialog, DialogBody, PixelSpinner, ProviderLogo, QrCode } from "@talos/ui";
import { useQuery } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useNow } from "@/components/missions/MissionBits";
import { OpenPrefsButton } from "@/components/ThisMac";
import { inDesktopApp } from "@/lib/desktop";

/** A new code this long before the one on screen expires, so a scan never meets an expired one. */
const RENEW_BEFORE_MS = 20_000;

/** Tailscale's app in each phone store. */
const TAILSCALE_STORES = {
  appStore: "https://apps.apple.com/app/tailscale/id1470499037",
  googlePlay: "https://play.google.com/store/apps/details?id=com.tailscale.ipn",
} as const;

/**
 * "Abrir no celular" (Configurações › Sua conta): a QR code that opens the phone app on this server, signed in as this
 * person. Each code works once for a few minutes, and a new one takes its place while the dialog is open.
 */
export function OpenOnPhoneDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("shell.openOnPhone")}
      closeLabel={t("common.close")}
      width={440}
    >
      <DialogBody>{open && <PhoneCode />}</DialogBody>
    </Dialog>
  );
}

function PhoneCode() {
  const { t } = useTranslation();
  const api = useApi();
  const code = useQuery({
    queryKey: keys.phoneSignIn,
    // When it runs out by this computer's clock, counted from its arrival: the server's clock may differ.
    queryFn: async () => {
      const minted = await api.account.phoneSignIn();
      return { ...minted, endsAt: Date.now() + minted.expiresIn * 1000 };
    },
    // Minted fresh each time the dialog opens, never served from cache.
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    // Renewed before it runs out. A hidden tab skips the timer, so coming back renews a code that ran low
    // meanwhile; after a failed renewal, "Tentar de novo" takes over.
    refetchInterval: (q) =>
      q.state.data && !q.state.error ? Math.max(1000, q.state.data.endsAt - RENEW_BEFORE_MS - Date.now()) : false,
    refetchOnWindowFocus: (q) =>
      q.state.data && !q.state.error && q.state.data.endsAt - RENEW_BEFORE_MS <= Date.now() ? "always" : false,
  });
  const now = useNow(code.isSuccess);
  const instance = useQuery(instanceQuery(api)).data;
  const testflight = instance?.testflight ?? null;
  const androidApk = instance?.androidApk ?? null;

  // A server only its own computer answers at (the desktop app's, with access from other devices off): no code
  // would open on the phone, so the way to turn that access on instead. An older server still mints one: its
  // address says the same.
  const localOnly =
    (code.error instanceof ApiError && code.error.code === "phone.local_only") ||
    (code.data !== undefined && isLoopback(code.data.server) && inDesktopApp());
  if (localOnly)
    return (
      <div className="stack-4" style={{ gap: 12 }}>
        <Alert>{t("openOnPhone.localOnly")}</Alert>
        {inDesktopApp() ? (
          <div className="ac-actline">
            <span className="small muted">{t("openOnPhone.localOnlyHere")}</span>
            <OpenPrefsButton tab="servers">{t("machines.thisMac.openServers")}</OpenPrefsButton>
          </div>
        ) : (
          <span className="small muted">{t("openOnPhone.localOnlyHow")}</span>
        )}
      </div>
    );

  // The phone app opens https servers only: at a plain http address, or this computer's own (a self-hosted server
  // set up with no way in from outside), a code would only be refused, so what the server needs instead.
  if (code.data && !appPairsWith(code.data.server))
    return (
      <div className="stack-4" style={{ gap: 12 }}>
        <Alert>{t("openOnPhone.needsHttps", { host: serverHost(code.data.server) })}</Alert>
        <span className="small muted">{t("openOnPhone.needsHttpsHow")}</span>
      </div>
    );

  if (code.isError)
    return (
      <div className="stack-4" style={{ gap: 12 }}>
        <Alert>{t("openOnPhone.failed")}</Alert>
        <Button onClick={() => void code.refetch()}>{t("common.retry")}</Button>
      </div>
    );

  const server = code.data?.server ?? "";
  // Where an Android phone gets the APK: this server's own download page, which offers it to a phone's browser.
  const downloadPage = `${serverHost(server || instance?.url || window.location.origin)}/download`;
  // At a tailnet address the phone reaches that page only with Tailscale on, so Tailscale comes first.
  const tailscaleFirst = isTailnet(server) && androidApk !== null;
  const tailscale = isTailnet(server) && (
    <li>
      {/* One grid cell: loose, each link would take the next cell, the number's narrow column. */}
      <span>
        {t("openOnPhone.stepTailscale")}{" "}
        <a className="ac-link" href={TAILSCALE_STORES.appStore} target="_blank" rel="noreferrer">
          {t("openOnPhone.appStore")}
        </a>
        {" · "}
        <a className="ac-link" href={TAILSCALE_STORES.googlePlay} target="_blank" rel="noreferrer">
          {t("openOnPhone.googlePlay")}
        </a>
      </span>
    </li>
  );
  return (
    <div className="phone-code">
      {/* The square keeps its place while the code is made, with the spinner in it (a tailnet can take a moment). */}
      <div className="phone-code__qr" data-loading={!code.data || undefined}>
        {code.data ? (
          <QrCode text={connectLink(code.data.server, { token: code.data.token })} label={t("openOnPhone.qr")} />
        ) : (
          <PixelSpinner size={24} label={t("openOnPhone.making")} />
        )}
      </div>
      {code.data && (
        <span className="small muted">
          {t("openOnPhone.validFor", { time: formatTimeLeft(Math.max(0, code.data.endsAt - now)) })}
        </span>
      )}
      <ol className="machine-pair__steps small">
        {tailscaleFirst && tailscale}
        <li>
          {/* The phone app is in neither store yet: the iPhone's TestFlight invitation (doug-0055) and the Android
              APK where the server offers them, each saying its system, else each store disabled, with "Em breve". */}
          {testflight || androidApk ? (
            <span className="phone-code__systems">
              <span className="phone-code__step">
                {testflight ? (
                  <>
                    <span>{t("openOnPhone.stepAppTestflight", { code: testflight.code })}</span>
                    <Button asChild size="sm">
                      <a href={testflight.url} target="_blank" rel="noopener noreferrer">
                        <ProviderLogo id="apple" size="xs" />
                        {t("appsDownload.openInvite")}
                      </a>
                    </Button>
                  </>
                ) : (
                  <span>{t("openOnPhone.stepIphoneSoon")}</span>
                )}
              </span>
              <span className="phone-code__step">
                {androidApk ? (
                  <>
                    <span>
                      <Trans
                        i18nKey="openOnPhone.stepAndroidApk"
                        values={{ page: downloadPage }}
                        components={[<b key="page" />]}
                      />
                    </span>
                    <Button asChild size="sm">
                      <a href={androidApk} download>
                        <ProviderLogo id="android" size="xs" />
                        {t("appsDownload.downloadApk")}
                      </a>
                    </Button>
                  </>
                ) : (
                  <span>{t("openOnPhone.stepAndroidSoon")}</span>
                )}
              </span>
            </span>
          ) : (
            <span className="phone-code__step">
              <span>{t("openOnPhone.stepApp")}</span>
              <span className="row">
                {(["appStore", "googlePlay"] as const).map((store) => (
                  <Button key={store} size="sm" disabled>
                    {t(`openOnPhone.${store}`)}
                    <Chip icon="lock">{t("common.soon")}</Chip>
                  </Button>
                ))}
              </span>
            </span>
          )}
        </li>
        {!tailscaleFirst && tailscale}
        <li>{t("openOnPhone.stepScan")}</li>
      </ol>
      <span className="small muted">{t("openOnPhone.private")}</span>
    </div>
  );
}
