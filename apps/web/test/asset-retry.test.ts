import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import {
  canonicalHref,
  handlePreloadError,
  installStylesheetRetry,
  resetPreloadRecovery,
  retryHref,
} from "@/lib/asset-retry";

afterEach(() => {
  resetPreloadRecovery();
  document.head.innerHTML = "";
});

describe("lazy stylesheet and preload chunk retry", () => {
  test("canonicalHref strips retry params and ignores cross-origin stylesheets", () => {
    expect(canonicalHref("/assets/org-123.css?_r=2", "http://127.0.0.1:4310/")).toBe("/assets/org-123.css");
    expect(canonicalHref("https://cdn.example.com/a.css", "http://127.0.0.1:4310/")).toBeNull();
    expect(retryHref("/assets/org-123.css", 1, "http://127.0.0.1:4310/")).toBe("/assets/org-123.css?_r=1");
  });

  test("retries a failed stylesheet link with cache-busting and removes the broken link once loaded", async () => {
    const stop = installStylesheetRetry({ delays: [5, 10_000] });
    try {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.setAttribute("href", "/assets/LiveCover-abc.css");
      document.head.appendChild(link);

      // Simulate ERR_FAILED on the stylesheet link.
      link.dispatchEvent(new Event("error", { bubbles: false }));

      await new Promise((r) => setTimeout(r, 25));
      const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
      expect(links.length).toBe(2);
      const retried = links[1] as HTMLLinkElement;
      expect(retried.getAttribute("href")).toBe("/assets/LiveCover-abc.css?_r=1");

      // Once the retried stylesheet loads, the original broken link is cleaned up.
      retried.dispatchEvent(new Event("load"));
      const remaining = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
      expect(remaining.length).toBe(1);
      expect(remaining[0]).toBe(retried);
    } finally {
      stop();
    }
  });

  test("retries failed stylesheets immediately when agentes:server-recovered fires", () => {
    const stop = installStylesheetRetry({ delays: [60_000] });
    try {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.setAttribute("href", "/assets/org._orgId-xyz.css");
      document.head.appendChild(link);

      link.dispatchEvent(new Event("error", { bubbles: false }));
      expect(document.head.querySelectorAll('link[rel="stylesheet"]').length).toBe(1);

      window.dispatchEvent(new Event("agentes:server-recovered"));
      const links = [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
      expect(links.length).toBe(2);
      expect(links[1]?.getAttribute("href")).toBe("/assets/org._orgId-xyz.css?_r=1");
    } finally {
      stop();
    }
  });

  test("handlePreloadError prevents default and waits for health probe before reloading", async () => {
    let probes = 0;
    let reloaded = 0;
    const event = new Event("vite:preloadError", { cancelable: true });

    const ok = await handlePreloadError(event, {
      delays: [0, 1, 1],
      sleep: async () => {},
      probe: async () => {
        probes += 1;
        return probes >= 2;
      },
      reload: () => {
        reloaded += 1;
        return true;
      },
    });

    expect(event.defaultPrevented).toBe(true);
    expect(probes).toBe(2);
    expect(reloaded).toBe(1);
    expect(ok).toBe(true);
  });
});
