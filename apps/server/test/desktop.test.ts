import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION, type ServerFrame } from "@talos/adapters";
import {
  createDesktopReleases,
  createDesktopSource,
  createElectronFeed,
  DESKTOP_TAG_PREFIX,
  electronBuildVersion,
  parseReleaseBody,
  parseSha256,
  savedName,
} from "../src/routes/desktop";
import { browser, createTestServer, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer | null = null;
afterEach(async () => {
  await (t as TestServer | null)?.close();
  t = null;
});
/** The current test's server (set by the test). */
const server = () => {
  if (!t) throw new Error("no server");
  return t;
};

const SUM = "a".repeat(64);
const MANIFEST = '{"version":"1.4.0","storage":"sqlite","files":{}}\n';
const ASSETS = "https://api.github.com/repos/agentes-chat/agentes-chat/releases/assets";
const asset = (name: string) => ({ name, url: `${ASSETS}/${name}` });
const release = (version: string, extra: Record<string, unknown> = {}) => ({
  tag_name: `${DESKTOP_TAG_PREFIX}${version}`,
  body: "Melhorias.\nmin-version: 0.1.0\n",
  published_at: "2026-10-17T12:00:00Z",
  assets: [asset(`agentes_${version}_universal.dmg`), asset(`agentes_${version}_universal.dmg.sha256`)],
  ...extra,
});

/** A fake GitHub: releases newest first; assets redirect to a "signed" URL that must not get our token. */
function fakeGithub(releases: Record<string, unknown>[]) {
  const calls: { url: string; auth: string | null }[] = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ url, auth });
    if (url.startsWith("https://signed.example/")) {
      if (auth) return new Response("two auth mechanisms", { status: 400 });
      const name = url.slice("https://signed.example/".length);
      if (name.endsWith(".sha256")) return new Response(`${SUM}  agentes.dmg\n`);
      if (name.endsWith(".sig")) return new Response("SIGNATURE-BASE64\n");
      if (name.endsWith(".json")) return new Response(MANIFEST);
      // The Electron app's manifests name themselves, so a test sees which release one came from.
      if (name.endsWith(".yml")) return new Response(`# ${name}\nversion: ${name}\n`);
      const headers = { "content-type": "application/x-apple-diskimage", "content-length": "9" };
      const rangeHeader = new Headers(init?.headers).get("range");
      if (name.endsWith(".blockmap") && rangeHeader === "bytes=0-1") {
        // A client asking for a part of a build (the updater's differential download).
        const zipHeaders = { "content-type": "application/zip", "content-length": "2", "content-range": "bytes 0-1/9" };
        return new Response("BU", { status: 206, headers: zipHeaders });
      }
      const rangeMatch = rangeHeader?.match(/^bytes=(\d+)-(\d*)$/);
      if (rangeMatch) {
        const from = Number(rangeMatch[1]);
        const end = rangeMatch[2] !== "" ? Math.min(Number(rangeMatch[2]), 8) : 8;
        if (from >= 9 || end < from)
          return new Response(null, { status: 416, headers: { "content-range": "bytes */9" } });
        const slice = "DMG-BYTES".slice(from, end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            ...headers,
            "content-length": String(slice.length),
            "content-range": `bytes ${from}-${end}/9`,
          },
        });
      }
      return new Response("DMG-BYTES", { headers });
    }
    if (auth !== "Bearer ghp_test") return new Response("no", { status: 401 });
    if (url.endsWith("/releases?per_page=30")) return Response.json(releases);
    const tag = url.match(/\/releases\/tags\/(.+)$/)?.[1];
    if (tag) {
      const found = releases.find((r) => r.tag_name === decodeURIComponent(tag));
      return found ? Response.json(found) : new Response("not found", { status: 404 });
    }
    const name = url.match(/\/releases\/assets\/(.+)$/)?.[1];
    if (name) return new Response(null, { status: 302, headers: { location: `https://signed.example/${name}` } });
    return new Response("not found", { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch: fakeFetch, calls };
}

test("release body and checksum parsing", () => {
  expect(parseReleaseBody("Novidades\n\nmin-version: v0.2.0\n- item")).toEqual({
    notes: "Novidades\n\n- item",
    minVersion: "0.2.0",
  });
  expect(parseReleaseBody(null)).toEqual({ notes: "" });
  // The first-open steps the CI adds are for the release page, not the app's update notes.
  expect(parseReleaseBody("- item\n\n<!-- install -->\n## Installing (first open)\nmin-version: 9.9.9")).toEqual({
    notes: "- item",
  });
  expect(parseSha256(`${SUM.toUpperCase()}  file.dmg`)).toBe(SUM);
  expect(parseSha256("nope")).toBeNull();
});

test("without a token the desktop endpoints answer 404", async () => {
  const github = fakeGithub([release("0.2.0")]);
  t = await createTestServer({ desktopFetch: github.fetch });
  expect((await server().app.request("/api/desktop/latest?target=darwin&arch=arm64")).status).toBe(404);
  expect((await server().app.request("/api/desktop/download/0.2.0/agentes_0.2.0_universal.dmg")).status).toBe(404);
  expect(github.calls).toEqual([]);
});

test("public desktop reads one anonymous catalog for downloads and updates, newest stable version first", async () => {
  const installer = "TALOS_0.8.41_x64-setup.exe";
  const files = [installer, `${installer}.sha256`, `${installer}.sig`, "latest.yml"].map(asset);
  const catalog = [
    release("0.8.19"),
    release("0.8.43", { draft: true, assets: files }),
    release("0.8.42", { prerelease: true, assets: files }),
    release("0.8.9", { assets: [asset("latest.yml")] }),
    release("0.8.41", { assets: files }),
  ];
  const list = "https://api.github.com/repos/owner/desktop/releases?per_page=30";
  const url = `https://github.com/owner/desktop/releases/download/${DESKTOP_TAG_PREFIX}0.8.41/`;
  const calls: string[] = [];
  const desktopFetch = (async (input, init) => {
    expect(new Headers(init?.headers).get("authorization")).toBeNull();
    const address = String(input);
    calls.push(address);
    if (address === list) return Response.json(catalog);
    if (address === `${url}latest.yml`) return new Response("version: 0.8.41\n");
    if (address === `${url}${installer}.sha256`) return new Response(SUM);
    if (address === `${url}${installer}.sig`) return new Response("SIGNATURE");
    if (address === `${url}${installer}` && new Headers(init?.headers).get("range") === "bytes=0-1") {
      return new Response("MZ", { status: 206, headers: { "content-range": "bytes 0-1/9" } });
    }
    throw new Error(`unexpected URL ${address}`);
  }) as typeof fetch;
  t = await createTestServer({
    env: { DESKTOP_RELEASES_PUBLIC: "true", DESKTOP_RELEASES_REPO: "owner/desktop", DESKTOP_DOWNLOADS_REPO: "off" },
    desktopFetch,
  });
  const api = server().app;
  const latest = "/api/desktop/latest?target=windows&arch=x64";
  const feed = "/api/desktop/electron-update/";
  const [first, second, manifest, part] = await Promise.all([
    api.request(latest),
    api.request(latest),
    api.request(`${feed}latest.yml`),
    api.request(`${feed}${installer}`, { headers: { range: "bytes=0-1" } }),
  ]);
  for (const result of [first, second]) expect(await result.json()).toMatchObject({ version: "0.8.41", sha256: SUM });
  expect(await manifest.text()).toBe("version: 0.8.41\n");
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe("bytes 0-1/9");
  expect(await part.text()).toBe("MZ");
  for (const version of ["0.8.43", "0.8.42", "1.2.3"]) {
    expect((await api.request(`/api/desktop/download/${version}/${installer}`)).status).toBe(404);
  }
  expect((await api.request("/api/desktop/download/0.8.41/unknown.exe")).status).toBe(404);
  expect((await api.request("/api/native/latest")).status).toBe(404);
  expect(calls.filter((address) => address === list)).toHaveLength(1);
  expect(calls.filter((address) => address.endsWith(".sha256"))).toHaveLength(1);
  expect(calls).toHaveLength(5);
});

