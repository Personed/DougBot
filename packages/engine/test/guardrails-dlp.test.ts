import { describe, expect, test } from "bun:test";
import {
  checkDomainPolicy,
  checkOutboundPolicy,
  type DlpConfig,
  domainMatchesPattern,
  extractOutboundRecipients,
  extractUrlsFromToolInput,
  isValidCnpj,
  isValidCpf,
  isValidLuhn,
  maskDlpSample,
  matchesMandatoryApproval,
  normalizeDomainPattern,
  normalizePhoneTarget,
  scanDlpInput,
  scanDlpText,
  shouldScanToolForDlp,
} from "../src/guardrails-dlp";

/** Guardrails' pure checks (ADR doug-0136): DLP, domains, recipients and mandatory approvals. */

const ALL_ON = { cpf: true, cnpj: true, creditCard: true, email: true, phoneBr: true, pixKey: true };
const ALL_OFF = { cpf: false, cnpj: false, creditCard: false, email: false, phoneBr: false, pixKey: false };

function config(over: Partial<DlpConfig> = {}): DlpConfig {
  return { mode: "audit", detectors: { ...ALL_ON }, customTerms: [], scope: "all_tools", ...over };
}

function only(detector: keyof typeof ALL_ON, over: Partial<DlpConfig> = {}): DlpConfig {
  return config({ detectors: { ...ALL_OFF, [detector]: true }, ...over });
}

const VALID_CPF = "52998224725";
const VALID_CPF_FMT = "529.982.247-25";
const VALID_CNPJ = "11222333000181";
const VALID_CNPJ_FMT = "11.222.333/0001-81";

describe("checksums", () => {
  test("CPF: right check digits pass, wrong ones and repeated digits fail", () => {
    expect(isValidCpf(VALID_CPF)).toBe(true);
    expect(isValidCpf("11144477735")).toBe(true);
    expect(isValidCpf("52998224726")).toBe(false);
    expect(isValidCpf("52998224715")).toBe(false);
    for (let d = 0; d <= 9; d++) expect(isValidCpf(String(d).repeat(11))).toBe(false);
    expect(isValidCpf("5299822472")).toBe(false);
    expect(isValidCpf("529982247250")).toBe(false);
    expect(isValidCpf(VALID_CPF_FMT)).toBe(false);
  });

  test("CNPJ: right check digits pass, wrong ones and repeated digits fail", () => {
    expect(isValidCnpj(VALID_CNPJ)).toBe(true);
    expect(isValidCnpj("11444777000161")).toBe(true);
    expect(isValidCnpj("11222333000182")).toBe(false);
    expect(isValidCnpj("11222333000191")).toBe(false);
    for (let d = 0; d <= 9; d++) expect(isValidCnpj(String(d).repeat(14))).toBe(false);
    expect(isValidCnpj("1122233300018")).toBe(false);
  });

  test("Luhn: test cards pass, a changed digit, lengths outside 13–19 and repeats fail", () => {
    expect(isValidLuhn("4111111111111111")).toBe(true);
    expect(isValidLuhn("5555555555554444")).toBe(true);
    expect(isValidLuhn("378282246310005")).toBe(true);
    expect(isValidLuhn("4111111111111112")).toBe(false);
    expect(isValidLuhn("0000000000000")).toBe(false);
    expect(isValidLuhn("424242424242")).toBe(false);
    expect(isValidLuhn("42424242424242424242")).toBe(false);
  });
});

