/**
 * On x.com, once the person let TALOS read their replies there (docs/adr/doug-0148-x-replies.md): when they post a
 * reply that mentions TALOS's account, reads the post it answers and the posts above it from the page and hands them
 * to the service worker, which sends them to the workspace's X agent. It reads only at that moment, only the thread on
 * screen, and changes nothing on the page: the reply goes up on X as the person wrote it.
 *
 * Bundled as a classic script (`scripts/build.ts`), so it imports only what the bundler inlines.
 */
import { cleanXReply, mentionsTALOS, type XPost, xPostUrl } from "../x-replies";

(() => {
  const g = window as unknown as { __talosXRepliesInstalled?: boolean };
  if (g.__talosXRepliesInstalled) return;
  g.__talosXRepliesInstalled = true;

  const COMPOSER = '[data-testid^="tweetTextarea_"]';
  const SUBMIT = '[data-testid="tweetButton"], [data-testid="tweetButtonInline"]';
  const POST = 'article[data-testid="tweet"]';
  let last = { key: "", at: 0 };

  function postOf(article: Element): XPost | null {
    const link = [...article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]')].find((a) =>
      a.querySelector("time"),
    );
    const url = xPostUrl(link?.getAttribute("href"));
    if (!url) return null;
    const names = (article.querySelector('[data-testid="User-Name"]') as HTMLElement | null)?.innerText ?? "";
    const lines = names
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const handle = (lines.find((s) => s.startsWith("@")) ?? `@${new URL(url).pathname.split("/")[1]}`).slice(1);
    const author = lines[0] && !lines[0].startsWith("@") ? lines[0] : handle;
    const text = (article.querySelector('[data-testid="tweetText"]') as HTMLElement | null)?.innerText ?? "";
    return { author, handle, text, url };
  }

  /** The thread the composer answers, oldest first: the modal's posts, or the page's up to the one it is about. */
  function threadOf(composer: Element): XPost[] {
    const dialog = composer.closest('[role="dialog"]');
    const articles = [...(dialog ?? document).querySelectorAll(POST)];
    if (!dialog) {
      const id = /\/status\/(\d+)/.exec(location.pathname)?.[1];
      if (!id) return [];
      const focal = articles.findIndex((a) => postOf(a)?.url.endsWith(`/status/${id}`));
      if (focal < 0) return [];
      articles.splice(focal + 1);
    }
    return articles.map(postOf).filter((p): p is XPost => p !== null);
  }

  function send(composer: Element | null) {
    if (!composer) return;
    const ask = (composer as HTMLElement).innerText.trim();
    if (!mentionsTALOS(ask)) return;
    const reply = cleanXReply({ ask, posts: threadOf(composer) });
    if (!reply) return;
    const key = `${ask}\n${reply.posts[reply.posts.length - 1]?.url}`;
    if (key === last.key && Date.now() - last.at < 5_000) return;
    last = { key, at: Date.now() };
    void chrome.runtime.sendMessage({ __talosXReply: 1, reply }).catch(() => undefined);
  }

  /** The composer a submit button posts: the one in the same dialog, else the one nearest above it. */
  function composerFor(button: Element): Element | null {
    const scope = button.closest('[role="dialog"]') ?? document;
    const all = [...scope.querySelectorAll(COMPOSER)];
    return (
      all.filter((c) => c.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).pop() ?? all[0] ?? null
    );
  }

  // Before X reads and clears the composer: the capture phase, on the person's own click or keys.
  document.addEventListener(
    "click",
    (e) => {
      if (!e.isTrusted) return;
      const button = (e.target as Element | null)?.closest?.(SUBMIT);
      if (!button || button.getAttribute("aria-disabled") === "true") return;
      send(composerFor(button));
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (!e.isTrusted || e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
      send((e.target as Element | null)?.closest?.(COMPOSER) ?? null);
    },
    true,
  );
})();
