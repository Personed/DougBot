import { afterEach, describe, expect, test } from "bun:test";
import { schema, sql } from "@dougbot/db";
import { EXTRA_COLUMNS } from "@dougbot/db/testing";
import {
  AUTO_REPLY_DEFAULTS,
  interpolateQuickReply,
  isOutsideBusinessHours,
  normalizeAutoReplyConfig,
  pickAutoReplyRule,
} from "../src/whatsapp/auto-reply";
import { humanizeWhatsAppText } from "../src/whatsapp/humanize";
import { buildPixPayload, crc16ccitt, formatPixWhatsAppMessage, normalizePixKey } from "../src/whatsapp/pix";
import { createWhatsAppSendQueue, enqueueWhatsAppSend } from "../src/whatsapp/send-queue";
import { type Fixture, setup } from "./fixtures";

describe("humanizeWhatsAppText", () => {
  const cases: [string, string][] = [
    ["Com certeza! O prazo é de 3 dias.", "O prazo é de 3 dias."],
    ["Claro! Ótima pergunta! Custa R$ 1.250,00.", "Custa R$ 1.250,00."],
    ["Com prazer! Segue: https://exemplo.com/a?b=1.", "Segue: https://exemplo.com/a?b=1."],
    ["Great question! We open at 9.", "We open at 9."],
    ["O boleto vence dia 10. Espero que isso ajude!", "O boleto vence dia 10."],
    ["Já enviei. Espero ter ajudado! Estou à disposição para qualquer dúvida. 😊", "Já enviei."],
    ["Feito.\n\nFique à vontade para perguntar.", "Feito."],
    ["Done. Feel free to reach out!", "Done."],
    ["No fim das contas, o prazo muda.", "O prazo muda."],
    ["Em sua essência, o plano é mensal.", "O plano é mensal."],
    ["Veja. No final do dia, o que importa é o resultado.", "Veja. O que importa é o resultado."],
    ["Isso não é apenas um curso, é uma virada.", "É uma virada."],
    ["This isn't just a tool, it's a team.", "It's a team."],
  ];
  for (const [from, to] of cases) test(from, () => expect(humanizeWhatsAppText(from)).toBe(to));

  test("what says something stays, word for word", () => {
    for (const text of [
      "No final do dia, te envio o orçamento.",
      "No final do dia, entregamos a peça.",
      "Estou à disposição das 9h às 18h.",
      "Estamos à disposição de segunda a sexta.",
      "Fique à vontade para pagar em https://pag.com/x.",
      "Claro que sim, pode vir.",
      "Isso não é apenas R$ 50, é o total.",
      "Com certeza!",
      "Estou à disposição.",
      "Sure, 2.5 kg at US$ 10.",
    ]) {
      expect(humanizeWhatsAppText(text)).toBe(text);
    }
  });

  test("an address that comes to start a sentence keeps its letters", () => {
    expect(humanizeWhatsAppText("No fim das contas, https://a.com resolve.")).toBe("https://a.com resolve.");
  });
});

/** A BR Code's fields by id; throws when the lengths do not add up. */
function fields(code: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (let at = 0; at < code.length; ) {
    const length = Number(code.slice(at + 2, at + 4));
    const value = code.slice(at + 4, at + 4 + length);
    if (value.length !== length) throw new Error(`field ${code.slice(at, at + 2)} is short`);
    out[code.slice(at, at + 2)] = value;
    at += 4 + length;
  }
  return out;
}

