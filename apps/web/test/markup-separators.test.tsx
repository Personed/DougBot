import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { FoldRow } from "@talos/ui";
import { cleanup, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { SetupCardView } from "@/components/AgentSetup";
import { createI18n } from "@/i18n";

afterEach(cleanup);

describe("markup keeps word separators without CSS", () => {
  test("SetupCardView separates title, description, and action text in markup", () => {
    const i18n = createI18n("en");
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <SetupCardView
          title="So your agents can start"
          done={0}
          total={1}
          place="dm"
          rows={[
            {
              key: "about",
              icon: "members",
              done: false,
              title: "Tell me a bit about yourself.",
              desc: "All your agents read this.",
              action: { label: "Tell", primary: true, onClick: () => {} },
            },
          ]}
        />
      </I18nextProvider>,
    );
    const row = container.querySelector(".setup-row");
    expect(row?.textContent).toContain("Tell me a bit about yourself. All your agents read this. Tell");
    expect(row?.textContent).not.toContain("yourself.All");
  });

  test("FoldRow separates title, body, and end content in markup", () => {
    const { container } = render(
      <FoldRow title="Billing" body="Manage cards and invoices." end="Active">
        <div>Details</div>
      </FoldRow>,
    );
    const head = container.querySelector(".ac-foldrow__head");
    expect(head?.textContent).toContain("Billing Manage cards and invoices. Active");
  });

  test("search buttons in Sidebar and DesktopTitleBar separate label and shortcut keys in markup", () => {
    const sidebar = readFileSync(path.join(import.meta.dir, "../src/components/Sidebar.tsx"), "utf8");
    const titlebar = readFileSync(path.join(import.meta.dir, "../src/components/DesktopTitleBar.tsx"), "utf8");
    expect(sidebar).toMatch(/sidebar__search-label[^>]*>[^<]*<\/span>\{" "\}\s*<span className="sidebar__search-keys"/);
    expect(titlebar).toMatch(
      /titlebar__search-label[^>]*>[^<]*<\/span>\{" "\}\s*<span className="titlebar__search-keys"/,
    );
  });
});