test("the public Tauri updater stops at the original signed bridge while Electron receives the current release", async () => {
  const windows = (version: string, suffix: string) => {
    const name = `TALOS_${version}_x64-setup.exe`;
    const assets = [name, `${name}.sha256`, `${name}.${suffix}`, "latest.yml"].map(asset);
    return release(version, { assets });
  };
  const catalog = [windows("0.8.41", "electron.sig"), windows("0.8.40", "sig"), release("0.8.19")];
  const desktopFetch = (async (input) => {
    const url = String(input);
    if (url.endsWith("/releases?per_page=30")) return Response.json(catalog);
    if (url.endsWith(".sha256")) return new Response(SUM);
    if (url.endsWith(".exe.sig")) return new Response("LEGACY-SIGNATURE");
    if (url.endsWith("/latest.yml")) return new Response(`version: ${url.includes("0.8.41/") ? "0.8.41" : "0.8.40"}`);
    throw new Error(`unexpected URL ${url}`);
  }) as typeof fetch;
  t = await createTestServer({
    env: { DESKTOP_RELEASES_PUBLIC: "true", DESKTOP_BRIDGE_WINDOWS: "true" },
    desktopFetch,
  });
  const api = server().app;
  const latest = "/api/desktop/latest?target=windows&arch=x64";
  const update = "/api/desktop/update?target=windows&arch=x64&current=";
  const tauri = await api.request(latest, { headers: { origin: "https://tauri.localhost" } });
  expect(await tauri.json()).toMatchObject({ version: "0.8.40" });
  expect((await api.request(`${update}0.8.40`)).status).toBe(204);
  expect(await (await api.request(`${update}0.8.19`)).json()).toMatchObject({
    version: "0.8.40",
    signature: "LEGACY-SIGNATURE",
    url: "http://localhost:3000/api/desktop/download/0.8.40/TALOS_0.8.40_x64-setup.exe",
  });
  expect(await (await api.request(latest)).json()).toMatchObject({ version: "0.8.41" });
  expect(await (await api.request("/api/desktop/electron-update/latest.yml")).text()).toBe("version: 0.8.41");
});

test("public desktop ignores the native token, retries transient failures and keeps the old Mac after pagination", async () => {
  let time = 0;
  let attempts = 0;
  const catalog = Array.from({ length: 30 }, (_, index) => release(`0.9.${index}`, { assets: [asset("latest.yml")] }));
  const source = createDesktopSource({
    token: "ghp_test",
    repo: "owner/desktop",
    publicReleases: true,
    now: () => time,
    fetch: (async (input, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBeNull();
      const url = String(input);
      if (url.endsWith("/releases?per_page=30")) {
        attempts++;
        return attempts === 1 ? new Response(null, { status: 403 }) : Response.json(catalog);
      }
      if (url.endsWith(`/tags/${DESKTOP_TAG_PREFIX}0.8.19`)) return Response.json(release("0.8.19"));
      if (url.endsWith(`/tags/${DESKTOP_TAG_PREFIX}0.8.40`)) {
        return Response.json(release("0.8.40", { assets: [...release("0.8.40").assets, asset("latest-mac.yml")] }));
      }
      if (url.endsWith(".sha256")) return new Response(SUM);
      return new Response("not a manifest", { status: 404 });
    }) as typeof fetch,
  });
  const desktop = createDesktopReleases(source);
  const feed = createElectronFeed(source);
  await expect(desktop.latest("darwin-tauri")).rejects.toThrow("403");
  await expect(feed.latest("latest.yml")).rejects.toThrow("403");
  expect(attempts).toBe(1);
  time += 60_001;
  expect((await desktop.latest("darwin-tauri"))?.version).toBe("0.8.19");
  expect((await desktop.tauriLatest("darwin"))?.version).toBe("0.8.40");
  await expect(feed.latest("latest.yml")).rejects.toThrow("404");
  expect(attempts).toBe(2);
});

test("latest: the newest desktop-v* release with its dmg and checksum, cached, open to the web view", async () => {
  const github = fakeGithub([
    { tag_name: "v9.9.9", assets: [] },
    release("0.3.0", { draft: true }),
    release("0.2.0"),
    release("0.1.0"),
  ]);
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: github.fetch });
  const res = await server().app.request("/api/desktop/latest?target=darwin&arch=arm64", {
    headers: { origin: "tauri://localhost" },
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  expect(await res.json()).toEqual({
    version: "0.2.0",
    url: "http://localhost:3000/api/desktop/download/0.2.0/agentes_0.2.0_universal.dmg",
    sha256: SUM,
    notes: "Melhorias.",
    publishedAt: "2026-10-17T12:00:00Z",
    minVersion: "0.1.0",
  });
  // Both architecture spellings; one universal build.
  for (const arch of ["aarch64", "x64", "x86_64"]) {
    expect((await server().app.request(`/api/desktop/latest?target=darwin&arch=${arch}`)).status).toBe(200);
  }
  expect((await server().app.request("/api/desktop/latest?target=windows&arch=x64")).status).toBe(404);
  // Cached: GitHub's release list was read once.
  expect(github.calls.filter((c) => c.url.endsWith("/releases?per_page=30"))).toHaveLength(1);
  // The signed asset URL never gets our token.
  expect(github.calls.filter((c) => c.url.startsWith("https://signed.example/")).every((c) => c.auth === null)).toBe(
    true,
  );
  const preflight = await server().app.request("/api/desktop/latest", { method: "OPTIONS" });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
});

test("download/latest: a link with no version brings the newest build whenever it is opened", async () => {
  const deb = (v: string) => [
    asset(`TALOS_${v}_amd64.deb`),
    asset(`TALOS_${v}_amd64.deb.sha256`),
    asset(`TALOS_${v}_amd64.AppImage`),
    asset(`TALOS_${v}_amd64.AppImage.sha256`),
  ];
  // 0.4.0 was a Mac-only build: Linux's newest is 0.3.0.
  const github = fakeGithub([
    release("0.4.0"),
    release("0.3.0", { assets: deb("0.3.0") }),
    release("0.2.0", { assets: deb("0.2.0") }),
  ]);
  t = await createTestServer({
    env: { DESKTOP_RELEASES_TOKEN: "ghp_test", DESKTOP_DOWNLOADS_REPO: "off" },
    desktopFetch: github.fetch,
  });
  const latest = (await (await server().app.request("/api/desktop/latest?target=linux&arch=x86_64")).json()) as {
    latestUrl: string;
    appImage: { latestUrl: string };
  };
  // What a person's button points at: no version in it.
  expect(latest.latestUrl).toBe("http://localhost:3000/api/desktop/download/latest?target=linux&arch=x86_64");
  expect(latest.appImage.latestUrl).toBe(`${latest.latestUrl}&file=appimage`);
  const open = async (url: string) => {
    const res = await server().app.request(url.replace("http://localhost:3000", ""));
    return { status: res.status, location: res.headers.get("location"), cache: res.headers.get("cache-control") };
  };
  expect(await open(latest.latestUrl)).toEqual({
    status: 302,
    location: "http://localhost:3000/api/desktop/download/0.3.0/TALOS_0.3.0_amd64.deb",
    cache: "no-store",
  });
  expect((await open(latest.appImage.latestUrl)).location).toBe(
    "http://localhost:3000/api/desktop/download/0.3.0/TALOS_0.3.0_amd64.AppImage",
  );
  expect((await open("/api/desktop/download/latest?target=darwin&arch=aarch64")).location).toBe(
    "http://localhost:3000/api/desktop/download/0.4.0/agentes_0.4.0_universal.dmg",
  );
  expect((await open("/api/desktop/download/latest?target=freebsd&arch=x64")).status).toBe(404);
  expect((await open("/api/desktop/download/latest?target=windows&arch=x64")).status).toBe(404);
});

test("update: Tauri's format for signed builds, 204 when the release has no updater bundle", async () => {
  const signed = release("0.3.0", {
    assets: [
      asset("agentes_0.3.0_universal.dmg"),
      asset("agentes_0.3.0_universal.dmg.sha256"),
      asset("agentes_0.3.0_universal.app.tar.gz"),
      asset("agentes_0.3.0_universal.app.tar.gz.sig"),
    ],
  });
  const github = fakeGithub([signed]);
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: github.fetch });
  const res = await server().app.request("/api/desktop/update?target=darwin&arch=aarch64&current=0.2.0");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    version: "0.3.0",
    notes: "Melhorias.",
    pub_date: "2026-10-17T12:00:00Z",
    url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_universal.app.tar.gz",
    signature: "SIGNATURE-BASE64",
  });
  // The web view's endpoint doesn't carry the updater fields.
  const latest = (await (await server().app.request("/api/desktop/latest?target=darwin")).json()) as object;
  expect("updater" in latest).toBe(false);
  expect((await server().app.request("/api/desktop/update?target=windows&arch=x64")).status).toBe(204);

  const old = fakeGithub([release("0.2.0")]);
  await t.close();
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: old.fetch });
  expect((await server().app.request("/api/desktop/update?target=darwin&arch=x86_64")).status).toBe(204);
});

