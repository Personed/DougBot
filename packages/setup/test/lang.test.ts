import { afterEach, describe, expect, test } from "bun:test";
import { detectLang, localeLang, parseLang, setLang, TEXTS } from "../src/lang";
import {
  COMPUTER_PROBLEMS,
  checkRequirements,
  computerOffer,
  diskProblem,
  envHeader,
  GUIDE_URL,
  nextSteps,
  type PlanInput,
  PROBLEMS,
  parseOptions,
  planSteps,
  sshTarget,
  tailscaleKeyProblem,
} from "../src/lib";

afterEach(() => setLang("en"));

describe("which language", () => {
  test("a locale: Portuguese for a Portuguese one and for one that names no language, English for the rest", () => {
    for (const LANG of ["pt_BR.UTF-8", "pt_PT.UTF-8", "pt", "", "C", "C.UTF-8", "POSIX"]) {
      expect([LANG, localeLang({ LANG })]).toEqual([LANG, "pt"]);
    }
    expect(localeLang({})).toBe("pt");
    for (const LANG of ["en_US.UTF-8", "en_GB", "es_ES.UTF-8", "de_DE.UTF-8", "zh_CN.UTF-8"]) {
      expect([LANG, localeLang({ LANG })]).toEqual([LANG, "en"]);
    }
    // POSIX's order: LC_ALL, then LC_MESSAGES, then LANG.
    expect(localeLang({ LANG: "en_US.UTF-8", LC_ALL: "pt_BR.UTF-8" })).toBe("pt");
    expect(localeLang({ LANG: "pt_BR.UTF-8", LC_MESSAGES: "en_US.UTF-8" })).toBe("en");
    expect(localeLang({ LANG: "pt_BR.UTF-8", LC_MESSAGES: "en_US.UTF-8", LC_ALL: "pt_BR" })).toBe("pt");
  });

  test("asked for by name, --lang wins over TALOS_SETUP_LANG, TALOS_LANG and the locale", () => {
    const en = { LANG: "en_US.UTF-8" };
    expect(detectLang(["--lang", "pt"], { ...en, TALOS_LANG: "en" })).toBe("pt");
    expect(detectLang(["--lang=en"], { LANG: "pt_BR.UTF-8" })).toBe("en");
    expect(detectLang(["--lang", "en", "--lang", "pt-BR"], en)).toBe("pt");
    expect(detectLang([], { ...en, TALOS_LANG: "pt" })).toBe("pt");
    expect(detectLang([], { ...en, TALOS_SETUP_LANG: "pt", TALOS_LANG: "en" })).toBe("pt");
    expect(detectLang([], { LANG: "pt_BR.UTF-8", TALOS_LANG: " EN_us " })).toBe("en");
    // Not a language it speaks: refused by parseOptions, in the locale's.
    expect(detectLang(["--lang", "fr"], en)).toBe("en");
    expect(parseLang("portuguese")).toBeNull();
  });

  test("--lang is an option, checked like the others and said in the run's language", () => {
    expect(parseOptions(["--lang", "pt-BR"], {})).toMatchObject({ options: { lang: "pt" } });
    expect(parseOptions([], { TALOS_SETUP_LANG: "en" })).toMatchObject({ options: { lang: "en" } });
    expect(parseOptions(["--lang", "fr"], {})).toEqual({ error: "--lang is pt or en." });
    expect(parseOptions([], { TALOS_LANG: "fr" })).toEqual({ error: "TALOS_LANG is pt or en." });
    setLang("pt");
    expect(parseOptions(["--network", "vpn"], {})).toEqual({ error: "--network é tailscale, domain ou local." });
    expect(parseOptions(["--frobnicate"], {})).toEqual({
      error: "A opção '--frobnicate' não existe. Rode com --help para ver as opções.",
    });
    expect(parseOptions(["--domain"], {})).toMatchObject({ error: expect.stringMatching(/^Uma opção está sem valor/) });
    expect(parseOptions(["solto"], {})).toMatchObject({ error: expect.stringMatching(/^Há um texto solto/) });
  });
});

