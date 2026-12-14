/**
 * Observes changes to `<title>` without triggering on unrelated `<head>` mutations (`<style>`, `<link>`, `<meta>`).
 * Falls back to shallow `childList` observation on `document.head` only until a `<title>` element appears.
 */
export function observeDocumentTitle(onChange: () => void): () => void {
  const head = typeof document !== "undefined" ? document.head : null;
  if (!head || typeof MutationObserver === "undefined") return () => {};
  let headWatch: MutationObserver | null = null;
  let titleWatch: MutationObserver | null = null;

  const watchTitle = (titleEl: HTMLTitleElement) => {
    headWatch?.disconnect();
    headWatch = null;
    titleWatch?.disconnect();
    titleWatch = new MutationObserver(onChange);
    titleWatch.observe(titleEl, { childList: true, characterData: true, subtree: true });
  };

  const existing = head.querySelector("title");
  if (existing) {
    watchTitle(existing);
  } else {
    headWatch = new MutationObserver(() => {
      const titleEl = head.querySelector("title");
      if (!titleEl) return;
      watchTitle(titleEl);
      onChange();
    });
    headWatch.observe(head, { childList: true });
  }

  return () => {
    headWatch?.disconnect();
    titleWatch?.disconnect();
  };
}