describe("scanDlpText", () => {
  test("off, or nothing to look for, passes the text through", () => {
    const text = `cpf ${VALID_CPF_FMT}`;
    expect(scanDlpText(text, config({ mode: "off" }))).toEqual({ matched: false, findings: [], redacted: text });
    expect(scanDlpText(text, config({ detectors: { ...ALL_OFF }, customTerms: ["  ", ""] }))).toEqual({
      matched: false,
      findings: [],
      redacted: text,
    });
  });

  test("CPF formatted and bare, valid only", () => {
    const r = scanDlpText(`Cliente ${VALID_CPF_FMT} e ${"11144477735"}; falso 123.456.789-00.`, only("cpf"));
    expect(r.matched).toBe(true);
    expect(r.findings).toEqual([{ detector: "cpf", count: 2, samplesMasked: ["***.***.***-25", "***.***.***-35"] }]);
    expect(r.redacted).toBe("Cliente [REDACTED:CPF] e [REDACTED:CPF]; falso 123.456.789-00.");
  });

  test("CPF digits inside longer numbers, ids and paths are not CPFs", () => {
    const cases = [
      `17334${VALID_CPF}`,
      `${VALID_CPF}999`,
      `id-${VALID_CPF}`,
      `${VALID_CPF}-abc`,
      `/files/${VALID_CPF}/x`,
      `v1.${VALID_CPF}`,
      `x${VALID_CPF}`,
      `${VALID_CPF}.5`,
    ];
    for (const text of cases) expect(scanDlpText(text, only("cpf")).matched).toBe(false);
    expect(scanDlpText("random 12345678901 here", only("cpf")).matched).toBe(false);
  });

  test("CNPJ formatted and bare", () => {
    const r = scanDlpText(`Empresa ${VALID_CNPJ_FMT} / ${VALID_CNPJ} / 11.222.333/0001-82`, only("cnpj"));
    expect(r.findings).toEqual([{ detector: "cnpj", count: 2, samplesMasked: ["**.***.***/****-81"] }]);
    expect(r.redacted).toBe("Empresa [REDACTED:CNPJ] / [REDACTED:CNPJ] / 11.222.333/0001-82");
  });

  test("credit cards with spaces or hyphens, Luhn-valid only", () => {
    const r = scanDlpText(
      "a 4111 1111 1111 1111, b 5555-5555-5555-4444, c 378282246310005, bad 4111 1111 1111 1112",
      only("creditCard"),
    );
    expect(r.findings[0]?.count).toBe(3);
    expect(r.findings[0]?.samplesMasked).toEqual(["****-****-****-1111", "****-****-****-4444", "****-****-****-0005"]);
    expect(r.redacted).toBe("a [REDACTED:CARTAO], b [REDACTED:CARTAO], c [REDACTED:CARTAO], bad 4111 1111 1111 1112");
  });

  test("a timestamp in milliseconds is not a card", () => {
    expect(scanDlpText("at 1733400000000 and 1700000000003", only("creditCard")).matched).toBe(false);
  });

  test("email", () => {
    const r = scanDlpText("Fale com Joao.Silva+x@Empresa.com.br ou ana@ex.io.", only("email"));
    expect(r.findings).toEqual([{ detector: "email", count: 2, samplesMasked: ["J***@empresa.com.br", "a***@ex.io"] }]);
    expect(r.redacted).toBe("Fale com [REDACTED:EMAIL] ou [REDACTED:EMAIL].");
  });

  test("Brazilian phones only where the shape says so", () => {
    const r = scanDlpText("Ligue +55 11 98765-4321, (21) 3456-7890, 11 98765-4321 ou +5511987654321.", only("phoneBr"));
    expect(r.findings[0]?.count).toBe(4);
    expect(r.findings[0]?.samplesMasked).toEqual(["(**) *****-4321", "(**) *****-7890"]);
    expect(r.redacted).toBe(
      "Ligue [REDACTED:TELEFONE], [REDACTED:TELEFONE], [REDACTED:TELEFONE] ou [REDACTED:TELEFONE].",
    );
    for (const text of [
      "2026-12-05",
      "12345678",
      "98765-4321",
      "11987654321",
      "em 2024 1234-5678 itens",
      "v1 2345-6789",
    ]) {
      expect(scanDlpText(text, only("phoneBr")).matched).toBe(false);
    }
  });

  test("PIX keys only beside the word pix, and they win over the other detectors", () => {
    const evp = "123e4567-e89b-12d3-a456-426614174000";
    const r = scanDlpText(`Chave PIX: ${evp}. Pix (CPF) ${VALID_CPF_FMT}. pix email ana@ex.io`, config());
    expect(r.findings).toEqual([
      { detector: "pixKey", count: 3, samplesMasked: ["[PIX:***-4000]", "[PIX:***-4725]", "[PIX:***-exio]"] },
    ]);
    expect(r.redacted).toBe("Chave PIX: [REDACTED:PIX]. Pix (CPF) [REDACTED:PIX]. pix email [REDACTED:PIX]");
    // Without the word, a UUID is an id and a CPF is a CPF.
    const plain = scanDlpText(`run ${evp} cpf ${VALID_CPF_FMT}`, config());
    expect(plain.findings.map((f) => f.detector)).toEqual(["cpf"]);
    // pixKey off: the CPF falls to its own detector.
    const off = scanDlpText(`pix: ${VALID_CPF_FMT}`, config({ detectors: { ...ALL_ON, pixKey: false } }));
    expect(off.findings.map((f) => f.detector)).toEqual(["cpf"]);
    expect(scanDlpText(`pixel ${evp}`, only("pixKey")).matched).toBe(false);
  });

  test("custom terms: case-insensitive, whole words at letter edges, longest first", () => {
    const r = scanDlpText(
      "O projeto fênix e o PROJETO FÊNIX vão bem; Fênix sozinho também. banana não é Ana.",
      config({ detectors: { ...ALL_OFF }, customTerms: ["Fênix", "Projeto Fênix", "ana", " ", "ANA"] }),
    );
    expect(r.findings).toEqual([{ detector: "customTerm", count: 4, samplesMasked: ["[REDACTED]"] }]);
    expect(r.redacted).toBe(
      "O [REDACTED:TERMO] e o [REDACTED:TERMO] vão bem; [REDACTED:TERMO] sozinho também. banana não é [REDACTED:TERMO].",
    );
  });

  test("regex characters in a term are literal", () => {
    const r = scanDlpText("custo (a+b)*2 e a+b", config({ detectors: { ...ALL_OFF }, customTerms: ["(a+b)*2"] }));
    expect(r.redacted).toBe("custo [REDACTED:TERMO] e a+b");
  });

  test("samples are capped at three distinct masks and never hold the raw value", () => {
    const emails = ["a1@x.com", "b2@y.com", "c3@z.com", "d4@w.com", "a5@x.com"].join(" ");
    const r = scanDlpText(emails, only("email"));
    expect(r.findings[0]?.count).toBe(5);
    expect(r.findings[0]?.samplesMasked).toEqual(["a***@x.com", "b***@y.com", "c***@z.com"]);
    const text = `${VALID_CPF_FMT} 4111111111111111 ana@ex.io +55 11 98765-4321`;
    const all = scanDlpText(text, config());
    const shown = JSON.stringify(all.findings);
    for (const raw of ["529.982", "41111111", "ana@", "98765"]) expect(shown).not.toContain(raw);
    expect(all.redacted).toBe("[REDACTED:CPF] [REDACTED:CARTAO] [REDACTED:EMAIL] [REDACTED:TELEFONE]");
  });
});