describe("the words", () => {
  /** Said the same in both: commands, file lines and names that have no other word. */
  const SAME = new Set([
    "number",
    "tailscale.statusPlan",
    "plan.url",
    "ui.startTailscale",
    "ui.appLabel",
    "options.unreadable.same",
  ]);

  /** Every text of a language by its dotted key; a function's, said with a marker for each value it takes. */
  const said = (words: object, prefix = "", into = new Map<string, string[]>()) => {
    for (const [key, value] of Object.entries(words)) {
      const path = `${prefix}${key}`;
      if (typeof value === "string") into.set(path, [value]);
      else if (Array.isArray(value)) into.set(path, value as string[]);
      else if (typeof value === "function") {
        const markers = Array.from({ length: 8 }, (_, i) => `«${i}»`);
        into.set(path, [(value as (...a: string[]) => string | string[])(...markers)].flat());
      } else said(value as object, `${path}.`, into);
    }
    return into;
  };
  const markers = (texts: string[]) => [...new Set(texts.join(" ").match(/«\d»/g) ?? [])].sort();

  test("every key exists in both languages, says something, carries the same values and is translated", () => {
    const en = said(TEXTS.en);
    const pt = said(TEXTS.pt);
    expect([...pt.keys()].sort()).toEqual([...en.keys()].sort());
    expect(en.size).toBeGreaterThan(250);
    for (const [key, english] of en) {
      const portuguese = pt.get(key) as string[];
      expect([key, portuguese.length]).toEqual([key, english.length]);
      for (const text of [...english, ...portuguese]) expect([key, text.trim() === ""]).toEqual([key, false]);
      expect([key, markers(portuguese)]).toEqual([key, markers(english)]);
      if (!SAME.has(key)) expect([key, portuguese.join("\n") === english.join("\n")]).toEqual([key, false]);
    }
  });

  test("--help lists the same options in both", () => {
    const options = (lang: "pt" | "en") =>
      [...TEXTS[lang].help("g", "t", "h", "a", "s", "k", "u", "r").matchAll(/^ {2}(--[a-z-]+|-h, --help)/gm)].map(
        (m) => m[1],
      );
    expect(options("pt")).toEqual(options("en"));
    expect(options("pt")).toContain("--lang");
  });

  test("the library speaks the run's language: problems, the plan and what to do next", () => {
    setLang("pt");
    expect(PROBLEMS.https.error).toStartWith("Os certificados HTTPS estão desligados");
    expect(COMPUTER_PROBLEMS.off.fix).toStartWith("Rode docker compose up -d");
    expect(tailscaleKeyProblem("abc")).toStartWith("isso não é uma chave do Tailscale");
    expect(diskProblem(1536, 6144, "linux").error).toBe(
      "Falta espaço em disco: o Docker tem 1,5 GB livres, e baixar o TALOS precisa de uns 6,0 GB.",
    );
    expect(envHeader()).toContain(GUIDE_URL);
    const machine = { platform: "linux", arch: "x64", root: true, systemd: true, bpf: true, apt: true };
    expect(computerOffer({ ...machine, connected: false, memory: 1.9 * 1024 ** 3 }, null, false, "/x")).toMatchObject({
      why: expect.stringContaining("1,9 GB de memória"),
    });
    expect(
      checkRequirements({ mac: false, simple: true, arch: "x64", exists: () => false }).map((c) => c.label),
    ).toEqual(expect.arrayContaining(["Google Chrome (o navegador dos agentes)"]));
    expect(sshTarget({}).user).toBe("<usuário>");
    const steps = nextSteps({
      network: "local",
      url: "http://localhost:3000",
      firstRun: true,
      keyExpiry: null,
      ssh: { user: "ana", host: null, port: null },
    });
    expect(steps).toEqual([
      "Abra http://localhost:3000 e crie a sua conta de dono com o link protegido de configuração que está no log do servidor (docker compose logs talos).",
      "Se isto é um servidor, abra no seu computador por um túnel SSH:\n$ ssh -L 3000:localhost:3000 ana@<endereço-do-servidor>",
      "Para entrar pelo celular, rode a instalação de novo e escolha Tailscale ou um domínio.",
    ]);
    const plan: PlanInput = {
      docker: null,
      questions: [],
      envExists: false,
      newSecrets: ["TALOS_SECRET"],
      network: "local",
      publicUrl: { now: null, next: "http://localhost:3000" },
      stop: null,
      hostname: "talos",
      tailscale: "missing",
      domain: null,
      email: "skip",
      computer: { state: "off", wasOn: false },
      requirements: { present: [], install: [] },
      telemetry: { value: "on", kept: false },
      jev: "off",
      compose: null,
      start: true,
      image: false,
    };
    expect(planSteps(plan)).toEqual([
      ".env: criar, legível só por você, com TALOS_SECRET gerado",
      "rede: só nesta máquina, http://localhost",
      "PUBLIC_URL: http://localhost:3000",
      "e-mail: nenhum por enquanto (configure SMTP_URL ou MILLIONSEND_API_KEY depois)",
      "computador dos agentes: não é esta máquina (ligue um depois em Configurações › Dispositivos)",
      "estatísticas de uso: enviadas ao TALOS (TELEMETRY=on)",
      "compose: baixar o docker-compose.yml de https://raw.githubusercontent.com/Personed/DougBot/main/docker-compose.yml",
      "ligar: docker compose up -d e esperar o /api/health",
      "fim: o endereço e o que fazer depois",
    ]);
  });
});
