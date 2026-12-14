import { Button, EmptyState } from "@talos/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHost } from "./app";
import { IPHONE_SETUP_PREF } from "./control/devices";
import { PAIR_OFFER_PREF, type PairTarget, targetKey } from "./control/pair";
import { PERMISSION_ASK_PREF, PREPARE_PREF } from "./control/permissions";
import { readPref, useOnShown, writePref } from "./hooks";
import type { WindowName } from "./host/types";
import { FirstRun } from "./windows/FirstRun";
import { IphoneSetup } from "./windows/IphoneSetup";
import { Framed, PairOffer, PermissionAskSheet, type PermissionResumed, Prepare } from "./windows/Pair";
import { Pointer } from "./windows/Pointer";

export { WindowError } from "./WindowError";

const LazyNotch = lazy(() => import("./windows/Notch").then((m) => ({ default: m.Notch })));
const LazyPopover = lazy(() => import("./windows/Popover").then((m) => ({ default: m.Popover })));
const LazyPrefs = lazy(() => import("./windows/Prefs").then((m) => ({ default: m.Prefs })));

/** One bundle, four windows: each secondary window lazy-loads so small helper panels stay lightweight. */
export function WindowView({ name }: { name: WindowName }) {
  useEffect(() => {
    document.body.dataset.window = name;
  }, [name]);
  if (name === "welcome") return <Welcome />;
  if (name === "prefs") {
    return (
      <Suspense fallback={null}>
        <LazyPrefs />
      </Suspense>
    );
  }
  if (name === "notch") {
    return (
      <Suspense fallback={null}>
        <LazyNotch />
      </Suspense>
    );
  }
  if (name === "pointer") return <Pointer />;
  return (
    <Suspense fallback={null}>
      <LazyPopover />
    </Suspense>
  );
}

type PrepareFor = { org: string; server: string; resumed?: boolean };

/**
 * Preferences asked for the iPhone setup (`IPHONE_SETUP_PREF`), the popover offers this computer to a workspace
 * (`PAIR_OFFER_PREF`), prepares this Mac after the site paired it (`PREPARE_PREF`) or asks for an OS permission an
 * agent's work waits on (`PERMISSION_ASK_PREF`), each cleared once it shows: there, else the first run. A Prepare
 * step or a permission's sheet macOS quit the app in the middle of comes back first (`resumed`).
 */
function Welcome() {
  const host = useHost();
  const [iphone, setIphone] = useState(() => readPref(IPHONE_SETUP_PREF, false));
  const [offer, setOffer] = useState(() => readPref<PairTarget | null>(PAIR_OFFER_PREF, null));
  const [prepare, setPrepare] = useState(() => readPref<PrepareFor | null>(PREPARE_PREF, null));
  const [permission, setPermission] = useState(() => readPref(PERMISSION_ASK_PREF, false));
  const [reopened, setReopened] = useState<PermissionResumed | null>(null);
  // Until the app says whether a setup waits: nothing, so the first run never flashes before it.
  const [resuming, setResuming] = useState(true);
  useEffect(() => {
    let live = true;
    host
      .setupState()
      .then((s) => {
        if (!live || !s?.resumed) return;
        if (s.step === "prepare") setPrepare({ org: s.org, server: s.server, resumed: true });
        if (s.step === "permission") {
          setReopened({ permission: s.permission, ...(s.agent ? { agent: s.agent } : {}) });
          setPermission(true);
        }
      })
      .catch(() => {})
      .finally(() => live && setResuming(false));
    return () => {
      live = false;
    };
  }, [host]);
  useEffect(() => {
    if (iphone) writePref(IPHONE_SETUP_PREF, false);
  }, [iphone]);
  useEffect(() => {
    if (offer) writePref(PAIR_OFFER_PREF, null);
  }, [offer]);
  useEffect(() => {
    if (prepare) writePref(PREPARE_PREF, null);
  }, [prepare]);
  useEffect(() => {
    if (permission) writePref(PERMISSION_ASK_PREF, false);
  }, [permission]);
  // Cleared here too: asked again while it already shows, the state doesn't change and the effect wouldn't run.
  useOnShown("welcome", () => {
    const asked = readPref<PairTarget | null>(PAIR_OFFER_PREF, null);
    if (asked) {
      writePref(PAIR_OFFER_PREF, null);
      setOffer(asked);
    }
    if (readPref(PERMISSION_ASK_PREF, false)) {
      writePref(PERMISSION_ASK_PREF, false);
      setPermission(true);
    }
    const ready = readPref<PrepareFor | null>(PREPARE_PREF, null);
    if (ready) {
      writePref(PREPARE_PREF, null);
      setPrepare(ready);
    }
    if (!readPref(IPHONE_SETUP_PREF, false)) return;
    writePref(IPHONE_SETUP_PREF, false);
    setIphone(true);
  });
  const hide = () => void host.hideWindow("welcome").catch(() => {});
  if (iphone) return <IphoneSetup onClose={hide} />;
  if (permission)
    return (
      <Framed>
        <PermissionAskSheet
          {...(reopened ? { resumed: reopened } : {})}
          onClose={() => {
            setPermission(false);
            setReopened(null);
            hide();
          }}
        />
      </Framed>
    );
  if (prepare)
    return (
      <Framed>
        <Prepare
          key={`${prepare.server} ${prepare.org}`}
          org={prepare.org}
          server={prepare.server}
          resumed={prepare.resumed}
          onClose={() => {
            setPrepare(null);
            hide();
          }}
        />
      </Framed>
    );
  if (resuming) return null;
  if (offer)
    return (
      <PairOffer
        key={targetKey(offer)}
        target={offer}
        onClose={() => {
          setOffer(null);
          hide();
        }}
      />
    );
  return <FirstRun />;
}
