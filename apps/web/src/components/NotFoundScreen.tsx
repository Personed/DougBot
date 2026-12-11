import { brandName, subscribeBrand } from "@talos/i18n/brand";
import { Button } from "@talos/ui/boot";
import { Link } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import "./not-found.css";

// The address that leads nowhere: a dark office where only the monitor's "404" glows. A click on the ceiling lamp turns
// the room's light on with a fluorescent flicker, and the product's name shows on the back wall. HTML and CSS only: the
// switch is a checkbox and its label is the lamp, so the page needs no script to come alive.
export function NotFoundScreen() {
  const { t } = useTranslation();
  const brand = useSyncExternalStore(subscribeBrand, brandName, brandName);
  return (
    <div className="nf" data-theme="dark">
      <h1 className="ac-visually-hidden">{t("empty.notFoundTitle")}</h1>
      <input type="checkbox" id="nf-light" className="nf__switch" />
      <div className="nf__scene">
        <div className="nf__room" aria-hidden="true">
          <div className="nf__wall" />
          <div className="nf__ceiling" />
          <div className="nf__floor" />
          <div className="nf__far" />
          <div className="nf__word">{brand}</div>
          <div className="nf__pillar nf__pillar--l2" />
          <div className="nf__pillar nf__pillar--r2" />
          <div className="nf__booth nf__booth--3" />
          <div className="nf__booth nf__booth--4" />
          <div className="nf__booth nf__booth--1" />
          <div className="nf__booth nf__booth--2" />
          <div className="nf__pillar nf__pillar--l" />
          <div className="nf__pillar nf__pillar--r" />
          <div className="nf__side nf__side--l" />
          <div className="nf__side nf__side--r" />
        </div>

        <div className="nf__ceiling-glow" aria-hidden="true" />
        <div className="nf__pool" aria-hidden="true" />
        <div className="nf__desk-shadow" aria-hidden="true" />

        <div className="nf__leg nf__leg--b" aria-hidden="true" />
        <div className="nf__skirt" aria-hidden="true" />
        <div className="nf__drawers" aria-hidden="true" />
        <div className="nf__leg nf__leg--a" aria-hidden="true" />
        <div className="nf__leg nf__leg--c" aria-hidden="true" />
        <div className="nf__top" aria-hidden="true" />
        <div className="nf__edge" aria-hidden="true" />
        <div className="nf__cable" aria-hidden="true" />
        <div className="nf__stand" aria-hidden="true" />
        <div className="nf__monitor" aria-hidden="true" />
        <div className="nf__keyboard" aria-hidden="true" />

        <div className="nf__rod nf__rod--c" aria-hidden="true" />
        <div className="nf__rod nf__rod--d" aria-hidden="true" />
        <div className="nf__seat" aria-hidden="true" />
        <div className="nf__back" aria-hidden="true" />
        <div className="nf__rod nf__rod--a" aria-hidden="true" />
        <div className="nf__rod nf__rod--b" aria-hidden="true" />

        <div className="nf__beam" aria-hidden="true" />
        <div className="nf__vignette" aria-hidden="true" />

        <div className="nf__dark" aria-hidden="true" />
        <div className="nf__ghost" aria-hidden="true" />
        <div className="nf__glow" aria-hidden="true" />
        <div className="nf__screen" aria-hidden="true">
          <span>404</span>
        </div>

        <label className="nf__lamp" htmlFor="nf-light">
          <span className="ac-visually-hidden">{t("empty.lightSwitch")}</span>
        </label>
        <div className="nf__tube" aria-hidden="true" />
      </div>

      <div className="nf__foot">
        <p>{t("empty.notFoundText")}</p>
        <Button variant="primary" asChild>
          <Link to="/">{t("empty.goHome")}</Link>
        </Button>
      </div>
    </div>
  );
}
