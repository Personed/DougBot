import { useEffect } from "react";

/**
 * A page shown in another language than the app's says it on the document too, for screen readers, hyphenation and
 * the browser's own offer to translate; the app's comes back when the page goes.
 */
export function useDocumentLang(lang: string) {
  useEffect(() => {
    const root = document.documentElement;
    const before = root.lang;
    root.lang = lang;
    return () => {
      root.lang = before;
    };
  }, [lang]);
}