describe("Pix", () => {
  test("CRC16 as the standard's check value", () => {
    expect(crc16ccitt("123456789")).toBe("29B1");
  });

  test("the central bank's own example, byte for byte", () => {
    const pix = buildPixPayload({
      key: "123e4567-e12b-12d1-a456-426655440000",
      merchantName: "Fulano de Tal",
      city: "BRASILIA",
    });
    expect(pix.brCode).toBe(
      "00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D",
    );
  });

  test("fields, limits and CRC of a full charge", () => {
    const pix = buildPixPayload({
      key: "FINANCEIRO@Empresa.com.br",
      amount: 1234.5,
      description: `Manutenção ${"x".repeat(200)}`,
      merchantName: "Padaria São João da Conceição Ltda",
      city: "São José dos Campos",
      txid: "pedido-42/ã",
    });
    const top = fields(pix.brCode);
    expect(top["00"]).toBe("01");
    expect(top["53"]).toBe("986");
    expect(top["54"]).toBe("1234.50");
    expect(top["58"]).toBe("BR");
    expect(top["59"]).toBe("Padaria Sao Joao da Conce");
    expect(top["60"]).toBe("Sao Jose dos Ca");
    expect(fields(top["62"] ?? "")).toEqual({ "05": "pedido42" });
    expect(top["26"]?.length).toBe(99);
    const account = fields(top["26"] ?? "");
    expect(account["00"]).toBe("br.gov.bcb.pix");
    expect(account["01"]).toBe("financeiro@empresa.com.br");
    expect(account["02"]).toStartWith("Manutencao xxx");
    expect(top["63"]).toBe(crc16ccitt(pix.brCode.slice(0, -4)));
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the code must be ASCII.
    expect(pix.brCode).toMatch(/^[\x00-\x7f]+$/);
  });

  test("keys", () => {
    expect(normalizePixKey(" A@B.com ")).toBe("a@b.com");
    expect(normalizePixKey("529.982.247-25")).toBe("52998224725");
    expect(normalizePixKey("52998224725")).toBe("52998224725");
    expect(normalizePixKey("12.345.678/0001-95")).toBe("12345678000195");
    expect(normalizePixKey("12.abc.345/01de-35")).toBe("12ABC34501DE35");
    expect(normalizePixKey("(11) 98765-4321")).toBe("+5511987654321");
    expect(normalizePixKey("11987654321")).toBe("+5511987654321");
    expect(normalizePixKey("5511987654321")).toBe("+5511987654321");
    expect(normalizePixKey("+55 11 98765-4321")).toBe("+5511987654321");
    expect(normalizePixKey("123E4567E12B12D1A456426655440000")).toBe("123e4567-e12b-12d1-a456-426655440000");
  });

  test("no amount leaves the field out; an impossible key or amount is refused", () => {
    expect(fields(buildPixPayload({ key: "a@b.com", amount: 0 }).brCode)["54"]).toBeUndefined();
    for (const amount of [-1, Number.NaN, Number.POSITIVE_INFINITY, 0.001]) {
      expect(() => buildPixPayload({ key: "a@b.com", amount })).toThrow();
    }
    expect(() => buildPixPayload({ key: "  " })).toThrow();
    expect(() => buildPixPayload({ key: `${"a".repeat(80)}@b.com` })).toThrow();
  });

  test("the message ends in the code, alone on its line", () => {
    const pix = buildPixPayload({ key: "a@b.com", amount: 1234.5, description: "Sinal", merchantName: "Loja" });
    const lines = formatPixWhatsAppMessage(pix).split("\n");
    expect(lines.at(-1)).toBe(pix.brCode);
    expect(lines).toContain("Valor: *R$ 1.234,50*");
    expect(lines).toContain("Sinal");
  });
});