test("Windows and Linux: each platform's own files, from the newest release that has them", async () => {
  const all = (v: string) => [
    asset(`agentes_${v}_universal.dmg`),
    asset(`agentes_${v}_universal.dmg.sha256`),
    ...["x64", "arm64"].flatMap((arch) => [
      asset(`agentes_${v}_${arch}-setup.exe`),
      asset(`agentes_${v}_${arch}-setup.exe.sha256`),
      asset(`agentes_${v}_${arch}-setup.exe.sig`),
    ]),
    ...["amd64", "arm64"].flatMap((arch) => [
      asset(`agentes_${v}_${arch}.deb`),
      asset(`agentes_${v}_${arch}.deb.sha256`),
      asset(`agentes_${v}_${arch}.AppImage`),
      asset(`agentes_${v}_${arch}.AppImage.sha256`),
      asset(`agentes_${v}_${arch}.AppImage.sig`),
    ]),
  ];
  // 0.4.0 was a Mac-only build: Windows and Linux keep 0.3.0.
  const github = fakeGithub([release("0.4.0"), release("0.3.0", { assets: all("0.3.0") })]);
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: github.fetch });
  const latest = async (query: string) => {
    const res = await server().app.request(`/api/desktop/latest?${query}`);
    return res.status === 200
      ? ((await res.json()) as { version: string; url: string; appImage?: { url: string; sha256: string } })
      : res.status;
  };
  // Only Linux has a second download.
  const mac = await latest("target=darwin&arch=arm64");
  expect(mac).toMatchObject({ version: "0.4.0" });
  expect(mac).not.toHaveProperty("appImage");
  const windows = await latest("target=windows&arch=x86_64");
  expect(windows).toMatchObject({
    version: "0.3.0",
    url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_x64-setup.exe",
  });
  expect(windows).not.toHaveProperty("appImage");
  // A deb is the first download on Linux; the AppImage, which updates itself, is offered beside it for a
  // distribution that takes no deb.
  expect(await latest("target=linux&arch=x64")).toMatchObject({
    url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_amd64.deb",
    appImage: {
      url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_amd64.AppImage",
      sha256: SUM,
    },
  });
  // ARM64 has builds of its own on Windows and Linux; a chip with none gets nothing.
  expect(await latest("target=windows&arch=arm64")).toMatchObject({
    url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_arm64-setup.exe",
  });
  expect(await latest("target=linux&arch=aarch64")).toMatchObject({
    url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_arm64.deb",
    appImage: { url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_arm64.AppImage" },
  });
  expect(await latest("target=linux&arch=armv7")).toBe(404);
  expect(await latest("target=freebsd&arch=x64")).toBe(404);

  const update = async (query: string) => {
    const res = await server().app.request(`/api/desktop/update?${query}`);
    return res.status === 200 ? ((await res.json()) as { url: string; signature: string }) : res.status;
  };
  expect(await update("target=windows&arch=x86_64&current=0.2.0")).toMatchObject({
    url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_x64-setup.exe",
    signature: "SIGNATURE-BASE64",
  });
  expect(await update("target=linux&arch=x86_64&current=0.2.0&bundle=appimage")).toMatchObject({
    url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_amd64.AppImage",
  });
  expect(await update("target=windows&arch=aarch64&current=0.2.0")).toMatchObject({
    url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_arm64-setup.exe",
  });
  expect(await update("target=linux&arch=aarch64&current=0.2.0&bundle=appimage")).toMatchObject({
    url: "http://localhost:3000/api/desktop/download/0.3.0/agentes_0.3.0_arm64.AppImage",
  });
  expect(await update("target=linux&arch=aarch64&current=0.2.0&bundle=deb")).toBe(204);
  // A deb install can't take the AppImage (the updater would refuse it after the whole download): it downloads
  // the new deb instead, and so does an app that doesn't say which it is.
  expect(await update("target=linux&arch=x86_64&current=0.2.0&bundle=deb")).toBe(204);
  expect(await update("target=linux&arch=x86_64&current=0.2.0")).toBe(204);
  // The Mac's newest release has no updater bundle: nothing to install.
  expect(await update("target=darwin&arch=aarch64&current=0.2.0")).toBe(204);
});

test("update: 204 for an app on the newest version or past it, and the update for one before it", async () => {
  const signed = release("0.3.0", {
    assets: [
      asset("agentes_0.3.0_universal.dmg"),
      asset("agentes_0.3.0_universal.dmg.sha256"),
      asset("agentes_0.3.0_universal.app.tar.gz"),
      asset("agentes_0.3.0_universal.app.tar.gz.sig"),
    ],
  });
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: fakeGithub([signed]).fetch });
  const status = async (current: string) =>
    (await server().app.request(`/api/desktop/update?target=darwin&arch=aarch64&current=${current}`)).status;
  expect(await status("0.3.0")).toBe(204);
  expect(await status("0.3.1")).toBe(204);
  expect(await status("0.10.0")).toBe(204);
  expect(await status("1.0.0")).toBe(204);
  expect(await status("0.2.9")).toBe(200);
  expect(await status("0.3.0-beta.1")).toBe(200);
  // No `current`, or one that isn't a version: the updater decides by itself.
  expect((await server().app.request("/api/desktop/update?target=darwin&arch=aarch64")).status).toBe(200);
  expect(await status("nonsense")).toBe(200);
});

test("update: an installed Tauri app (0.8.19) is offered the Electron release's bridge files under the names it knows", async () => {
  // The bridge: the Electron release also carries what the Tauri updater installs (ADR doug-0104): the Mac's
  // .app.tar.gz, Windows' setup.exe and Linux' AppImage, each with its minisign .sig, beside the download and its sum.
  const v = "0.8.20";
  const bridge = release(v, {
    assets: [
      asset(`TALOS_${v}_universal.dmg`),
      asset(`TALOS_${v}_universal.dmg.sha256`),
      asset(`TALOS_${v}_universal.app.tar.gz`),
      asset(`TALOS_${v}_universal.app.tar.gz.sig`),
      asset(`TALOS_${v}_x64-setup.exe`),
      asset(`TALOS_${v}_x64-setup.exe.sha256`),
      asset(`TALOS_${v}_x64-setup.exe.sig`),
      asset(`TALOS_${v}_arm64-setup.exe`),
      asset(`TALOS_${v}_arm64-setup.exe.sha256`),
      asset(`TALOS_${v}_arm64-setup.exe.sig`),
      asset(`TALOS_${v}_amd64.deb`),
      asset(`TALOS_${v}_amd64.deb.sha256`),
      asset(`TALOS_${v}_amd64.AppImage`),
      asset(`TALOS_${v}_amd64.AppImage.sha256`),
      asset(`TALOS_${v}_amd64.AppImage.sig`),
      asset(`TALOS_${v}_arm64.deb`),
      asset(`TALOS_${v}_arm64.deb.sha256`),
      asset(`TALOS_${v}_arm64.AppImage`),
      asset(`TALOS_${v}_arm64.AppImage.sha256`),
      asset(`TALOS_${v}_arm64.AppImage.sig`),
    ],
  });
  t = await createTestServer({
    env: { DESKTOP_RELEASES_TOKEN: "ghp_test", DESKTOP_BRIDGE_MAC: "true" },
    desktopFetch: fakeGithub([bridge]).fetch,
  });
  const update = async (query: string) => {
    const res = await server().app.request(`/api/desktop/update?${query}&current=0.8.19`);
    return res.status === 200
      ? ((await res.json()) as { version: string; url: string; signature: string })
      : res.status;
  };
  // The request the installed app makes: `target`, `arch` (Rust's names), `bundle` (Tauri's `{{bundle_type}}`).
  const file = (u: { url: string }) => u.url.split("/").pop();
  const mac = await update("target=darwin&arch=aarch64&bundle=app");
  expect(mac).toMatchObject({ version: v, signature: "SIGNATURE-BASE64" });
  expect(file(mac as { url: string })).toBe(`TALOS_${v}_universal.app.tar.gz`);
  expect(file((await update("target=darwin&arch=x86_64&bundle=app")) as { url: string })).toBe(
    `TALOS_${v}_universal.app.tar.gz`,
  );
  expect(file((await update("target=windows&arch=x86_64&bundle=nsis")) as { url: string })).toBe(
    `TALOS_${v}_x64-setup.exe`,
  );
  expect(file((await update("target=windows&arch=aarch64&bundle=nsis")) as { url: string })).toBe(
    `TALOS_${v}_arm64-setup.exe`,
  );
  expect(file((await update("target=linux&arch=x86_64&bundle=appimage")) as { url: string })).toBe(
    `TALOS_${v}_amd64.AppImage`,
  );
  expect(file((await update("target=linux&arch=aarch64&bundle=appimage")) as { url: string })).toBe(
    `TALOS_${v}_arm64.AppImage`,
  );
  // A deb updates by downloading again, never in place.
  expect(await update("target=linux&arch=x86_64&bundle=deb")).toBe(204);
  // The Windows installer is signed as the very file the updater downloads (no zip around it).
  const exe = await server().app.request(`/api/desktop/download/${v}/TALOS_${v}_x64-setup.exe`);
  expect(exe.status).toBe(200);
});