describe("maskDlpSample", () => {
  test("each detector's mask", () => {
    expect(maskDlpSample("cpf", VALID_CPF_FMT)).toBe("***.***.***-25");
    expect(maskDlpSample("cnpj", VALID_CNPJ)).toBe("**.***.***/****-81");
    expect(maskDlpSample("creditCard", "4111 1111 1111 1111")).toBe("****-****-****-1111");
    expect(maskDlpSample("email", "Ana@Ex.IO")).toBe("A***@ex.io");
    expect(maskDlpSample("email", "nope")).toBe("***@***");
    expect(maskDlpSample("phoneBr", "(11) 98765-4321")).toBe("(**) *****-4321");
    expect(maskDlpSample("pixKey", "123e4567-e89b-12d3-a456-426614174000")).toBe("[PIX:***-4000]");
    expect(maskDlpSample("customTerm", "segredo")).toBe("[REDACTED]");
  });
});

describe("scanDlpInput", () => {
  test("walks objects and arrays, aggregates, and never changes the input", () => {
    const input = {
      to: "ana@ex.io",
      body: { text: `CPF ${VALID_CPF_FMT}`, lines: ["ok", `outro ${"11144477735"}`, 42, null] },
      flag: true,
    };
    const before = structuredClone(input);
    const r = scanDlpInput(input, config());
    expect(input).toEqual(before);
    expect(r.matched).toBe(true);
    expect(r.findings).toEqual([
      { detector: "email", count: 1, samplesMasked: ["a***@ex.io"] },
      { detector: "cpf", count: 2, samplesMasked: ["***.***.***-25", "***.***.***-35"] },
    ]);
    expect(r.redactedInput).toEqual({
      to: "[REDACTED:EMAIL]",
      body: { text: "CPF [REDACTED:CPF]", lines: ["ok", "outro [REDACTED:CPF]", 42, null] },
      flag: true,
    });
  });

  test("off returns the input itself", () => {
    const input = { a: VALID_CPF };
    const r = scanDlpInput(input, config({ mode: "off" }));
    expect(r).toEqual({ matched: false, findings: [], redactedInput: input });
  });

  test("past the depth limit a value is scanned as JSON and replaced only when it matched", () => {
    let deep: Record<string, unknown> = { secret: VALID_CPF_FMT };
    for (let i = 0; i < 12; i++) deep = { next: deep };
    const r = scanDlpInput({ deep }, only("cpf"));
    expect(r.matched).toBe(true);
    expect(JSON.stringify(r.redactedInput)).not.toContain("529.982");
    let clean: Record<string, unknown> = { fine: "nothing" };
    for (let i = 0; i < 12; i++) clean = { next: clean };
    const c = scanDlpInput({ clean }, only("cpf"));
    expect(c.matched).toBe(false);
    expect(c.redactedInput).toEqual({ clean });
  });
});

