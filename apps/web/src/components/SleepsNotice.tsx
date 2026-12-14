import { instanceQuery } from "@talos/client";
import { appDocsUrl } from "@talos/i18n/docs";
import { Button, ComputerPortrait, Icon } from "@talos/ui";
import type { ComputerKind } from "@talos/ui/computer/portrait";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import "./sleeps-notice.css";

/** The help page that moves a server from this computer to one that stays on. */
export const MOVE_TO_SERVER_URL = appDocsUrl("install-on-a-server");

/** The kind of computer this browser runs on: the one the server shares when the desktop app runs it here. */
export function thisComputerKind(userAgent: string): ComputerKind {
  if (/Mac/i.test(userAgent)) return "mac";
  if (/Win/i.test(userAgent)) return "windows";
  return "linux";
}

/**
 * "Suas rotinas param quando este computador dorme" (docs/adr/doug-0154-start-here.md): on a server the desktop app
 * runs on a person's own computer (`personalComputer`), once there are routines, the two places side by side (this
 * computer stops when it sleeps, a server never does) and the way to move. "Agora não" hides it for good in this
 * browser.
 */
export function SleepsNotice() {
  const { t } = useTranslation();
  const instance = useQuery(instanceQuery(useApi()));
  const [hidden, setHidden] = useState(() => storage.get(STORAGE_KEYS.sleepsNotice) === "1");
  if (hidden || !instance.data?.personalComputer) return null;
  const hide = () => {
    storage.set(STORAGE_KEYS.sleepsNotice, "1");
    setHidden(true);
  };
  return (
    <section className="ac-card sleeps" aria-labelledby="sleeps-title">
      <div className="sleeps__places">
        <Place
          kind={thisComputerKind(navigator.userAgent)}
          on={false}
          name={t("routines.sleeps.here")}
          state={t("routines.sleeps.hereState")}
        />
        <Icon name="arrowRight" size={20} className="sleeps__arrow" />
        <Place kind="linux" on name={t("routines.sleeps.server")} state={t("routines.sleeps.serverState")} />
      </div>
      <div className="sleeps__words">
        <h2 id="sleeps-title" className="ac-card__title">
          {t("routines.sleeps.title")}
        </h2>
        <p className="sleeps__text">{t("routines.sleeps.text")}</p>
      </div>
      <div className="ac-acts">
        <Button variant="primary" icon="external" onClick={() => window.open(MOVE_TO_SERVER_URL, "_blank", "noopener")}>
          {t("routines.sleeps.move")}
        </Button>
        <Button variant="ghost" onClick={hide}>
          {t("routines.sleeps.later")}
        </Button>
      </div>
    </section>
  );
}

function Place({ kind, on, name, state }: { kind: ComputerKind; on: boolean; name: string; state: string }) {
  return (
    <div className="sleeps__place" data-on={on}>
      <ComputerPortrait kind={kind} state={on ? "online" : "offline"} />
      <span className="sleeps__label">
        <b>{name}</b>
        <span className="sleeps__state">
          <span className="sleeps__dot" aria-hidden="true" />
          {state}
        </span>
      </span>
    </div>
  );
}
