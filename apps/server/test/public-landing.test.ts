import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { createApp } from "../src/app";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

const directory = mkdtempSync(join(tmpdir(), "doug-landing-"));
let server: TestServer;

function web(landing: boolean) {
  const { db, auth, adapters, config } = server;
  return createApp({
    edition: "selfhost",
    version: "test",
    modules: [],
    pingDatabase: async () => {},
    webDir: directory,
    services: { db, auth, adapters, config: { ...config, ALLOW_SIGNUP: true, LANDING_PAGE: landing } },
  });
}

beforeAll(async () => {
  server = await createTestServer();
  await Bun.write(join(directory, "index.html"), '<html lang="en">workspace</html>');
  for (const code of ["pt-BR", "en"]) {
    const file = join(directory, `.landing/${code}.html`);
    await Bun.write(file, `welcome-${code}`);
    await Bun.write(`${file}.br`, brotliCompressSync(`welcome-${code}`));
  }
});

afterAll(async () => {
  rmSync(directory, { recursive: true, force: true });
  await server.close();
});

test("the public document never replaces first setup, an account, a desktop entry or a token link", async () => {
  const app = web(true);
  const text = async (path: string, headers?: Record<string, string>) => (await app.request(path, { headers })).text();
  expect(await text("/")).toContain("workspace");
  const visitor = browser(server);
  await signUp(visitor, "landing@example.org");
  expect(await text("/")).toBe("welcome-en");
  expect(await text("/", { cookie: visitor.cookie() })).toContain("workspace");
  expect(await text("/", { authorization: "Bearer example" })).toContain("workspace");
  expect(await text("/", { "user-agent": "Electron/32" })).toContain("workspace");
  for (const path of [
    "/?open=jev",
    "/?as=test",
    "/empresas?lista=x",
    "/empresas?confirm=x",
    "/empresas?delete=x",
    "/login",
  ]) {
    expect(await text(path)).toContain("workspace");
  }
});

test("serves a compressed locale privately and falls back to the app when the build lacks a language", async () => {
  const app = web(true);
  const response = await app.request("/empresas", {
    headers: { "accept-encoding": "br", "accept-language": "en", cookie: "agentes_locale=pt-BR" },
  });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  for (const key of ["Cookie", "Accept-Language", "Accept-Encoding", "Authorization"])
    expect(response.headers.get("vary")).toContain(key);
  expect(response.headers.get("content-encoding")).toBe("br");
  expect(await response.bytes()).toEqual(new Uint8Array(brotliCompressSync("welcome-pt-BR")));
  expect(await (await app.request("/empresas/?lang=en", { headers: { "accept-language": "pt" } })).text()).toBe(
    "welcome-en",
  );
  expect(await (await app.request("/empresas?lang=fr")).text()).toContain("workspace");
});

test("the site switch cannot be bypassed via a public asset path", async () => {
  const app = web(false);
  for (const path of ["/", "/empresas", "/.landing/pt-BR.html", "/%2elanding/en.html", "/.landing/en.html.br"]) {
    const response = await app.request(path);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.text()).toContain("workspace");
  }
});