test("a Mac of the Tauri era keeps the Tauri release until the Mac bridge is on; the download page keeps its last build", async () => {
  // 0.8.20 is the first Electron release (it carries `latest-mac.yml`), 0.8.19 the last Tauri one.
  const electron = release("0.8.20", {
    assets: [
      asset("TALOS_0.8.20_universal.dmg"),
      asset("TALOS_0.8.20_universal.dmg.sha256"),
      asset("TALOS_0.8.20_universal.app.tar.gz"),
      asset("TALOS_0.8.20_universal.app.tar.gz.sig"),
      asset("latest-mac.yml"),
      asset("TALOS_0.8.20_x64-setup.exe"),
      asset("TALOS_0.8.20_x64-setup.exe.sha256"),
      asset("TALOS_0.8.20_x64-setup.exe.sig"),
    ],
  });
  const tauri = release("0.8.19", {
    assets: [
      asset("TALOS_0.8.19_universal.dmg"),
      asset("TALOS_0.8.19_universal.dmg.sha256"),
      asset("TALOS_0.8.19_universal.app.tar.gz"),
      asset("TALOS_0.8.19_universal.app.tar.gz.sig"),
    ],
  });
  const make = async (bridge: boolean) => {
    t = await createTestServer({
      env: { DESKTOP_RELEASES_TOKEN: "ghp_test", ...(bridge ? { DESKTOP_BRIDGE_MAC: "true" } : {}) },
      desktopFetch: fakeGithub([electron, tauri]).fetch,
    });
    return async (query: string) => {
      const res = await server().app.request(`/api/desktop/update?${query}`);
      return res.status === 200 ? ((await res.json()) as { version: string; url: string }) : res.status;
    };
  };
  const mac = (current: string) => `target=darwin&arch=x86_64&bundle=app&current=${current}`;

  // Off (the default): the app already is the newest Tauri release, so there is nothing to install; an older one
  // is taken to 0.8.19, never to Electron.
  let update = await make(false);
  expect(await update(mac("0.8.19"))).toBe(204);
  expect(await update(mac("0.8.18"))).toMatchObject({ version: "0.8.19" });
  // Windows is not affected.
  expect(await update("target=windows&arch=x86_64&bundle=nsis&current=0.8.19")).toMatchObject({ version: "0.8.20" });
  // The download page still gets the newest build, and the Mac's last build of the Tauri era beside it.
  const latest = await server().app.request("/api/desktop/latest?target=darwin&arch=aarch64");
  const body = (await latest.json()) as { version: string; legacy?: { version: string; url: string; sha256: string } };
  expect(body.version).toBe("0.8.20");
  expect(body.legacy?.version).toBe("0.8.19");
  expect(body.legacy?.url).toContain("/api/desktop/download/0.8.19/TALOS_0.8.19_universal.dmg");
  expect((await server().app.request(new URL(body.legacy?.url ?? "", "http://x").pathname)).status).toBe(200);
  await (t as TestServer | null)?.close();
  t = null;

  // On: the Mac goes to Electron.
  update = await make(true);
  expect(await update(mac("0.8.19"))).toMatchObject({ version: "0.8.20" });
  await (t as TestServer | null)?.close();

  // With no Electron release, the newest Tauri one is the newest, and there is no second link.
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: fakeGithub([tauri]).fetch });
  const only = (await (await server().app.request("/api/desktop/latest?target=darwin&arch=aarch64")).json()) as {
    legacy?: unknown;
  };
  expect(only.legacy).toBeUndefined();
});

test("a Linux AppImage of the Tauri era keeps the Tauri release until the Linux bridge is on", async () => {
  const files = (v: string, arch: string) => [
    `TALOS_${v}_${arch}.deb`,
    `TALOS_${v}_${arch}.deb.sha256`,
    `TALOS_${v}_${arch}.AppImage`,
    `TALOS_${v}_${arch}.AppImage.sha256`,
    `TALOS_${v}_${arch}.AppImage.sig`,
  ];
  // 0.8.20 is Electron's (each architecture's own `latest-linux*.yml`), 0.8.19 the last Tauri one.
  const electron = release("0.8.20", {
    assets: [
      ...files("0.8.20", "amd64"),
      ...files("0.8.20", "arm64"),
      "latest-linux.yml",
      "latest-linux-arm64.yml",
    ].map(asset),
  });
  const tauri = release("0.8.19", { assets: [...files("0.8.19", "amd64"), ...files("0.8.19", "arm64")].map(asset) });
  const make = async (bridge: boolean) => {
    t = await createTestServer({
      env: { DESKTOP_RELEASES_TOKEN: "ghp_test", ...(bridge ? { DESKTOP_BRIDGE_LINUX: "true" } : {}) },
      desktopFetch: fakeGithub([electron, tauri]).fetch,
    });
    return async (query: string) => {
      const res = await server().app.request(`/api/desktop/update?${query}`);
      return res.status === 200 ? ((await res.json()) as { version: string; url: string }) : res.status;
    };
  };
  const image = (arch: string, current: string, bundle = "appimage") =>
    `target=linux&arch=${arch}&bundle=${bundle}&current=${current}`;

  let update = await make(false);
  expect(await update(image("x86_64", "0.8.19"))).toBe(204);
  expect(await update(image("aarch64", "0.8.19"))).toBe(204);
  expect(await update(image("x86_64", "0.8.18"))).toMatchObject({ version: "0.8.19" });
  // The page still offers the newest build.
  const latest = (await (await server().app.request("/api/desktop/latest?target=linux&arch=x86_64")).json()) as {
    version: string;
  };
  expect(latest.version).toBe("0.8.20");
  await (t as TestServer | null)?.close();

  update = await make(true);
  const x64 = (await update(image("x86_64", "0.8.19"))) as { version: string; url: string };
  expect(x64.version).toBe("0.8.20");
  expect(x64.url.endsWith("TALOS_0.8.20_amd64.AppImage")).toBe(true);
  expect(await update(image("aarch64", "0.8.19"))).toMatchObject({ version: "0.8.20" });
  // A deb never updates in place.
  expect(await update(image("x86_64", "0.8.19", "deb"))).toBe(204);
});

/** 0.8.20 is the first Electron release (its manifests), 0.8.19 the last Tauri one, for the three systems. */
function bridgeReleases() {
  const tauri = (v: string) => [
    `TALOS_${v}_universal.dmg`,
    `TALOS_${v}_universal.dmg.sha256`,
    `TALOS_${v}_universal.app.tar.gz`,
    `TALOS_${v}_universal.app.tar.gz.sig`,
    ...["x64", "arm64"].flatMap((a) => [
      `TALOS_${v}_${a}-setup.exe`,
      `TALOS_${v}_${a}-setup.exe.sha256`,
      `TALOS_${v}_${a}-setup.exe.sig`,
    ]),
    ...["amd64", "arm64"].flatMap((a) => [
      `TALOS_${v}_${a}.deb`,
      `TALOS_${v}_${a}.deb.sha256`,
      `TALOS_${v}_${a}.AppImage`,
      `TALOS_${v}_${a}.AppImage.sha256`,
      `TALOS_${v}_${a}.AppImage.sig`,
    ]),
  ];
  const electron = release("0.8.20", {
    assets: [...tauri("0.8.20"), "latest-mac.yml", "latest.yml", "latest-linux.yml", "latest-linux-arm64.yml"].map(
      asset,
    ),
  });
  return fakeGithub([electron, release("0.8.19", { assets: tauri("0.8.19").map(asset) })]);
}

