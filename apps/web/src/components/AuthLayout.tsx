import { isAppLocale } from "@talos/i18n/locale";
import { Logo } from "@talos/ui/boot";
import { lazy, type ReactNode, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { detectedLocale, locales, readLocaleState } from "@/i18n";
import { useAfterBoot } from "@/lib/after-boot";
import "./auth.css";

const LazyAuthHorizon = lazy(() => import("@/components/AuthHorizon").then((m) => ({ default: m.AuthHorizon })));
const LazyLanguageSelect = lazy(() =>
  import("@/components/LanguageSelect").then((m) => ({ default: m.LanguageSelect })),
);

function AuthLanguageSelect() {
  const { t, i18n } = useTranslation();
  const [activated, setActivated] = useState(false);
  const { stored } = readLocaleState();
  const code = stored && stored !== "auto" ? stored : isAppLocale(i18n.language) ? i18n.language : detectedLocale();
  const label = locales.find((l) => l.code === code)?.label ?? code;
  if (activated) {
    return (
      <Suspense fallback={null}>
        <LazyLanguageSelect signedIn={false} align="end" />
      </Suspense>
    );
  }
  return (
    <div className="ac-select ac-select--sm">
      <button
        type="button"
        className="ac-select__trigger"
        aria-label={t("shell.language")}
        onPointerEnter={() => void import("@/components/LanguageSelect")}
        onFocus={() => setActivated(true)}
        onClick={() => setActivated(true)}
      >
        <span className="ac-select__value">
          <span className="ac-select__text">{label}</span>
        </span>
        <svg className="ac-select__chev" viewBox="0 0 20 20" aria-hidden="true">
          <path d="m6 8 4 4 4-4" />
        </svg>
      </button>
    </div>
  );
}

/**
 * Sign in, sign up and new password: one calm question at a time in a narrow
 * column, the logo on top, the language beside it (signed out: the next sign-in sends it) and the sky's horizon at
 * the bottom. `languages={false}` for a signed-in screen in that look, already in the person's language.
 */
export function AuthShell({ children, languages = true }: { children: ReactNode; languages?: boolean }) {
  const { t } = useTranslation();
  const col = useRef<HTMLElement>(null);
  const horizonReady = useAfterBoot();
  return (
    <div className="auth">
      <div className="auth__drag" data-tauri-drag-region="deep" aria-hidden="true" />
      {horizonReady && (
        <Suspense fallback={null}>
          <LazyAuthHorizon clear={() => [col.current]} />
        </Suspense>
      )}
      <span className="auth__logo">
        <Logo size={24} />
      </span>
      {languages && (
        <span className="auth__lang">
          <AuthLanguageSelect />
        </span>
      )}
      <main className="auth__col" ref={col}>
        <header className="auth__brand">
          <div className="auth__wordmark">{t("brand.login.wordmark", { defaultValue: "T A L O S" })}</div>
          <p className="auth__tagline">
            {t("brand.login.tagline", { defaultValue: "AUTONOMOUS INTELLIGENCE SYSTEM" })}
          </p>
        </header>
        {children}
      </main>
      <footer className="auth__footer">
        {t("brand.login.footer", { defaultValue: "TALOS // Autonomous Intelligence Engine" })}
      </footer>
    </div>
  );
}

/** Centered card of the invitation and onboarding pages. */
export function CenteredLayout({ narrow, children }: { narrow?: boolean; children: ReactNode }) {
  return (
    <div className="center">
      <Logo size={24} />
      <main className={narrow ? "center__card center__card--narrow" : "center__card"}>{children}</main>
    </div>
  );
}