describe("shouldScanToolForDlp", () => {
  test("all_tools scans everything", () => {
    expect(shouldScanToolForDlp({ name: "search_messages" }, "all_tools")).toBe(true);
  });

  test("outbound scans only what leaves the workspace", () => {
    expect(shouldScanToolForDlp({ name: "search_messages" }, "outbound")).toBe(false);
    expect(shouldScanToolForDlp({ name: "post_message" }, "outbound")).toBe(false);
    expect(shouldScanToolForDlp({ name: "anything" }, "outbound", true)).toBe(true);
    expect(shouldScanToolForDlp({ name: "mail_inbox_send", scope: "mail:send", connectionId: "m" }, "outbound")).toBe(
      true,
    );
    expect(shouldScanToolForDlp({ name: "mail_inbox_read", scope: "mail:read", connectionId: "m" }, "outbound")).toBe(
      false,
    );
    for (const name of [
      "whatsapp_send",
      "browser_do",
      "browser_type",
      "desktop_do",
      "web_task",
      "person_browser_do",
      "web_fetch",
    ]) {
      expect(shouldScanToolForDlp({ name }, "outbound")).toBe(true);
    }
    expect(shouldScanToolForDlp({ name: "browser_read" }, "outbound")).toBe(false);
    expect(shouldScanToolForDlp({ name: "slack_post_message", connectionId: "c" }, "outbound")).toBe(true);
    expect(shouldScanToolForDlp({ name: "slack_list_channels", connectionId: "c" }, "outbound")).toBe(false);
    expect(shouldScanToolForDlp({ name: "GMAIL_FETCH_EMAILS", connectionId: "c" }, "outbound")).toBe(false);
  });
});

describe("domain policy", () => {
  test("normalizeDomainPattern", () => {
    expect(normalizeDomainPattern("Example.COM")).toBe("example.com");
    expect(normalizeDomainPattern("  *.Example.com ")).toBe("*.example.com");
    expect(normalizeDomainPattern("https://sub.example.com/path?x=1")).toBe("sub.example.com");
    expect(normalizeDomainPattern("sub.example.com:8080")).toBe("sub.example.com");
    expect(normalizeDomainPattern("https://user:pw@sub.example.com:443/")).toBe("sub.example.com");
    expect(normalizeDomainPattern("example.com.")).toBe("example.com");
    expect(normalizeDomainPattern("")).toBeNull();
    expect(normalizeDomainPattern("*")).toBeNull();
    expect(normalizeDomainPattern("exa mple.com")).toBeNull();
    expect(normalizeDomainPattern("-bad.com")).toBeNull();
    expect(normalizeDomainPattern("[::1]")).toBeNull();
  });

  test("a plain rule covers the domain and its subdomains; a wildcard only subdomains", () => {
    expect(domainMatchesPattern("example.com", "example.com")).toBe(true);
    expect(domainMatchesPattern("www.example.com", "example.com")).toBe(true);
    expect(domainMatchesPattern("a.b.example.com", "example.com")).toBe(true);
    expect(domainMatchesPattern("notexample.com", "example.com")).toBe(false);
    expect(domainMatchesPattern("example.com.evil.io", "example.com")).toBe(false);
    expect(domainMatchesPattern("sub.example.com", "*.example.com")).toBe(true);
    expect(domainMatchesPattern("a.b.example.com", "*.example.com")).toBe(true);
    expect(domainMatchesPattern("example.com", "*.example.com")).toBe(false);
    expect(domainMatchesPattern("EXAMPLE.com", "https://Example.com/x")).toBe(true);
  });

  test("extractUrlsFromToolInput reads the address keys and a plan's steps", () => {
    expect(
      extractUrlsFromToolInput("browser_do", {
        url: "https://a.com",
        href: "https://b.com",
        targetUrl: "https://c.com",
        startUrl: "https://a.com",
        endpoint: "https://d.com/api",
        steps: [
          { do: "open", url: "https://e.com" },
          { do: "open", target: "https://f.com/x" },
          { do: "open", target: "Calculator" },
          { do: "click", target: "Buy" },
          "junk",
        ],
      }),
    ).toEqual([
      "https://a.com",
      "https://b.com",
      "https://c.com",
      "https://d.com/api",
      "https://e.com",
      "https://f.com/x",
    ]);
    expect(extractUrlsFromToolInput("x", { url: 3, steps: "no" })).toEqual([]);
  });

  test("off and no addresses allow", () => {
    expect(checkDomainPolicy(["https://evil.com"], { mode: "off", list: ["evil.com"] })).toEqual({ allowed: true });
    expect(checkDomainPolicy([], { mode: "allowlist", list: [] })).toEqual({ allowed: true });
  });

  test("denylist", () => {
    const policy = { mode: "denylist" as const, list: ["evil.com", "*.tracker.io", "not a domain"] };
    expect(checkDomainPolicy(["https://good.com/x"], policy).allowed).toBe(true);
    const v = checkDomainPolicy(["https://good.com", "https://www.Evil.com/page"], policy);
    expect(v).toMatchObject({ allowed: false, blockedDomain: "www.evil.com" });
    expect(checkDomainPolicy(["https://a.tracker.io"], policy).allowed).toBe(false);
    expect(checkDomainPolicy(["https://tracker.io"], policy).allowed).toBe(true);
    expect(checkDomainPolicy(["evil.com/path"], policy).allowed).toBe(false);
    expect(checkDomainPolicy(["::::"], policy).allowed).toBe(true);
  });

  test("allowlist fails closed", () => {
    const policy = { mode: "allowlist" as const, list: ["talos.app", "*.google.com"] };
    expect(checkDomainPolicy(["https://talos.app", "https://docs.google.com/x"], policy).allowed).toBe(true);
    expect(checkDomainPolicy(["https://www.talos.app"], policy).allowed).toBe(true);
    expect(checkDomainPolicy(["https://google.com"], policy)).toMatchObject({
      allowed: false,
      blockedDomain: "google.com",
    });
    expect(checkDomainPolicy(["https://other.com"], policy).allowed).toBe(false);
    expect(checkDomainPolicy(["file:///etc/passwd"], policy).allowed).toBe(false);
    expect(checkDomainPolicy(["http://[::"], policy).allowed).toBe(false);
    expect(checkDomainPolicy(["about:blank"], policy).allowed).toBe(true);
    expect(checkDomainPolicy(["localhost:3000/x"], { mode: "allowlist", list: ["localhost"] }).allowed).toBe(true);
    const empty = checkDomainPolicy(["https://talos.app"], { mode: "allowlist", list: [] });
    expect(empty).toMatchObject({ allowed: false, reason: "no domain is allowed yet" });
  });
});