const SYSTEMS = {
  mac: "target=darwin&arch=x86_64&bundle=app",
  windows: "target=windows&arch=x86_64&bundle=nsis",
  "windows-arm64": "target=windows&arch=aarch64&bundle=nsis",
  linux: "target=linux&arch=x86_64&bundle=appimage",
  "linux-arm64": "target=linux&arch=aarch64&bundle=appimage",
} as const;

/** What an app on 0.8.19 is offered: the version, or the status (204) when there is nothing to install. */
async function offered(query: string, headers: Record<string, string> = {}) {
  const res = await server().app.request(`/api/desktop/update?${query}&current=0.8.19`, { headers });
  expect(res.headers.get("cache-control")).toBe("no-store");
  return res.status === 200 ? ((await res.json()) as { version: string }).version : res.status;
}

test("each bridge switch opens its own system, Windows' for both its architectures", async () => {
  const github = bridgeReleases();
  const run = async (env: Record<string, string>) => {
    t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test", ...env }, desktopFetch: github.fetch });
    const answers: Record<string, unknown> = {};
    for (const [name, query] of Object.entries(SYSTEMS)) answers[name] = await offered(query);
    await (t as TestServer | null)?.close();
    t = null;
    return answers;
  };
  const off = 204;
  expect(await run({})).toEqual({ mac: off, windows: off, "windows-arm64": off, linux: off, "linux-arm64": off });
  expect(await run({ DESKTOP_BRIDGE_WINDOWS: "true" })).toEqual({
    mac: off,
    windows: "0.8.20",
    "windows-arm64": "0.8.20",
    linux: off,
    "linux-arm64": off,
  });
  expect(await run({ DESKTOP_BRIDGE_MAC: "true" })).toMatchObject({ mac: "0.8.20", windows: off, linux: off });
  expect(await run({ DESKTOP_BRIDGE_LINUX: "true" })).toMatchObject({
    mac: off,
    windows: off,
    linux: "0.8.20",
    "linux-arm64": "0.8.20",
  });
});

test("an address of DESKTOP_BRIDGE_TEST_IPS gets the bridge on every system with the switches off; no header can claim one", async () => {
  const github = bridgeReleases();
  t = await createTestServer({
    env: {
      DESKTOP_RELEASES_TOKEN: "ghp_test",
      DESKTOP_BRIDGE_TEST_IPS: "203.0.113.7, 198.51.100.0/24, 2001:db8:abcd::/48",
    },
    desktopFetch: github.fetch,
  });
  const everywhere = async (headers: Record<string, string>) => {
    const all: unknown[] = [];
    for (const query of Object.values(SYSTEMS)) all.push(await offered(query, headers));
    return all;
  };
  const yes = Array(5).fill("0.8.20");
  const no = Array(5).fill(204);
  // The proxy in front sets x-forwarded-for to the client alone: an address, a range's, an IPv6 range's, a mapped one.
  expect(await everywhere({ "x-forwarded-for": "203.0.113.7" })).toEqual(yes);
  expect(await everywhere({ "x-forwarded-for": "198.51.100.200" })).toEqual(yes);
  expect(await everywhere({ "x-forwarded-for": "2001:db8:abcd:1::9" })).toEqual(yes);
  expect(await everywhere({ "x-forwarded-for": "::ffff:203.0.113.7" })).toEqual(yes);
  // Out of the list; nothing at all; a proxy's own internal hop after the client.
  expect(await everywhere({ "x-forwarded-for": "192.0.2.5" })).toEqual(no);
  expect(await everywhere({ "x-forwarded-for": "2001:db8:ffff::1" })).toEqual(no);
  expect(await everywhere({})).toEqual(no);
  expect(await everywhere({ "x-forwarded-for": "203.0.113.7, 100.64.0.2" })).toEqual(yes);
  // Forged: a listed address written by the client (further left), or in the headers a proxy sets for itself or Cloudflare does.
  expect(await everywhere({ "x-forwarded-for": "203.0.113.7, 192.0.2.5" })).toEqual(no);
  expect(await everywhere({ "x-forwarded-for": "203.0.113.7, 198.51.100.1, 192.0.2.5" })).toEqual(no);
  expect(await everywhere({ "x-real-ip": "203.0.113.7" })).toEqual(no);
  expect(await everywhere({ "cf-connecting-ip": "203.0.113.7" })).toEqual(no);
  expect(await everywhere({ "true-client-ip": "203.0.113.7", forwarded: "for=203.0.113.7" })).toEqual(no);
  expect(
    await everywhere({ "x-forwarded-for": "192.0.2.5", "x-real-ip": "203.0.113.7", "cf-connecting-ip": "203.0.113.7" }),
  ).toEqual(no);
  // What the list never touches: the page's latest build and the downloads are the same for every address.
  for (const headers of [{}, { "x-forwarded-for": "203.0.113.7" }] as Record<string, string>[]) {
    const latest = await server().app.request("/api/desktop/latest?target=windows&arch=x86_64", { headers });
    expect(((await latest.json()) as { version: string }).version).toBe("0.8.20");
    const old = await server().app.request("/api/desktop/download/0.8.19/TALOS_0.8.19_x64-setup.exe", { headers });
    expect(old.status).toBe(200);
  }
});

test("a Tauri app's own 'new version' check names what its updater installs, not a build it can't reach", async () => {
  // The Tauri app reads `/desktop/latest` from its web view (its origin) for the notice and the notes, and installs from
  // `/desktop/update`: until its system's bridge is on, both say the newest Tauri release (0.8.19 here).
  const github = bridgeReleases();
  const read = async (query: string, headers: Record<string, string>) => {
    const res = await server().app.request(`/api/desktop/latest?${query}`, { headers });
    const body = (await res.json()) as { version: string; url: string; legacy?: unknown };
    return { version: body.version, url: body.url, legacy: body.legacy, cache: res.headers.get("cache-control") };
  };
  const ORIGINS = { mac: "tauri://localhost", windows: "http://tauri.localhost", linux: "tauri://localhost" };
  const QUERIES = {
    mac: "target=darwin&arch=aarch64",
    windows: "target=windows&arch=x86_64",
    linux: "target=linux&arch=x86_64",
  };
  const versions = async (headers: Record<string, string> = {}) => {
    const all: Record<string, string> = {};
    for (const [name, query] of Object.entries(QUERIES)) {
      all[name] = (await read(query, { origin: ORIGINS[name as keyof typeof ORIGINS], ...headers })).version;
    }
    return all;
  };

  t = await createTestServer({
    env: { DESKTOP_RELEASES_TOKEN: "ghp_test", DESKTOP_BRIDGE_TEST_IPS: "203.0.113.7" },
    desktopFetch: github.fetch,
  });
  // Switches off: every Tauri app is told 0.8.19, with its download, and no answer is kept by a cache.
  expect(await versions()).toEqual({ mac: "0.8.19", windows: "0.8.19", linux: "0.8.19" });
  const mac = await read(QUERIES.mac, { origin: ORIGINS.mac });
  expect(mac.url).toContain("/api/desktop/download/0.8.19/TALOS_0.8.19_universal.dmg");
  expect(mac.legacy).toBeUndefined();
  expect(mac.cache).toBe("no-store");
  // The same updater says the same: nothing past 0.8.19 to install.
  expect(await offered(SYSTEMS.mac)).toBe(204);
  // A listed address gets the bridge, so it is told about the Electron build too.
  expect(await versions({ "x-forwarded-for": "203.0.113.7" })).toEqual({
    mac: "0.8.20",
    windows: "0.8.20",
    linux: "0.8.20",
  });
  // The download page, the Electron app and any other origin keep the newest build and the Mac's last Tauri one beside it.
  for (const headers of [{}, { origin: "https://talos.app" }, { origin: "file://" }] as Record<string, string>[]) {
    const page = await read(QUERIES.mac, headers);
    expect(page.version).toBe("0.8.20");
    expect((page.legacy as { version: string } | undefined)?.version).toBe("0.8.19");
  }
  await (t as TestServer | null)?.close();
  t = null;

  // A system's switch on: its Tauri apps are told 0.8.20, the others keep 0.8.19.
  t = await createTestServer({
    env: { DESKTOP_RELEASES_TOKEN: "ghp_test", DESKTOP_BRIDGE_LINUX: "true" },
    desktopFetch: github.fetch,
  });
  expect(await versions()).toEqual({ mac: "0.8.19", windows: "0.8.19", linux: "0.8.20" });
  await (t as TestServer | null)?.close();
  t = null;

  // No Tauri release at all (a server that only ever published Electron builds): the newest build, not a 404.
  t = await createTestServer({
    env: { DESKTOP_RELEASES_TOKEN: "ghp_test" },
    desktopFetch: fakeGithub([
      release("0.8.20", {
        assets: ["TALOS_0.8.20_universal.dmg", "TALOS_0.8.20_universal.dmg.sha256", "latest-mac.yml"].map(asset),
      }),
    ]).fetch,
  });
  expect((await read(QUERIES.mac, { origin: ORIGINS.mac })).version).toBe("0.8.20");
});

