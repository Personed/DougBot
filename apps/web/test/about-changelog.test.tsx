import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { CHANGELOG } from "@talos/client/lib/changelog";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ABOUT_CHANGELOG_INITIAL } from "@/components/AboutSettings";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const openAbout = async () => {
  const state = seedState({
    authConfig: { cloud: false },
    instance: { version: "2026.12.11-153b2b2", sourceUrl: "https://git.example.com/talos" },
  });
  await renderApp(`/org/${ORG_ID}/settings/about`, { api: createFakeApi(state) });
  await settle(6);
};

describe("Sobre o TALOS — update history", () => {
  test("renders recent changelog entries below the version footnote and toggles full history", async () => {
    await openAbout();

    const foot = screen().getByRole("region", { name: "Sobre o TALOS" });
    expect(foot.textContent).toContain("Versão 2026.12.11-153b2b2");

    const historyHeading = screen().getByRole("heading", { name: "Histórico de atualizações" });
    const historyCard = historyHeading.closest(".ac-card") as HTMLElement;
    expect(historyCard).toBeTruthy();

    // Initially shows the most recent curated entries in pt-BR.
    expect(historyCard.querySelectorAll(".about-history__row")).toHaveLength(
      Math.min(ABOUT_CHANGELOG_INITIAL, CHANGELOG.length),
    );
    const newest = CHANGELOG[0];
    if (newest) {
      expect(historyCard.textContent).toContain(newest.pt.title);
      expect(historyCard.textContent).toContain(newest.pt.body);
    }

    // Toggle to show all entries, then collapse back.
    if (CHANGELOG.length > ABOUT_CHANGELOG_INITIAL) {
      const showAllBtn = within(historyCard).getByRole("button", {
        name: `Ver todas as atualizações (${CHANGELOG.length})`,
      });
      await act(async () => fireEvent.click(showAllBtn));
      expect(historyCard.querySelectorAll(".about-history__row")).toHaveLength(CHANGELOG.length);
      const oldest = CHANGELOG.at(-1);
      if (oldest) expect(historyCard.textContent).toContain(oldest.pt.title);

      const showLessBtn = within(historyCard).getByRole("button", { name: "Mostrar menos" });
      await act(async () => fireEvent.click(showLessBtn));
      expect(historyCard.querySelectorAll(".about-history__row")).toHaveLength(ABOUT_CHANGELOG_INITIAL);
    }
  });

  test("opens UpdatesPanel in place from the history card header", async () => {
    await openAbout();

    const openBtn = screen().getByRole("button", { name: "Abrir novidades" });
    await act(async () => fireEvent.click(openBtn));
    await settle(3);

    const panel = screen().getByRole("complementary", { name: "Novidades" });
    expect(panel).toBeTruthy();
    expect(panel.textContent).toContain(CHANGELOG[0]?.pt.title ?? "");
  });
});