describe("auto-reply", () => {
  const base = normalizeAutoReplyConfig({
    enabled: true,
    cooldownMin: 60,
    welcome: { enabled: true, text: "Oi, {nome}!" },
    away: { enabled: true, start: "09:00", end: "18:00", days: [1, 2, 3, 4, 5], text: "Fechado, {nome}." },
    keywords: [
      { id: "off", words: "preço", reply: "não", enabled: false },
      { id: "price", words: "preço, quanto custa", reply: "{nome}, R$ 10", enabled: true },
    ],
  });
  // São Paulo is UTC-3: a Wednesday at noon, the same day at 20:00, and a Saturday at noon.
  const open = new Date("2026-12-02T15:00:00Z");
  const night = new Date("2026-12-02T23:00:00Z");
  const saturday = new Date("2026-12-05T15:00:00Z");

  test("a keyword by whole words, whatever the case and the accents, before any other rule", () => {
    const pick = (text: string) => pickAutoReplyRule({ config: base, text, contactName: "Ana", now: night });
    expect(pick("Qual o PRECO?")).toEqual({ kind: "keyword", text: "Ana, R$ 10" });
    expect(pick("e quanto  custa isso")?.kind).toBe("keyword");
    expect(pick("que precoce")?.kind).toBe("away");
  });

  test("away out of hours and on weekends, once per cooldown; welcome for a new contact", () => {
    const pick = (now: Date, more: { isNew?: boolean; lastAwayAt?: number } = {}) =>
      pickAutoReplyRule({ config: base, text: "oi", contactName: "Ana", now, ...more });
    expect(pick(open)).toBeNull();
    expect(pick(open, { isNew: true })).toEqual({ kind: "welcome", text: "Oi, Ana!" });
    expect(pick(night, { isNew: true })).toEqual({ kind: "away", text: "Fechado, Ana." });
    expect(pick(saturday)?.kind).toBe("away");
    expect(pick(night, { lastAwayAt: night.getTime() - 59 * 60_000 })).toBeNull();
    expect(pick(night, { lastAwayAt: night.getTime() - 60 * 60_000 })?.kind).toBe("away");
    expect(pickAutoReplyRule({ config: { ...base, enabled: false }, text: "preço", now: night })).toBeNull();
    expect(pickAutoReplyRule({ config: null, text: "preço" })).toBeNull();
  });

  test("the hours are the zone's own, and may run past midnight", () => {
    expect(isOutsideBusinessHours(base.away, "America/Sao_Paulo", open)).toBe(false);
    expect(isOutsideBusinessHours(base.away, "Asia/Tokyo", open)).toBe(true);
    expect(isOutsideBusinessHours(base.away, "Nowhere/None", open)).toBe(false);
    const end = new Date("2026-12-02T21:00:00Z");
    expect(isOutsideBusinessHours(base.away, "America/Sao_Paulo", end)).toBe(true);
    const friday = { ...base.away, start: "18:00", end: "02:00", days: [5] };
    const at = (iso: string) => isOutsideBusinessHours(friday, "UTC", new Date(iso));
    expect(at("2026-12-04T17:59:00Z")).toBe(true);
    expect(at("2026-12-04T18:00:00Z")).toBe(false);
    expect(at("2026-12-05T01:59:00Z")).toBe(false);
    expect(at("2026-12-05T02:00:00Z")).toBe(true);
    expect(at("2026-12-04T01:00:00Z")).toBe(true);
    const whole = { ...base.away, start: "00:00", end: "00:00", days: [3] };
    expect(isOutsideBusinessHours(whole, "UTC", open)).toBe(false);
    expect(isOutsideBusinessHours({ ...whole, days: [] }, "UTC", open)).toBe(true);
  });

  test("{nome} and {cliente}", () => {
    expect(interpolateQuickReply("Olá, {nome}! {Cliente}", { nome: "Ana", cliente: "Acme" })).toBe("Olá, Ana! Acme");
    expect(interpolateQuickReply("Olá, {nome}!", {})).toBe("Olá!");
    expect(interpolateQuickReply("Oi {nome}", { nome: "$& {cliente}" })).toBe("Oi $& {cliente}");
  });

  test("a configuration is made whole", () => {
    expect(normalizeAutoReplyConfig(null)).toEqual(AUTO_REPLY_DEFAULTS);
    const made = normalizeAutoReplyConfig({
      timezone: "x",
      cooldownMin: -5,
      away: { enabled: true, start: "25:00", end: "7:30", days: [6, 1, 1, 9], text: "a" },
    });
    expect(made.timezone).toBe("America/Sao_Paulo");
    expect(made.cooldownMin).toBe(0);
    expect(made.away).toEqual({ enabled: true, start: "09:00", end: "07:30", days: [1, 6], text: "a" });
  });
});

