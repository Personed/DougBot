import { describe, expect, test } from "bun:test";
import { resources } from "@talos/i18n";
import i18next, { type TFunction } from "i18next";
import { cronSentence } from "../src/lib/cron-words";

/*
 * A routine kept as a cron no rule says (docs/adr/doug-0020-doug-sector-cards.md's ronda every hour, the Doug team's
 * research every two days) showed the server's English on every app: "Every hour from 08:00 to 20:00",
 * "cron 0 9 *\/2 * * (Brasília time)".
 */
async function words(lng: "pt-BR" | "en"): Promise<TFunction> {
  const i18n = i18next.createInstance();
  await i18n.init({ lng, fallbackLng: "pt-BR", resources, interpolation: { escapeValue: false } });
  return i18n.t;
}

describe("a cron said in the person's words", () => {
  test("the ronda every hour, and the Doug team's crons", async () => {
    const pt = await words("pt-BR");
    expect(cronSentence(pt, "0 8-20 * * *")).toBe("De hora em hora, das 08:00 às 20:00");
    expect(cronSentence(pt, "0 8-20 * * 1-5")).toBe("De segunda a sexta, de hora em hora das 08:00 às 20:00");
    expect(cronSentence(pt, "0 9 */2 * *")).toBe("Nos dias ímpares do mês, às 09:00");
    expect(cronSentence(pt, "30 7 */3 * *")).toBe("A cada 3 dias a partir do dia 1 de cada mês, às 07:30");
    expect(cronSentence(pt, "15 9-18 * * 1,3")).toBe("seg e qua: de hora em hora, das 09:15 às 18:15");
    const en = await words("en");
    expect(cronSentence(en, "0 8-20 * * *")).toBe("Every hour from 08:00 to 20:00");
    expect(cronSentence(en, "0 9 */2 * *")).toBe("On odd days of the month, at 09:00");
  });

  test("hour steps keep their minute offset and never imply a uniform interval across a daily reset", async () => {
    const pt = await words("pt-BR");
    expect(cronSentence(pt, "0 * * * *")).toBe("A cada hora");
    expect(cronSentence(pt, "0 */4 * * *")).toBe("A cada 4 horas");
    expect(cronSentence(pt, "15 */4 * * *")).toBe("A cada 4 horas, a partir de 00:15");
    expect(cronSentence(await words("en"), "5 */2 * * *")).toBe("Every 2 hours, starting at 00:05");
    for (const cron of ["0 */5 * * *", "0 */0 * * *", "60 */4 * * *", "0 */4 * * 1-5"])
      expect(cronSentence(pt, cron)).toBe(`Horário personalizado (${cron})`);
  });

  test("every few minutes as before; any other cron as itself, in words around it", async () => {
    const pt = await words("pt-BR");
    expect(cronSentence(pt, "*/30 * * * *")).toBe("A cada 30 minutos");
    expect(cronSentence(pt, " * * * * * ")).toBe("A cada minuto");
    for (const cron of ["0 9 */2 3 *", "*/5 9-17 * * *", "0 20-8 * * *", "0 25-26 * * *", "0 9 1-7 * 1"])
      expect(cronSentence(pt, cron)).toBe(`Horário personalizado (${cron})`);
  });
});