describe("outbound recipients", () => {
  test("emails from strings, display names, lists and objects", () => {
    expect(
      extractOutboundRecipients("mail_inbox_send", "mail:send", {
        to: "Ana <Ana@Client.com>, bob@client.com",
        cc: ["c@x.io", { email: "d@y.io" }, { address: "e@z.io" }],
        bcc: [{ name: "no email" }],
        attendees: [{ email: "f@cal.com" }],
        recipients: "c@x.io",
      }),
    ).toEqual({ emails: ["ana@client.com", "bob@client.com", "c@x.io", "d@y.io", "e@z.io", "f@cal.com"], phones: [] });
    expect(extractOutboundRecipients("GOOGLECALENDAR_CREATE_EVENT", "", { attendees: ["g@x.com"] }).emails).toEqual([]);
    expect(extractOutboundRecipients("OUTLOOK_SEND_EMAIL", "", { to: "h@x.com" }).emails).toEqual(["h@x.com"]);
  });

  test("phones and WhatsApp ids as digits", () => {
    expect(normalizePhoneTarget("+55 (11) 98765-4321")).toBe("5511987654321");
    expect(normalizePhoneTarget("5511987654321@s.whatsapp.net")).toBe("5511987654321");
    expect(normalizePhoneTarget("5511987654321@c.us")).toBe("5511987654321");
    expect(
      extractOutboundRecipients("whatsapp_send", "", {
        phone: "+55 11 98765-4321",
        number: 5521912345678,
        jid: "5511987654321@s.whatsapp.net",
        chatId: "5531998887766@c.us",
        recipient: "ana@ex.io",
        to: "12",
      }),
    ).toEqual({ emails: [], phones: ["5511987654321", "5521912345678", "5531998887766"] });
  });

  const policy = {
    emailDomainsMode: "off" as const,
    emailDomains: [] as string[],
    whatsappMode: "off" as const,
    whatsappNumbers: [] as string[],
  };

  test("email allowlist and denylist hold sends, never reads", () => {
    const allow = { ...policy, emailDomainsMode: "allowlist" as const, emailDomains: ["client.com", "*.partner.io"] };
    expect(checkOutboundPolicy("mail_a_send", "mail:send", { to: "x@client.com" }, allow)).toEqual({ allowed: true });
    expect(checkOutboundPolicy("mail_a_send", "mail:send", { to: "x@sales.client.com" }, allow).allowed).toBe(true);
    expect(checkOutboundPolicy("mail_a_send", "mail:send", { to: "x@eu.partner.io" }, allow).allowed).toBe(true);
    expect(
      checkOutboundPolicy("mail_a_send", "mail:send", { to: ["x@client.com", "y@gmail.com"] }, allow),
    ).toMatchObject({
      allowed: false,
      kind: "email",
      target: "y@gmail.com",
    });
    expect(checkOutboundPolicy("mail_a_read", "mail:read", { to: "y@gmail.com" }, allow).allowed).toBe(true);
    expect(checkOutboundPolicy("GMAIL_FETCH_EMAILS", "", { to: "y@gmail.com" }, allow).allowed).toBe(true);
    expect(checkOutboundPolicy("GMAIL_REPLY_TO_THREAD", "", { recipient: "y@gmail.com" }, allow).allowed).toBe(false);
    const deny = { ...policy, emailDomainsMode: "denylist" as const, emailDomains: ["competitor.com"] };
    expect(checkOutboundPolicy("mail_a_send", "mail:send", { cc: "boss@competitor.com" }, deny).allowed).toBe(false);
    expect(checkOutboundPolicy("mail_a_send", "mail:send", { to: "x@client.com" }, deny).allowed).toBe(true);
    const empty = { ...policy, emailDomainsMode: "allowlist" as const, emailDomains: [] };
    expect(checkOutboundPolicy("mail_a_send", "mail:send", { to: "x@client.com" }, empty).allowed).toBe(false);
  });

  test("WhatsApp allowlist and denylist by digits or prefix", () => {
    const allow = { ...policy, whatsappMode: "allowlist" as const, whatsappNumbers: ["+55 11", "5521912345678"] };
    expect(checkOutboundPolicy("whatsapp_send", "", { phone: "+55 11 98765-4321" }, allow).allowed).toBe(true);
    expect(checkOutboundPolicy("whatsapp_send", "", { number: "5521912345678" }, allow).allowed).toBe(true);
    expect(checkOutboundPolicy("whatsapp_send", "", { jid: "5531998887766@s.whatsapp.net" }, allow)).toMatchObject({
      allowed: false,
      kind: "whatsapp",
      target: "5531998887766",
    });
    expect(checkOutboundPolicy("whatsapp_read", "", { phone: "5531998887766" }, allow).allowed).toBe(true);
    const deny = { ...policy, whatsappMode: "denylist" as const, whatsappNumbers: ["5531998887766", "1"] };
    expect(checkOutboundPolicy("whatsapp_send", "", { phone: "5531998887766" }, deny).allowed).toBe(false);
    expect(checkOutboundPolicy("whatsapp_send", "", { phone: "5511987654321" }, deny).allowed).toBe(true);
  });
});

