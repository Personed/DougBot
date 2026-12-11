import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { UPDATE_NOTES_SHOWN, UpdateCard } from "@/components/UpdateCard";
import { createI18n } from "@/i18n";
import { loadedCommit, updateCard, updateFrom } from "@/lib/release-notes";
import { RELEASE_LOG_ARGS, RELEASE_NOTES_MAX, releaseInfoOf } from "../vite-release-notes";

afterEach(() => {
  cleanup();
  act(() => updateCard.dismiss());
});

const sha = (n: number) => n.toString(16).padStart(8, "a");
const release = (count: number) => ({
  commit: sha(count),
  notes: Array.from({ length: count }, (_, i) => ({ sha: sha(count - i), text: `Novidade ${count - i}` })),
});

describe("the build's notes", () => {
  test("the log's subjects, newest first, without tests, CI and merges", () => {
    const info = releaseInfoOf(
      [
        "dafc4a6b1234567890 Portal: o vídeo em revisão aparece no cartão",
        "1111111122222222 Teste do casamento de clientes do portal",
        "2222222233333333 Merge branch 'main'",
        "3333333344444444 CI: cache do Bun",
        "4444444455555555 Runner: o Chrome abre em segundo plano",
        "",
      ].join("\n"),
    );
    expect(info).toEqual({
      commit: "dafc4a6b",
      notes: [
        { sha: "dafc4a6b", text: "Portal: o vídeo em revisão aparece no cartão" },
        { sha: "44444444", text: "Runner: o Chrome abre em segundo plano" },
      ],
    });
  });

  test("no log, no notes; CI and deploy.sh write the log the build reads", () => {
    expect(releaseInfoOf("")).toBeNull();
    expect(RELEASE_LOG_ARGS).toContain(`-n${RELEASE_NOTES_MAX}`);
    const command = `git ${RELEASE_LOG_ARGS.join(" ").replace("--format=%H %s", "--format='%H %s'")} > release-log.txt`;
    const ci = Bun.file(new URL("../../../.github/workflows/ci.yml", import.meta.url)).text();
    const deploy = Bun.file(new URL("../../../deploy/deploy.sh", import.meta.url)).text();
    return Promise.all([ci, deploy]).then(([ciText, deployText]) => {
      expect(ciText).toContain(command);
      expect(deployText).toContain(command.replace("> ", ">"));
    });
  });
});

describe("what came since this tab's commit", () => {
  test("the notes newer than the tab's, the server's commit and version", () => {
    const update = updateFrom(release(5), sha(2), "1.4.14");
    expect(update).toEqual({
      version: "1.4.14",
      commit: sha(5),
      notes: [
        { sha: sha(5), text: "Novidade 5" },
        { sha: sha(4), text: "Novidade 4" },
        { sha: sha(3), text: "Novidade 3" },
      ],
    });
  });

  test("a tab older than the notes kept sees all of them; the same commit sees none", () => {
    expect(updateFrom(release(4), "ffffffff", null)?.notes).toHaveLength(4);
    expect(updateFrom(release(4), null, null)?.notes).toHaveLength(4);
    expect(updateFrom({ commit: sha(4), notes: [] }, sha(4), null)?.notes).toEqual([]);
  });

  test("a file that isn't the release's is no update (an older server answers index.html)", () => {
    expect(updateFrom("<!doctype html>", sha(1), null)).toBeNull();
    expect(updateFrom({ commit: 1, notes: [] }, sha(1), null)).toBeNull();
    expect(
      updateFrom({ commit: sha(1), notes: [{ sha: 1 }, null, { sha: sha(1), text: "Ok" }] }, null, null)?.notes,
    ).toEqual([{ sha: sha(1), text: "Ok" }]);
  });

  test("the page's commit comes from index.html's meta", () => {
    expect(loadedCommit()).toBeNull();
    const meta = document.createElement("meta");
    meta.name = "talos-commit";
    meta.content = "dafc4a6b";
    document.head.append(meta);
    expect(loadedCommit()).toBe("dafc4a6b");
    meta.remove();
  });
});

describe("the card", () => {
  const draw = (reload = () => {}) =>
    render(
      <I18nextProvider i18n={createI18n("pt-BR")}>
        <UpdateCard reload={reload} />
      </I18nextProvider>,
    );

  test("nothing until an update is ready", () => {
    draw();
    expect(document.querySelector(".ac-update")).toBeNull();
  });

  test("title, version and commit, three notes, then all of them", () => {
    draw();
    act(() => updateCard.show({ version: "1.4.14", commit: "dafc4a6b", ...{ notes: release(39).notes } }));
    expect(within(document.body).getByText("Atualização pronta")).toBeTruthy();
    expect(within(document.body).getByText("1.4.14 · dafc4a6b")).toBeTruthy();
    expect(within(document.body).getByText("Novo")).toBeTruthy();
    expect(document.querySelectorAll(".ac-update__notes li")).toHaveLength(UPDATE_NOTES_SHOWN);
    fireEvent.click(within(document.body).getByRole("button", { name: /Mostrar todas as 39/ }));
    expect(document.querySelectorAll(".ac-update__notes li")).toHaveLength(39);
    fireEvent.click(within(document.body).getByRole("button", { name: /Mostrar menos/ }));
    expect(document.querySelectorAll(".ac-update__notes li")).toHaveLength(UPDATE_NOTES_SHOWN);
  });

  test("few notes need no 'Mostrar todas'; no notes, no 'Novo'", () => {
    draw();
    act(() => updateCard.show({ version: null, commit: "dafc4a6b", notes: release(2).notes }));
    expect(within(document.body).queryByRole("button", { name: /Mostrar todas/ })).toBeNull();
    expect(within(document.body).getByText("dafc4a6b")).toBeTruthy();
    act(() => updateCard.show({ version: null, commit: "dafc4a6b", notes: [] }));
    expect(within(document.body).queryByText("Novo")).toBeNull();
  });

  test("Recarregar reloads, Depois puts it away", () => {
    let reloads = 0;
    draw(() => reloads++);
    act(() => updateCard.show({ version: "1.4.14", commit: "dafc4a6b", notes: release(1).notes }));
    fireEvent.click(within(document.body).getByRole("button", { name: "Recarregar" }));
    expect(reloads).toBe(1);
    fireEvent.click(within(document.body).getByRole("button", { name: "Depois" }));
    expect(document.querySelector(".ac-update")).toBeNull();
  });
});