test("DESKTOP_BRIDGE_TEST_IPS: valid entries parse, and one that is not an address or a range stops the boot", async () => {
  const { loadConfig } = await import("@talos/config");
  const base = { DATABASE_URL: "sqlite:////tmp/talos-config-test.db", AGENTES_SECRET: "x".repeat(48) };
  expect(loadConfig({ ...base }).DESKTOP_BRIDGE_TEST_IPS).toEqual([]);
  expect(
    loadConfig({ ...base, DESKTOP_BRIDGE_TEST_IPS: " 203.0.113.7 ,2001:db8::/32, 10.0.0.0/8," })
      .DESKTOP_BRIDGE_TEST_IPS,
  ).toEqual(["203.0.113.7", "2001:db8::/32", "10.0.0.0/8"]);
  for (const bad of [
    "nonsense",
    "203.0.113.7/33",
    "2001:db8::/129",
    "203.0.113.7/",
    "1.2.3.4/8/9",
    "203.0.113.7;5",
    "999.1.1.1",
  ]) {
    expect(() => loadConfig({ ...base, DESKTOP_BRIDGE_TEST_IPS: `203.0.113.8,${bad}` })).toThrow();
  }
});

test("download links are on PUBLIC_URL, whatever address the request came in on", async () => {
  const signed = release("0.6.0", {
    assets: [
      asset("agentes_0.6.0_universal.dmg"),
      asset("agentes_0.6.0_universal.dmg.sha256"),
      asset("agentes_0.6.0_universal.app.tar.gz"),
      asset("agentes_0.6.0_universal.app.tar.gz.sig"),
    ],
  });
  t = await createTestServer({
    env: { DESKTOP_RELEASES_TOKEN: "ghp_test", PUBLIC_URL: "https://app.agentes.chat" },
    desktopFetch: fakeGithub([signed]).fetch,
  });
  const links = async (site: string) => {
    const latest = await server().app.request(`${site}/api/desktop/latest?target=darwin&arch=arm64`);
    const update = await server().app.request(`${site}/api/desktop/update?target=darwin&arch=aarch64&current=0.5.5`);
    return [((await latest.json()) as { url: string }).url, ((await update.json()) as { url: string }).url];
  };
  const onPublicUrl = [
    "https://app.agentes.chat/api/desktop/download/0.6.0/agentes_0.6.0_universal.dmg",
    "https://app.agentes.chat/api/desktop/download/0.6.0/agentes_0.6.0_universal.app.tar.gz",
  ];
  expect(await links("https://agentes.chat")).toEqual(onPublicUrl);
  expect(await links("https://app.agentes.chat")).toEqual(onPublicUrl);
});

test("download streams an asset of a desktop-v* release, as an attachment; nothing else", async () => {
  const github = fakeGithub([release("0.2.0"), { tag_name: "v1.0.0", assets: [asset("secret.txt")] }]);
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: github.fetch });
  const res = await server().app.request("/api/desktop/download/0.2.0/agentes_0.2.0_universal.dmg");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-disposition")).toBe('attachment; filename="TALOS_0.2.0_universal.dmg"');
  expect(res.headers.get("content-type")).toBe("application/x-apple-diskimage");
  expect(await res.text()).toBe("DMG-BYTES");
  expect((await server().app.request("/api/desktop/download/0.2.0/other.dmg")).status).toBe(404);
  expect((await server().app.request("/api/desktop/download/1.0.0/secret.txt")).status).toBe(404);
  expect((await server().app.request("/api/desktop/download/..%2F..%2Fx/a.dmg")).status).toBe(404);
});

test("a whole download goes to the public mirror's copy when it has the same file; otherwise it is streamed", async () => {
  const sized = (name: string, size: number) => ({ ...asset(name), size });
  const github = fakeGithub([
    release("0.3.0", { assets: [sized("TALOS_0.3.0_universal.dmg", 9), sized("TALOS_0.3.0_x64-setup.exe", 9)] }),
  ]);
  const MIRROR = "https://github.com/TALOSAPP/talos/releases/download/talos-desktop-v0.3.0/";
  const mirrorCalls: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith("https://github.com/")) return github.fetch(input, init);
    mirrorCalls.push(url);
    // The mirror asks without our token, and only for the file's size.
    expect(init?.method).toBe("HEAD");
    expect(new Headers(init?.headers).get("authorization")).toBeNull();
    // The mirror has the dmg with its size, and an exe of another size (not the same file).
    if (url === `${MIRROR}TALOS_0.3.0_universal.dmg`) return new Response(null, { headers: { "content-length": "9" } });
    if (url === `${MIRROR}TALOS_0.3.0_x64-setup.exe`) return new Response(null, { headers: { "content-length": "7" } });
    return new Response(null, { status: 404 });
  }) as typeof globalThis.fetch;
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: fetch });

  const dmg = await server().app.request("/api/desktop/download/0.3.0/TALOS_0.3.0_universal.dmg");
  expect(dmg.status).toBe(302);
  expect(dmg.headers.get("location")).toBe(`${MIRROR}TALOS_0.3.0_universal.dmg`);
  // The mirror's answer is kept: a second download doesn't ask it again.
  await server().app.request("/api/desktop/download/0.3.0/TALOS_0.3.0_universal.dmg");
  expect(mirrorCalls.filter((u) => u.endsWith(".dmg"))).toHaveLength(1);
  // A resumed download keeps coming from here, where it started.
  const piece = await server().app.request("/api/desktop/download/0.3.0/TALOS_0.3.0_universal.dmg", {
    headers: { range: "bytes=4-" },
  });
  expect(piece.status).toBe(206);
  // A file of another size on the mirror is not the same file: streamed from the private release.
  const exe = await server().app.request("/api/desktop/download/0.3.0/TALOS_0.3.0_x64-setup.exe");
  expect(exe.status).toBe(200);
  expect(await exe.text()).toBe("DMG-BYTES");
  // Never a redirect for a file the private release doesn't have.
  expect((await server().app.request("/api/desktop/download/0.3.0/TALOS_0.3.0_amd64.deb")).status).toBe(404);
});

test("with DESKTOP_DOWNLOADS_REPO=off every download is streamed", async () => {
  const github = fakeGithub([release("0.2.0")]);
  t = await createTestServer({
    env: { DESKTOP_RELEASES_TOKEN: "ghp_test", DESKTOP_DOWNLOADS_REPO: "off" },
    desktopFetch: github.fetch,
  });
  const res = await server().app.request("/api/desktop/download/0.2.0/agentes_0.2.0_universal.dmg");
  expect(res.status).toBe(200);
  expect(github.calls.some((c) => c.url.startsWith("https://github.com/"))).toBe(false);
});

test("download takes Range requests: a piece, the rest, and a start past the end", async () => {
  const github = fakeGithub([release("0.2.0")]);
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: github.fetch });
  const url = "/api/desktop/download/0.2.0/agentes_0.2.0_universal.dmg";
  const whole = await server().app.request(url);
  expect(whole.status).toBe(200);
  expect(whole.headers.get("accept-ranges")).toBe("bytes");
  const rest = await server().app.request(url, { headers: { range: "bytes=4-" } });
  expect(rest.status).toBe(206);
  expect(rest.headers.get("content-range")).toBe("bytes 4-8/9");
  expect(rest.headers.get("content-length")).toBe("5");
  expect(rest.headers.get("accept-ranges")).toBe("bytes");
  expect(await rest.text()).toBe("BYTES");
  const past = await server().app.request(url, { headers: { range: "bytes=20-" } });
  expect(past.status).toBe(416);
  expect(past.headers.get("content-range")).toBe("bytes */9");
});

