import { schema, sql } from "@talos/db";

type WhatsAppAutoReplyConfig = schema.WhatsAppAutoReplyConfig;

/** What a number answers by rule: the choice alone, in code, with no database and no model. */

/** Messages of a conversation no rule wrote: a rule's answer is no one having read it. */
export const notByRule = sql`not coalesce(${schema.whatsappMessages.raw} ? '_autoRule', false)`;

const TEXT_MAX = 4000;
const KEYWORDS_MAX = 100;
const COOLDOWN_MAX_MIN = 7 * 24 * 60;

export const AUTO_REPLY_DEFAULTS: WhatsAppAutoReplyConfig = {
  enabled: false,
  aiFallback: true,
  timezone: "America/Sao_Paulo",
  cooldownMin: 240,
  humanize: true,
  alwaysTranscribe: false,
  welcome: { enabled: false, text: "Olá, {nome}! Recebemos sua mensagem e já vamos te atender." },
  away: {
    enabled: false,
    start: "09:00",
    end: "18:00",
    days: [1, 2, 3, 4, 5],
    text: "Olá, {nome}! Estamos fora do horário de atendimento. Respondemos assim que voltarmos.",
  },
  keywords: [],
};

const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
const words = (value: unknown, fallback: string) =>
  typeof value === "string" ? value.trim().slice(0, TEXT_MAX) : fallback;

function minutesOf(time: unknown): number | null {
  const match = typeof time === "string" ? /^(\d{1,2}):(\d{2})$/.exec(time.trim()) : null;
  const hours = Number(match?.[1] ?? Number.NaN);
  const minutes = Number(match?.[2] ?? Number.NaN);
  return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
}

function clock(time: unknown, fallback: string): string {
  const at = minutesOf(time);
  if (at === null) return fallback;
  return `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
}

function validZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A stored or sent configuration made whole: what is missing or makes no sense is the default's. */
export function normalizeAutoReplyConfig(input?: Partial<WhatsAppAutoReplyConfig> | null): WhatsAppAutoReplyConfig {
  const d = AUTO_REPLY_DEFAULTS;
  const given = input ?? {};
  const cooldown = given.cooldownMin;
  const days = Array.isArray(given.away?.days) ? given.away.days : d.away.days;
  const seen = new Set<string>();
  const keywords = (Array.isArray(given.keywords) ? given.keywords : []).slice(0, KEYWORDS_MAX).map((rule, i) => {
    let id = typeof rule?.id === "string" && rule.id ? rule.id : `k${i + 1}`;
    while (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    return { id, words: words(rule?.words, ""), reply: words(rule?.reply, ""), enabled: flag(rule?.enabled, true) };
  });
  return {
    enabled: flag(given.enabled, d.enabled),
    aiFallback: flag(given.aiFallback, d.aiFallback),
    timezone: validZone(given.timezone) ? given.timezone : d.timezone,
    cooldownMin:
      typeof cooldown === "number" && Number.isFinite(cooldown)
        ? Math.min(COOLDOWN_MAX_MIN, Math.max(0, Math.round(cooldown)))
        : d.cooldownMin,
    humanize: flag(given.humanize, d.humanize),
    alwaysTranscribe: flag(given.alwaysTranscribe, d.alwaysTranscribe),
    welcome: {
      enabled: flag(given.welcome?.enabled, d.welcome.enabled),
      text: words(given.welcome?.text, d.welcome.text),
    },
    away: {
      enabled: flag(given.away?.enabled, d.away.enabled),
      start: clock(given.away?.start, d.away.start),
      end: clock(given.away?.end, d.away.end),
      days: [...new Set(days)].filter((day) => Number.isInteger(day) && day >= 0 && day <= 6).sort((a, b) => a - b),
      text: words(given.away?.text, d.away.text),
    },
    keywords,
  };
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function localNow(now: Date, zone: string): { day: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: WEEKDAYS.indexOf(part("weekday")), minute: Number(part("hour")) * 60 + Number(part("minute")) };
}

/**
 * `start` to `end` on `days` are the hours the number is open, the end itself already closed. An end before the start
 * runs past midnight and belongs to the day it started; an end equal to it is the whole day. No day: never open.
 */
export function isOutsideBusinessHours(
  away: WhatsAppAutoReplyConfig["away"],
  timezone: string = AUTO_REPLY_DEFAULTS.timezone,
  now: Date = new Date(),
): boolean {
  const { day, minute } = localNow(now, validZone(timezone) ? timezone : AUTO_REPLY_DEFAULTS.timezone);
  const start = minutesOf(away.start) ?? 9 * 60;
  const end = minutesOf(away.end) ?? 18 * 60;
  const today = away.days.includes(day);
  if (start === end) return !today;
  if (start < end) return !(today && minute >= start && minute < end);
  const yesterday = away.days.includes((day + 6) % 7);
  return !((today && minute >= start) || (yesterday && minute < end));
}

/** Words to compare: no case, no accents, one space between them and around. */
function spoken(text: string): string {
  const bare = text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return ` ${bare} `;
}

/** `{nome}` and `{cliente}` filled in, each standing in for the other; with neither, they leave no gap behind. */
export function interpolateQuickReply(body: string, vars: { nome?: string; cliente?: string }): string {
  const nome = vars.nome?.trim() || vars.cliente?.trim() || "";
  const cliente = vars.cliente?.trim() || vars.nome?.trim() || "";
  return body.replace(/(,? ?)\{(nome|cliente)\}/gi, (_all, before: string, name: string) => {
    const value = name.toLowerCase() === "nome" ? nome : cliente;
    return value ? before + value : "";
  });
}

/**
 * The rule that answers a message: a keyword in it, else the away message out of hours (once per cooldown), else the
 * welcome of a contact's first message. Null: no rule answers.
 */
export function pickAutoReplyRule(input: {
  config: WhatsAppAutoReplyConfig | null | undefined;
  text: string;
  contactName?: string;
  isNew?: boolean;
  /** When this conversation last got the away message, in milliseconds. */
  lastAwayAt?: number | null;
  now?: Date;
}): { kind: "keyword" | "away" | "welcome"; text: string } | null {
  if (!input.config?.enabled) return null;
  const config = normalizeAutoReplyConfig(input.config);
  const now = input.now ?? new Date();
  const answer = (kind: "keyword" | "away" | "welcome", text: string) => ({
    kind,
    text: interpolateQuickReply(text, { nome: input.contactName }),
  });

  const said = spoken(input.text);
  const rule = config.keywords.find(
    (k) =>
      k.enabled &&
      k.reply &&
      k.words.split(/[,;\n]/).some((word) => {
        const wanted = spoken(word);
        return wanted.trim() !== "" && said.includes(wanted);
      }),
  );
  if (rule) return answer("keyword", rule.reply);

  const rested = input.lastAwayAt == null || now.getTime() - input.lastAwayAt >= config.cooldownMin * 60_000;
  const { away, welcome } = config;
  if (away.enabled && away.text && rested && isOutsideBusinessHours(away, config.timezone, now)) {
    return answer("away", away.text);
  }
  if (welcome.enabled && welcome.text && input.isNew) return answer("welcome", welcome.text);
  return null;
}