describe("send queue", () => {
  const tick = () => new Promise<void>((done) => setTimeout(done, 5));

  test("one key in order, one at a time", async () => {
    const queue = createWhatsAppSendQueue(() => 0);
    const log: string[] = [];
    const send = (name: string) =>
      queue.enqueue("a", async () => {
        log.push(`${name}>`);
        await tick();
        log.push(`<${name}`);
        return name;
      });
    expect(await Promise.all([send("1"), send("2"), send("3")])).toEqual(["1", "2", "3"]);
    expect(log).toEqual(["1>", "<1", "2>", "<2", "3>", "<3"]);
    await tick();
    expect(queue.size).toBe(0);
  });

  test("keys do not wait for each other", async () => {
    const queue = createWhatsAppSendQueue(() => 0);
    const gate = Promise.withResolvers<void>();
    const first = queue.enqueue("a", () => gate.promise);
    expect(await queue.enqueue("b", async () => "sent")).toBe("sent");
    gate.resolve();
    await first;
  });

  test("a send that fails, even at once, fails alone", async () => {
    const queue = createWhatsAppSendQueue(() => {
      throw new Error("no gap");
    });
    const bad = queue.enqueue("a", () => {
      throw new Error("refused");
    });
    const good = queue.enqueue("a", async () => "sent");
    await expect(bad).rejects.toThrow("refused");
    expect(await good).toBe("sent");
  });

  test("the pause comes between two sends", async () => {
    const queue = createWhatsAppSendQueue(() => 30);
    const first = await queue.enqueue("a", async () => performance.now());
    expect((await queue.enqueue("a", async () => performance.now())) - first).toBeGreaterThanOrEqual(25);
  });

  test("past 500 keys the next ones wait, in order", async () => {
    const queue = createWhatsAppSendQueue(() => 0);
    const gate = Promise.withResolvers<void>();
    const busy = Array.from({ length: 500 }, (_, i) => queue.enqueue(`k${i}`, () => gate.promise));
    const log: number[] = [];
    const late = [1, 2].map((n) => queue.enqueue("late", async () => void log.push(n)));
    await tick();
    expect(queue.size).toBe(500);
    expect(log).toEqual([]);
    gate.resolve();
    await Promise.all([...busy, ...late]);
    expect(log).toEqual([1, 2]);
    await tick();
    expect(queue.size).toBe(0);
  });

  test("the process's own queue", async () => {
    expect(await enqueueWhatsAppSend("a", async () => 1)).toBe(1);
  });
});

describe("the tables", () => {
  let f: Fixture | undefined;
  afterEach(async () => {
    await f?.close();
    f = undefined;
  });

  test("boot twice, and read back with their defaults", async () => {
    f = await setup();
    const { db } = f;
    const orgId = f.org.id;
    for (const statement of EXTRA_COLUMNS) await db.execute(sql.raw(statement));
    const [account] = await db
      .insert(schema.whatsappAccounts)
      .values({
        orgId,
        label: "Comercial",
        instanceId: "i",
        tokenCiphertext: "t",
        wrappedDataKey: "w",
        kekId: "k",
        hookHash: "h",
        autoReply: AUTO_REPLY_DEFAULTS,
        pixConfig: { key: "a@b.com", merchantName: "Loja", city: "SP" },
      })
      .returning();
    if (!account) throw new Error("no account");
    expect(account).toMatchObject({ provider: "evolution", autoReply: AUTO_REPLY_DEFAULTS, kanbanBoardId: null });
    const [chat] = await db.insert(schema.whatsappChats).values({ orgId, accountId: account.id, jid: "j" }).returning();
    expect(chat).toMatchObject({
      tags: [],
      notes: "",
      checklist: [],
      dossier: null,
      kanbanCardId: null,
      pausedUntil: null,
    });
    const [message] = await db
      .insert(schema.whatsappMessages)
      .values({
        orgId,
        accountId: account.id,
        chatId: chat?.id ?? "",
        waId: "1",
        fromMe: true,
        senderJid: "j",
        status: "failed",
        errorText: "refused",
        at: new Date(),
      })
      .returning();
    expect(message).toMatchObject({ status: "failed", errorText: "refused" });
    const [reply] = await db
      .insert(schema.whatsappQuickReplies)
      .values({ orgId, shortcut: "oi", body: "Olá, {nome}!" })
      .returning();
    expect(reply).toMatchObject({ accountId: null, title: "", createdBy: null });
  });
});