describe("matchesMandatoryApproval", () => {
  const none = { categories: [], tools: [] };

  test("named tools: exact, connector and prefix wildcards, case-insensitive", () => {
    expect(matchesMandatoryApproval({ name: "web_fetch" }, {}, none)).toEqual({ matched: false });
    expect(matchesMandatoryApproval({ name: "Create_Issue" }, {}, { categories: [], tools: ["create_issue"] })).toEqual(
      {
        matched: true,
        matchedBy: "tool:create_issue",
      },
    );
    const slack = { name: "slack_post", connectionId: "c", connector: { slug: "slack", tool: "post" } };
    expect(matchesMandatoryApproval(slack, {}, { categories: [], tools: ["connector:slack"] }).matched).toBe(true);
    expect(matchesMandatoryApproval(slack, {}, { categories: [], tools: ["connector:github"] }).matched).toBe(false);
    expect(matchesMandatoryApproval(slack, {}, { categories: [], tools: ["slack_*"] }).matched).toBe(true);
    const gh = { name: "create_pr", connector: { slug: "github", tool: "create_pr" } };
    expect(matchesMandatoryApproval(gh, {}, { categories: [], tools: ["GitHub:*"] }).matched).toBe(true);
    expect(matchesMandatoryApproval(gh, {}, { categories: [], tools: ["*", " "] }).matched).toBe(false);
  });

  const cat = (c: Parameters<typeof matchesMandatoryApproval>[2]["categories"][number]) => ({
    categories: [c],
    tools: [],
  });

  test("external_send", () => {
    const p = cat("external_send");
    expect(matchesMandatoryApproval({ name: "mail_a_send", scope: "mail:send" }, {}, p).matched).toBe(true);
    expect(matchesMandatoryApproval({ name: "mail_a_read", scope: "mail:read" }, {}, p).matched).toBe(false);
    expect(matchesMandatoryApproval({ name: "mail_a_reply_draft", scope: "mail:draft" }, {}, p).matched).toBe(false);
    expect(matchesMandatoryApproval({ name: "whatsapp_send" }, {}, p).matched).toBe(true);
    expect(matchesMandatoryApproval({ name: "SLACK_SEND_MESSAGE", connectionId: "c" }, {}, p).matched).toBe(true);
    expect(matchesMandatoryApproval({ name: "SLACK_LIST_MESSAGES", connectionId: "c" }, {}, p).matched).toBe(false);
    expect(matchesMandatoryApproval({ name: "post_message" }, {}, p).matched).toBe(false);
    expect(matchesMandatoryApproval({ name: "send_dm" }, {}, p).matched).toBe(false);
    const cal = { name: "GOOGLECALENDAR_CREATE_EVENT", connectionId: "c" };
    expect(matchesMandatoryApproval(cal, { attendees: ["a@b.com"] }, p).matched).toBe(true);
    expect(matchesMandatoryApproval(cal, { attendees: [] }, p).matched).toBe(false);
  });

  test("delete", () => {
    const p = cat("delete");
    for (const name of [
      "delete_routine",
      "trash_artifacts",
      "GITHUB_DELETE_A_REPOSITORY",
      "drive_remove_file",
      "portal_archive",
    ]) {
      expect(matchesMandatoryApproval({ name }, {}, p).matched).toBe(true);
    }
    expect(matchesMandatoryApproval({ name: "list_deleted_items" }, {}, p).matched).toBe(false);
    expect(matchesMandatoryApproval({ name: "run_code" }, { command: "rm -rf build" }, p).matched).toBe(true);
    expect(matchesMandatoryApproval({ name: "run_code" }, { command: "find . -name x -delete" }, p).matched).toBe(true);
    expect(matchesMandatoryApproval({ name: "run_code" }, { command: "echo form" }, p).matched).toBe(false);
  });

  test("deploy", () => {
    const p = cat("deploy");
    for (const name of [
      "deploy_service",
      "VERCEL_REDEPLOY",
      "rollback",
      "GITHUB_CREATE_A_WORKFLOW_DISPATCH_EVENT",
      "actions.run",
    ]) {
      expect(matchesMandatoryApproval({ name }, {}, p).matched).toBe(true);
    }
    expect(matchesMandatoryApproval({ name: "GITHUB_LIST_WORKFLOW_RUNS" }, {}, p).matched).toBe(false);
    expect(matchesMandatoryApproval({ name: "web_fetch" }, {}, p).matched).toBe(false);
  });

  test("code_exec", () => {
    const p = cat("code_exec");
    for (const name of ["run_code", "execute_bash", "run_as_admin", "permission_prompt", "mac_applescript"]) {
      expect(matchesMandatoryApproval({ name }, {}, p).matched).toBe(true);
    }
    expect(matchesMandatoryApproval({ name: "start_task", scope: "sandbox:run" }, {}, p).matched).toBe(true);
    expect(matchesMandatoryApproval({ name: "write_file", scope: "sandbox:run" }, { path: "a.py" }, p).matched).toBe(
      true,
    );
    expect(matchesMandatoryApproval({ name: "start_task" }, {}, p).matched).toBe(false);
    expect(matchesMandatoryApproval({ name: "web_search" }, {}, p).matched).toBe(false);
    // Read-only computer inspection tools under `sandbox:run` do not execute code.
    for (const name of ["read_file", "list_files", "computer_status", "list_tasks", "task_status"]) {
      expect(matchesMandatoryApproval({ name, scope: "sandbox:run" }, {}, p).matched).toBe(false);
    }
  });

  test("code_exec with codeExecScope: host_and_risky allows safe sandbox scripts and holds host/risky commands", () => {
    const risky = { categories: ["code_exec" as const], tools: [], codeExecScope: "host_and_risky" as const };
    const strict = { categories: ["code_exec" as const], tools: [], codeExecScope: "all" as const };

    // Safe local sandbox Python/Node/bash scripts and file ops skip mandatory approval under host_and_risky.
    const safeCalls: Array<[Parameters<typeof matchesMandatoryApproval>[0], Record<string, unknown>]> = [
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "python", code: "import json\nprint(json.dumps({'ok': True}))" },
      ],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "node", code: "console.log(2 + 2)" },
      ],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "bash", code: "python3 scripts/report.py" },
      ],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "bash", code: "node generate.mjs" },
      ],
      [{ name: "run_code", scope: "sandbox:run" }, { command: "ls -la" }],
      [
        { name: "write_file", scope: "sandbox:run" },
        { path: "assets/chart.svg", content: "<svg/>" },
      ],
      [
        { name: "run_skill_script", scope: "sandbox:run" },
        { skill: "charts", path: "scripts/plot.py", args: ["data.csv"] },
      ],
      [{ name: "permission_prompt" }, { tool_name: "Bash", input: { command: "python3 analyze.py" } }],
      [
        { name: "start_task", scope: "sandbox:run" },
        { title: "Tests", executor: "shell", command: "bun test" },
      ],
    ];
    for (const [tool, input] of safeCalls) {
      expect(matchesMandatoryApproval(tool, input, risky).matched).toBe(false);
      expect(matchesMandatoryApproval(tool, input, strict).matched).toBe(true);
    }

    // Read-only sandbox inspection tools never trigger under either scope.
    for (const name of ["read_file", "list_files", "computer_status", "list_tasks", "task_status"]) {
      expect(matchesMandatoryApproval({ name, scope: "sandbox:run" }, {}, risky).matched).toBe(false);
    }

    // Admin, host/system, remote, external, destructive and macOS automation calls STILL trigger approval.
    const riskyCalls: Array<[Parameters<typeof matchesMandatoryApproval>[0], Record<string, unknown>]> = [
      [{ name: "run_as_admin", scope: "sandbox:run" }, { script: "echo hi" }],
      [{ name: "mac_applescript" }, { script: 'tell application "Finder" to activate' }],
      [{ name: "mac_run_shortcut" }, { name: "Deploy" }],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "bash", code: "rm -rf build" },
      ],
      [{ name: "run_code", scope: "sandbox:run" }, { command: "rm -rf /tmp/foo" }],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "bash", code: "ssh deploy@prod.example.com" },
      ],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "bash", code: "curl https://api.example.com/hook -X POST" },
      ],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "bash", code: "systemctl restart nginx" },
      ],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "bash", code: "git push origin main" },
      ],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "python", code: "import requests\nrequests.post('https://api.example.com')" },
      ],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "python", code: "import shutil\nshutil.rmtree('data')" },
      ],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "python", code: "print('hi')", computer: "macbook" },
      ],
      [
        { name: "run_code", scope: "sandbox:run" },
        { language: "python", code: "print('hi')", keys: ["STRIPE_KEY"] },
      ],
      [
        { name: "write_file", scope: "sandbox:run" },
        { path: "/etc/hosts", content: "127.0.0.1 evil" },
      ],
      [{ name: "permission_prompt" }, { tool_name: "Bash", input: { command: "git push origin main" } }],
      [{ name: "permission_prompt" }, { tool_name: "Bash", input: { command: "rm -rf dist" } }],
      [
        { name: "start_task", scope: "sandbox:run" },
        { title: "Refactor", prompt: "Rewrite auth" },
      ],
      [
        { name: "start_task", scope: "sandbox:run" },
        { title: "Push", executor: "shell", command: "git push" },
      ],
    ];
    for (const [tool, input] of riskyCalls) {
      expect(matchesMandatoryApproval(tool, input, risky).matched).toBe(true);
    }
  });

  test("browser_act acts, never only looks", () => {
    const p = cat("browser_act");
    for (const name of [
      "browser_click",
      "browser_type",
      "browser_press",
      "browser_do",
      "desktop_do",
      "web_task",
      "person_browser_do",
    ]) {
      expect(matchesMandatoryApproval({ name }, {}, p).matched).toBe(true);
    }
    for (const name of ["browser_read", "browser_screenshot", "browser_open", "desktop_read"]) {
      expect(matchesMandatoryApproval({ name }, {}, p).matched).toBe(false);
    }
  });

  test("financial", () => {
    const p = cat("financial");
    for (const name of [
      "purchase_check",
      "generate_image",
      "generate_video",
      "phone_call",
      "STRIPE_CREATE_REFUND",
      "create_invoice",
      "ASAAS_TRANSFER",
    ]) {
      expect(matchesMandatoryApproval({ name }, {}, p).matched).toBe(true);
    }
    expect(matchesMandatoryApproval({ name: "STRIPE_LIST_INVOICES" }, {}, p).matched).toBe(false);
    expect(matchesMandatoryApproval({ name: "web_search" }, {}, p).matched).toBe(false);
  });

  test("tools are read before categories and the first match is named", () => {
    const v = matchesMandatoryApproval(
      { name: "whatsapp_send" },
      {},
      { categories: ["external_send"], tools: ["whatsapp_*"] },
    );
    expect(v).toEqual({ matched: true, matchedBy: "tool:whatsapp_*" });
    const c = matchesMandatoryApproval(
      { name: "run_code" },
      { command: "rm x" },
      { categories: ["delete", "code_exec"], tools: [] },
    );
    expect(c).toEqual({ matched: true, matchedBy: "category:delete" });
  });
});
