import { promisify } from "node:util";
import { brotliCompress, constants, gzip, zstdCompress } from "node:zlib";
import type { AppLocale } from "@talos/i18n/locale";
import type { Context } from "hono";
import { pageLocale } from "./error-page";
import { pickEncoding } from "./static-assets";

/**
 * The web app's page (`index.html`) under the reader's language. It is built saying `lang="en"`, which a browser
 * reads before the app starts, and then offers to translate a page already in the reader's own words. The language is
 * the one the app will show: the landing's cookie, else `Accept-Language`, else English (the choice only the browser
 * keeps is applied by index.html itself). The legal pages are in their address's language.
 */

const BUILT = '<html lang="en"';
const BY_ADDRESS: Record<string, AppLocale> = {
  "/termos": "pt-BR",
  "/privacidade": "pt-BR",
  "/terms": "en",
  "/privacy": "en",
};

const brotli = promisify(brotliCompress);
const gz = promisify(gzip);
const zstd = promisify(zstdCompress);
const PAGE_ENCODINGS = ["br", "zstd", "gzip"] as const;
const ZSTD_PAGE_LEVEL = 19;

async function inLanguage(html: string, locale: AppLocale) {
  const plain = new TextEncoder().encode(html.replace(BUILT, `<html lang="${locale}"`));
  const [zst, br, gzipped] = await Promise.all([
    zstd(plain, { params: { [constants.ZSTD_c_compressionLevel]: ZSTD_PAGE_LEVEL } }),
    brotli(plain),
    gz(plain),
  ]);
  return {
    plain,
    zstd: new Uint8Array(zst.buffer, zst.byteOffset, zst.byteLength),
    br: new Uint8Array(br.buffer, br.byteOffset, br.byteLength),
    gzip: new Uint8Array(gzipped.buffer, gzipped.byteOffset, gzipped.byteLength),
  };
}

/**
 * Answers a request for the app's page in a language other than the one it was built in, or null where the file as
 * built is the answer. Each language is made once for each build of the file, compressed as the build's own copies.
 */
export function createLocalizedPage(file: string) {
  let built = "";
  const made = new Map<AppLocale, ReturnType<typeof inLanguage>>();
  return async (c: Context): Promise<Response | null> => {
    // What a cache in front may keep depends on these, in English too.
    c.header("vary", "Accept-Language, Cookie", { append: true });
    const locale = BY_ADDRESS[c.req.path.replace(/\/+$/, "")] ?? pageLocale(c);
    if (locale === "en") return null;
    const source = Bun.file(file);
    if (!(await source.exists())) return null;
    const stamp = `${source.lastModified}:${source.size}`;
    if (stamp !== built) {
      built = stamp;
      made.clear();
    }
    let page = made.get(locale);
    if (!page) {
      page = source.text().then((html) => inLanguage(html, locale));
      made.set(locale, page);
      // A read that failed is tried again by the next request.
      page.catch(() => made.delete(locale));
    }
    const copies = await page;
    const encoding = pickEncoding(c.req.header("accept-encoding"), PAGE_ENCODINGS);
    c.header("content-type", "text/html; charset=utf-8");
    c.header("vary", "Accept-Encoding", { append: true });
    if (encoding) c.header("content-encoding", encoding);
    return c.body(copies[encoding ?? "plain"]);
  };
}
