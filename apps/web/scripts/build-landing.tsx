import { createHash } from "node:crypto";
import { join } from "node:path";
import { loadStrings } from "@talos/i18n/load";
import { readyLocales } from "@talos/i18n/locale";
import { createInstance } from "i18next";
import { Features, transform } from "lightningcss";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { transformWithOxc } from "vite";
import { CompaniesLanding } from "../src/pages/CompaniesLanding";
import { SCREENS } from "../src/pages/landing/catalog";
import { compressFile } from "../vite-precompress";

async function bundle(entry: string) {
  const filename = join(import.meta.dir, "../src/pages", entry);
  if (entry.endsWith(".css")) {
    const code = await Bun.file(filename).bytes();
    return transform({
      filename,
      code,
      minify: true,
      targets: { chrome: 66 << 16 },
      include: Features.HexAlphaColors,
      exclude: Features.LightDark,
    }).code.toString();
  }
  const result = await Bun.build({
    entrypoints: [filename],
    target: "browser",
    minify: true,
  });
  const [output] = result.outputs;
  if (!output || result.outputs.length !== 1) throw new Error(`Unexpected bundle: ${entry}`);
  const content = await output.text();
  const { code } = await transformWithOxc(content, "landing.js", { target: "chrome66" });
  return new Bun.Transpiler({ loader: "js", minifyWhitespace: true }).transformSync(code);
}

export async function buildLanding(directory: string) {
  const thumbnail = async (input: string, output: string, width: number) => {
    const bytes = await Bun.file(join(import.meta.dir, "../public", input)).bytes();
    const image = await new Bun.Image(bytes).resize(width).webp({ quality: 80 }).bytes();
    await Bun.write(join(directory, "landing", output), image);
  };
  for (const locale of ["pt", "en"]) {
    for (const { file } of SCREENS) {
      const name = `${locale}-${file}.webp`;
      await thumbnail(`landing/${name}`, `small/${name}`, 720);
    }
  }
  const write = async (path: string, content: string) => {
    const file = join(directory, path);
    await Bun.write(file, content);
    await compressFile(file);
  };
  const [css, scenes, script, actions, gaze] = await Promise.all([
    bundle("companies-landing.css"),
    bundle("landing/scenes.css"),
    bundle("landing/standalone.ts"),
    bundle("landing/actions.ts"),
    bundle("landing/gaze.ts"),
  ]);
  const hash = (source: string) => createHash("sha256").update(source).digest("hex").slice(0, 16);
  const icon = await Bun.file(join(import.meta.dir, "../public/apple-touch-icon.png")).bytes();
  const favicon = await new Bun.Image(icon).resize(16).webp({ quality: 80 }).bytes();
  const fonts = `@font-face{font-family:"Funnel Display";src:url(/email/funnel-display-latin.woff2);font-weight:300 800;font-display:swap}
    @font-face{font-family:"Source Sans 3";src:url(/email/source-sans-3-latin.woff2);font-weight:200 900;font-display:swap}`;
  const formScript = `/assets/landing-actions-${hash(actions)}.js`;
  const sceneStyle = `/assets/landing-scenes-${hash(fonts + scenes)}.css`;
  const gazeScript = `/assets/landing-gaze-${hash(gaze)}.js`;
  await write(gazeScript, gaze);
  await write(sceneStyle, fonts + scenes);
  await write(formScript, actions);
  for (const { code } of readyLocales()) {
    const instance = createInstance();
    await instance.init({
      lng: code,
      fallbackLng: false,
      resources: { [code]: { translation: await loadStrings[code]() } },
      interpolation: { escapeValue: false },
    });
    const title = instance.t("companies.landing.docTitle");
    const description = instance.t("companies.landing.hero.lead");
    const html = renderToStaticMarkup(
      <html lang={code} data-theme="dark">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="theme-color" content="#060608" />
          <link rel="icon" href={`data:image/webp;base64,${Buffer.from(favicon).toString("base64")}`} />
          <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
          <title>{title}</title>
          <meta name="description" content={description} />
          <meta property="og:type" content="website" />
          <meta property="og:title" content={title} />
          <meta property="og:description" content={description} />
          <meta property="og:image" content="https://dougbot.app/og.jpg" />
          <meta name="twitter:card" content="summary_large_image" />
          <style>{`body{margin:0;background:#060608}${css}`}</style>
          <noscript>
            <link rel="stylesheet" href={sceneStyle} />
            <style>{`.lp{--lp-sheet:var(--lp-compact)}.lp form,.lp-tabs,.lp-talk,.lp-lang,.lp-command button,.lp img[data-src][alt=""],.lp-menu{display:none}.lp button{pointer-events:none}#lp-bio [hidden]{display:block}`}</style>
          </noscript>
        </head>
        <body data-scenes={sceneStyle} data-gaze={gazeScript}>
          <I18nextProvider i18n={instance}>
            <CompaniesLanding join="open" formScript={formScript} />
          </I18nextProvider>
          <script>{`(()=>{${script}})()`}</script>
        </body>
      </html>,
    );
    await write(`.landing/${code}.html`, `<!doctype html>${html}`);
  }
}

if (import.meta.main) await buildLanding(join(import.meta.dir, "../dist"));