test("native packages: the newest v* release's manifest and signature, never a desktop-v* one", async () => {
  const nativeRelease = (version: string, extra: Record<string, unknown> = {}) => ({
    tag_name: `v${version}`,
    assets: [asset("native.json"), asset("native.json.sig"), asset(`agentes-native-${version}-linux-x64.tar.gz`)],
    ...extra,
  });
  const github = fakeGithub([
    release("9.0.0", { assets: [...release("9.0.0").assets, asset("native.json"), asset("native.json.sig")] }),
    nativeRelease("1.5.0", { draft: true }),
    nativeRelease("1.4.0"),
    nativeRelease("1.3.0"),
  ]);
  const first = await createTestServer({ desktopFetch: github.fetch });
  expect((await first.app.request("/api/native/latest")).status).toBe(404);
  await first.close();
  expect(github.calls).toEqual([]);

  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: github.fetch });
  const res = await server().app.request("/api/native/latest");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ version: "1.4.0", manifest: MANIFEST, signature: "SIGNATURE-BASE64" });
  await server().app.request("/api/native/latest");
  expect(github.calls.filter((c) => c.url.endsWith("/releases?per_page=30"))).toHaveLength(1);

  const tarball = await server().app.request("/api/native/download/1.4.0/agentes-native-1.4.0-linux-x64.tar.gz");
  expect(tarball.status).toBe(200);
  expect(tarball.headers.get("content-disposition")).toBe(
    'attachment; filename="agentes-native-1.4.0-linux-x64.tar.gz"',
  );
  // The desktop app's releases aren't the server's, and the other way round.
  expect((await server().app.request("/api/native/download/9.0.0/native.json")).status).toBe(404);
  expect((await server().app.request("/api/desktop/download/1.4.0/native.json")).status).toBe(404);
});

test("reduce over HTTP: admins or the pairer, only removing or turning off", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["ok"] }) });
  const owner = browser(server());
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const RUNNER = {
    hostname: "mac",
    os: "darwin",
    arch: "arm64",
    version: "0.9.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/Users/a/agentes",
  };
  const paired = await pairComputer(server(), api, { ...RUNNER, exec: true });
  let access = {
    folders: [{ path: "/Users/a/Projects", agents: [] as string[] }],
    tools: { claude: true, codex: false, commands: true },
  };
  const hub = server().engine.machineHub;
  const sent: ServerFrame[] = [];
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      sent.push(frame);
      if (frame.type !== "request" || frame.op !== "access.reduce") return;
      if (frame.disableTool) access = { ...access, tools: { ...access.tools, [frame.disableTool]: false } };
      if (frame.removeFolder) access = { ...access, folders: [] };
      const result = JSON.stringify({ type: "result", id: frame.id, ok: true, data: { access } });
      setTimeout(() => void hub.message(conn, result), 1);
    },
    close() {},
  });
  await hub.message(conn, JSON.stringify({ type: "hello", token: paired.token, ...RUNNER, exec: true, access }));

  const list = (await (await api("/machines")).json()) as { machines: { access: unknown; protocol: number }[] };
  expect(list.machines[0]).toMatchObject({ access, protocol: MACHINE_PROTOCOL_VERSION });
  // Never widens: nothing but removing a folder or turning a tool off is accepted.
  const widen = await api(`/machines/${paired.machineId}/access/reduce`, { json: { addFolder: { path: "/" } } });
  expect(widen.status).toBe(400);
  const res = await api(`/machines/${paired.machineId}/access/reduce`, { json: { disableTool: "commands" } });
  expect(res.status).toBe(200);
  expect(((await res.json()) as { access: typeof access }).access.tools.commands).toBe(false);
  expect(sent.some((s) => s.type === "request" && s.op === "access.reduce" && s.disableTool === "commands")).toBe(true);
  const offCursor = await api(`/machines/${paired.machineId}/access/reduce`, { json: { disableTool: "cursor" } });
  expect(offCursor.status).toBe(200);
  expect(((await offCursor.json()) as { access: { tools: { cursor?: boolean } } }).access.tools.cursor).toBe(false);
  const offOpencode = await api(`/machines/${paired.machineId}/access/reduce`, { json: { disableTool: "opencode" } });
  expect(offOpencode.status).toBe(200);
  expect(((await offOpencode.json()) as { access: { tools: { opencode?: boolean } } }).access.tools.opencode).toBe(
    false,
  );
  // A sign-up and a pairing on a fresh database: seconds on a loaded runner, and the preload's longer
  // default timeout reaches only the first test file of a run.
}, 30_000);

test("the saved name of a desktop build carries the product's name; native packages keep theirs", () => {
  expect(savedName("agentes_0.2.0_universal.dmg", "desktop")).toBe("TALOS_0.2.0_universal.dmg");
  expect(savedName("agentes_0.2.0_x64-setup.exe", "desktop")).toBe("TALOS_0.2.0_x64-setup.exe");
  expect(savedName("native.json", "desktop")).toBe("native.json");
  expect(savedName("agentes-native-1.4.0-linux-x64.tar.gz", "native")).toBe("agentes-native-1.4.0-linux-x64.tar.gz");
});

test("electron-update: each system's manifest from the newest release that has it, and the builds they name", async () => {
  // 0.4.0 was a Mac-only build: Windows keeps the manifest of 0.3.0; Linux has none yet. 0.5.0 is a draft.
  const github = fakeGithub([
    release("0.5.0", { draft: true, assets: [asset("latest-mac.yml"), asset("TALOS_0.5.0_universal.zip")] }),
    release("0.4.0", {
      assets: [
        asset("latest-mac.yml"),
        asset("TALOS_0.4.0_universal.zip"),
        asset("TALOS_0.4.0_universal.zip.blockmap"),
        asset("TALOS_0.4.0_universal.dmg"),
      ],
    }),
    release("0.3.0", { assets: [asset("latest.yml"), asset("TALOS_0.3.0_x64.exe")] }),
  ]);
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: github.fetch });
  const feed = (file: string, init?: RequestInit) => server().app.request(`/api/desktop/electron-update/${file}`, init);

  const mac = await feed("latest-mac.yml");
  expect(mac.status).toBe(200);
  expect(mac.headers.get("content-type")).toContain("text/yaml");
  expect(await mac.text()).toBe("# latest-mac.yml\nversion: latest-mac.yml\n");
  expect(github.calls.some((c) => c.url.endsWith("/assets/latest-mac.yml"))).toBe(true);
  const windows = await feed("latest.yml");
  expect(windows.status).toBe(200);
  expect(await windows.text()).toContain("latest.yml");
  expect((await feed("latest-linux.yml")).status).toBe(404);
  expect((await feed("latest-linux-arm64.yml")).status).toBe(404);
  // Only the four manifests of electron-updater: anything else never reaches GitHub.
  const before = github.calls.length;
  for (const file of ["latest-freebsd.yml", "latest-mac.yaml", "..%2Flatest.yml", "latest-mac.yml.sig"]) {
    expect((await feed(file)).status).toBe(404);
  }
  expect(github.calls).toHaveLength(before);

  // A build, whole: the file as the release published it, under our headers; the signed URL never gets our token.
  const zip = await feed("TALOS_0.4.0_universal.zip");
  expect(zip.status).toBe(200);
  expect(await zip.text()).toBe("DMG-BYTES");
  expect(zip.headers.get("accept-ranges")).toBe("bytes");
  expect(zip.headers.get("content-disposition")).toBe('attachment; filename="TALOS_0.4.0_universal.zip"');
  expect(github.calls.filter((c) => c.url.startsWith("https://signed.example/")).every((c) => c.auth === null)).toBe(
    true,
  );
  // A part of it, for a differential download.
  const part = await feed("TALOS_0.4.0_universal.zip.blockmap", { headers: { range: "bytes=0-1" } });
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe("bytes 0-1/9");
  expect(await part.text()).toBe("BU");
  // What the release doesn't have, a draft's files and names that aren't an app build's: nothing.
  for (const file of [
    "TALOS_0.4.0_universal.exe",
    "TALOS_0.5.0_universal.zip",
    "TALOS_0.4.0_universal.sh",
    "agentes_0.4.0_universal.zip",
    "TALOS_x.y.z_universal.zip",
    "latest",
  ]) {
    expect((await feed(file)).status).toBe(404);
  }
});

