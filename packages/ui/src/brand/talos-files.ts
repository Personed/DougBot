import TALOS from "./talos-avatar.js";

/** The browser tab's icon: the Doug close up, no light on the floor (IDENTIDADE.md §3), fixed ids. */
export const dougFavicon = () =>
  `${TALOS.avatar({ bot: "doug", perto: true, brilho: false, id: "dbf", tamanho: 64, titulo: "TALOS" })}\n`;

/**
 * The boot screen's mark, written into index.html: the official logo (the green piece with the Doug peeking from its
 * corner, docs/adr/doug-0055-redesign-vidro.md) with the product's name under it, as the app's opening shows them.
 */
export const dougBoot = () => {
  // The Doug alone, his loose head in green glass (no tile), so the boot screen can animate him by himself (the owner,
  // 24 November 2026: "só o bonequinho, não o quadrado"). Its eyes are the two ink rects the page blinks.
  const head = TALOS.avatar({ bot: "doug", peca: false, id: "bt" })
    .replace(/^<svg /, '<svg class="boot__logo" ')
    .replace(/ role="img" aria-label="[^"]*"><title>[^<]*<\/title>/, ' role="img" aria-label="TALOS">');
  return `${head}<b class="boot__name">TALOS</b>`;
};

/**
 * A drawing beside words that already name the product: sized by its page, said by nothing (the cut `BotFace`
 * makes). `classe` is the page's own class for it.
 */
const quiet = (svg: string, classe?: string) =>
  svg
    .replace(/ role="img" aria-label="[^"]*"><title>[^<]*<\/title>/, ' aria-hidden="true" focusable="false">')
    .replace(/^<svg /, classe ? `<svg class="${classe}" ` : "<svg ");

/** The Doug close up for a page the server writes by itself (a link that didn't open): `id` prefixes its inner ids. */
export const dougMark = (id: string) => quiet(TALOS.avatar({ bot: "doug", perto: true, brilho: false, id }));

/**
 * The page a proxy serves while the server is away (apps/web/public/unavailable.html) loads nothing and travels
 * whole inside docker-compose.yml, under 16 KB: its tab's icon is the Doug's flat drawing (the same shapes without
 * the glass's light), and in its middle the Doug in glass, asleep while the server is.
 */
const FLAT = { bot: "doug", perto: true, material: "chapado", brilho: false } as const;
export const dougOutageIcon = () =>
  `<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(TALOS.avatar({ ...FLAT, id: "dbo", titulo: "TALOS" }))}">`;
export const dougOutageMark = () =>
  quiet(TALOS.avatar({ bot: "doug", estado: "dormindo", brilho: true, id: "dbu" }), "doug");