test("electron-update: ranged requests of a differential download have their own, larger budget beside the 20 whole downloads a minute", async () => {
  const github = fakeGithub([
    release("0.4.0", {
      assets: [asset("TALOS_0.4.0_universal.zip"), asset("TALOS_0.4.0_universal.zip.blockmap")],
    }),
  ]);
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: github.fetch });
  const feed = (file: string, init?: RequestInit) => server().app.request(`/api/desktop/electron-update/${file}`, init);
  const whole = "TALOS_0.4.0_universal.zip";
  const ranged = (n: number) => feed(whole, { headers: { range: `bytes=${n}-${n}` } });

  // Fifty parts of one build (a blockmap's worth) are fine: more than the whole downloads' 20 a minute.
  for (let n = 0; n < 50; n++) expect((await ranged(n % 9)).status).toBe(206);
  // The whole downloads' own bucket is untouched: its twenty are all there.
  for (let n = 0; n < 20; n++) expect((await feed(whole)).status).toBe(200);
  expect((await feed(whole)).status).toBe(429);
  // And a spent bucket of whole downloads never stops the parts.
  expect((await ranged(0)).status).toBe(206);
  // The parts have their limit too: 600 a minute (50 + 1 so far), room for a whole Mac update (222 parts) and a retry.
  for (let n = 0; n < 549; n++) expect((await ranged(n % 9)).status).toBe(206);
  expect((await ranged(0)).status).toBe(429);
});

test("electron-update: a whole build goes to the public mirror's copy, and several ranges at once are refused with 416", async () => {
  const sized = (name: string, size: number) => ({ ...asset(name), size });
  const github = fakeGithub([
    release("0.4.0", {
      assets: [sized("TALOS_0.4.0_x64-setup.exe", 9), sized("TALOS_0.4.0_x64-setup.exe.blockmap", 9)],
    }),
  ]);
  const MIRROR = "https://github.com/TALOSAPP/talos/releases/download/talos-desktop-v0.4.0/";
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith("https://github.com/")) return github.fetch(input, init);
    if (url === `${MIRROR}TALOS_0.4.0_x64-setup.exe`) return new Response(null, { headers: { "content-length": "9" } });
    return new Response(null, { status: 404 });
  }) as typeof globalThis.fetch;
  t = await createTestServer({ env: { DESKTOP_RELEASES_TOKEN: "ghp_test" }, desktopFetch: fetch });
  const feed = (file: string, init?: RequestInit) => server().app.request(`/api/desktop/electron-update/${file}`, init);

  // The whole installer: a redirect to the mirror, never 240 MB through this server.
  const whole = await feed("TALOS_0.4.0_x64-setup.exe");
  expect(whole.status).toBe(302);
  expect(whole.headers.get("location")).toBe(`${MIRROR}TALOS_0.4.0_x64-setup.exe`);
  // A file the mirror doesn't have is streamed as before.
  const blockmap = await feed("TALOS_0.4.0_x64-setup.exe.blockmap");
  expect(blockmap.status).toBe(200);
  expect(await blockmap.text()).toBe("DMG-BYTES");
  // One range is a part of a differential download, served from here.
  expect((await feed("TALOS_0.4.0_x64-setup.exe", { headers: { range: "bytes=0-1" } })).status).toBe(206);
  // Several at once (builds before 0.8.35): refused at once, so the updater takes the whole file instead.
  const before = github.calls.length;
  const several = await feed("TALOS_0.4.0_x64-setup.exe", { headers: { range: "bytes=0-1, 4-5" } });
  expect(several.status).toBe(416);
  expect(several.headers.get("accept-ranges")).toBe("bytes");
  expect(github.calls).toHaveLength(before);
});

test("electron-update: without a token it answers 404, and a build's version is the one its name carries", async () => {
  const github = fakeGithub([release("0.2.0")]);
  t = await createTestServer({ desktopFetch: github.fetch });
  expect((await server().app.request("/api/desktop/electron-update/latest-mac.yml")).status).toBe(404);
  expect((await server().app.request("/api/desktop/electron-update/TALOS_0.2.0_universal.zip")).status).toBe(404);
  expect(github.calls).toEqual([]);
  expect(electronBuildVersion("TALOS_1.2.3_universal.zip")).toBe("1.2.3");
  expect(electronBuildVersion("TALOS_1.2.3-beta.1_x64.exe")).toBe("1.2.3-beta.1");
  expect(electronBuildVersion("TALOS_1.2.3_arm64.AppImage")).toBe("1.2.3");
  expect(electronBuildVersion("TALOS_1.2.3_amd64.deb.blockmap")).toBe("1.2.3");
  expect(electronBuildVersion("TALOS_1.2_universal.zip")).toBeNull();
  expect(electronBuildVersion("TALOS_1.2.3_universal.tar.gz")).toBeNull();
  expect(electronBuildVersion("../TALOS_1.2.3_universal.zip")).toBeNull();
});

test("split macOS releases serve arm64 and x64 builds independently while keeping Tauri legacy on both", async () => {
  const split = release("0.9.0", {
    assets: [
      asset("TALOS_0.9.0_arm64.dmg"),
      asset("TALOS_0.9.0_arm64.dmg.sha256"),
      asset("TALOS_0.9.0_arm64.app.tar.gz"),
      asset("TALOS_0.9.0_arm64.app.tar.gz.sig"),
      asset("TALOS_0.9.0_x64.dmg"),
      asset("TALOS_0.9.0_x64.dmg.sha256"),
      asset("TALOS_0.9.0_x64.app.tar.gz"),
      asset("TALOS_0.9.0_x64.app.tar.gz.sig"),
      asset("TALOS_0.9.0_arm64.zip"),
      asset("TALOS_0.9.0_x64.zip"),
      asset("latest-mac.yml"),
    ],
  });
  const tauri = release("0.8.19", {
    assets: [
      asset("TALOS_0.8.19_universal.dmg"),
      asset("TALOS_0.8.19_universal.dmg.sha256"),
      asset("TALOS_0.8.19_universal.app.tar.gz"),
      asset("TALOS_0.8.19_universal.app.tar.gz.sig"),
    ],
  });
  t = await createTestServer({
    env: { DESKTOP_RELEASES_TOKEN: "ghp_test", DESKTOP_DOWNLOADS_REPO: "off", DESKTOP_BRIDGE_MAC: "true" },
    desktopFetch: fakeGithub([split, tauri]).fetch,
  });

  const armLatest = (await (await server().app.request("/api/desktop/latest?target=darwin&arch=aarch64")).json()) as {
    url: string;
    legacy?: { url: string };
  };
  expect(armLatest.url).toBe("http://localhost:3000/api/desktop/download/0.9.0/TALOS_0.9.0_arm64.dmg");
  expect(armLatest.legacy?.url).toBe("http://localhost:3000/api/desktop/download/0.8.19/TALOS_0.8.19_universal.dmg");

  const x64Latest = (await (await server().app.request("/api/desktop/latest?target=darwin&arch=x86_64")).json()) as {
    url: string;
    legacy?: { url: string };
  };
  expect(x64Latest.url).toBe("http://localhost:3000/api/desktop/download/0.9.0/TALOS_0.9.0_x64.dmg");
  expect(x64Latest.legacy?.url).toBe("http://localhost:3000/api/desktop/download/0.8.19/TALOS_0.8.19_universal.dmg");

  // Default arch when omitted stays ARM64 on macOS.
  const redirDefault = await server().app.request("/api/desktop/download/latest?target=darwin");
  expect(redirDefault.headers.get("location")).toBe(
    "http://localhost:3000/api/desktop/download/0.9.0/TALOS_0.9.0_arm64.dmg",
  );
  const redirX64 = await server().app.request("/api/desktop/download/latest?target=darwin&arch=x64");
  expect(redirX64.headers.get("location")).toBe("http://localhost:3000/api/desktop/download/0.9.0/TALOS_0.9.0_x64.dmg");

  // Tauri bridge updater serves per-arch .app.tar.gz too.
  const updArm = (await (
    await server().app.request("/api/desktop/update?target=darwin&arch=aarch64&bundle=app&current=0.8.19")
  ).json()) as { url: string };
  expect(updArm.url).toBe("http://localhost:3000/api/desktop/download/0.9.0/TALOS_0.9.0_arm64.app.tar.gz");
  const updX64 = (await (
    await server().app.request("/api/desktop/update?target=darwin&arch=x86_64&bundle=app&current=0.8.19")
  ).json()) as { url: string };
  expect(updX64.url).toBe("http://localhost:3000/api/desktop/download/0.9.0/TALOS_0.9.0_x64.app.tar.gz");

  // Electron updater endpoint streams both arch zips and latest-mac.yml.
  expect((await server().app.request("/api/desktop/electron-update/latest-mac.yml")).status).toBe(200);
  expect((await server().app.request("/api/desktop/electron-update/TALOS_0.9.0_arm64.zip")).status).toBe(200);
  expect((await server().app.request("/api/desktop/electron-update/TALOS_0.9.0_x64.zip")).status).toBe(200);
});
