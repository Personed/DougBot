/**
 * The SMTP server tried before the setup takes its address: connected, greeted, TLS and sign-in, as the app will do it
 * for every email (the same library and the same options as `createSmtpEmailSender` in packages/adapters). Nothing is
 * sent. A typo found only later shows as invitations that never arrive.
 */
import nodemailer from "nodemailer";
import { t } from "./lang";
import type { Problem } from "./lib";

export type SmtpFailure =
  | "host"
  | "connect"
  | "useTls"
  | "useStarttls"
  | "noStarttls"
  | "certificate"
  | "auth"
  | "refused";

/** What stopped the connection, from nodemailer's error and the address's own scheme and port. */
export function smtpFailure(
  url: string,
  error: { code?: string; message?: string; responseCode?: number },
): SmtpFailure {
  const said = `${error.code ?? ""} ${error.message ?? ""}`;
  const parsed = new URL(url);
  const implicit = parsed.protocol === "smtps:";
  const port = parsed.port || (implicit ? "465" : "587");
  if (error.code === "EAUTH" || [530, 534, 535].includes(error.responseCode ?? 0)) return "auth";
  if (/ENOTFOUND|EAI_AGAIN|EDNS|getaddrinfo/i.test(said)) return "host";
  // TLS spoken to a port that starts in plain text, and the other way round. OpenSSL writes the reason with spaces,
  // Bun's BoringSSL with underscores.
  if (implicit && /wrong.version.number|packet.length.too.long|record.layer|\bEPROTO\b/i.test(said)) {
    return "useStarttls";
  }
  if (!implicit && port === "465" && /greeting|ETIMEDOUT|timeout|closed/i.test(said)) return "useTls";
  if (/certificate|self.signed|CERT_|altnames/i.test(said)) return "certificate";
  if (/STARTTLS|ETLS/i.test(said)) return "noStarttls";
  if (/ECONNREFUSED|ETIMEDOUT|ECONNECTION|ECONNRESET|EHOSTUNREACH|ENETUNREACH|timeout|greeting|ESOCKET/i.test(said)) {
    return "connect";
  }
  return "refused";
}

/** The failure as the person reads it, with what to type instead. Never the address's password. */
export function smtpProblem(url: string, failure: SmtpFailure, said: string): Problem {
  const parsed = new URL(url);
  const port = parsed.port || (parsed.protocol === "smtps:" ? "465" : "587");
  const words = t().smtp[failure];
  return {
    check: `email.smtp.${failure}`,
    error: t().smtp.error(`${parsed.hostname}:${port}`, words.reason(said)),
    fix: words.fix(parsed.hostname),
  };
}

/** Null when the server answers and takes the sign-in; else what's wrong. */
export async function checkSmtp(url: string, timeoutMs = 15_000): Promise<Problem | null> {
  const transport = nodemailer.createTransport({
    url,
    requireTLS: true,
    connectionTimeout: timeoutMs,
    greetingTimeout: timeoutMs,
    socketTimeout: timeoutMs,
  });
  try {
    await transport.verify();
    return null;
  } catch (error) {
    const e = error as { code?: string; message?: string; responseCode?: number; response?: string };
    const said = (e.response ?? e.message ?? String(error)).split("\n")[0]?.slice(0, 160) ?? "";
    return smtpProblem(url, smtpFailure(url, e), said);
  } finally {
    transport.close();
  }
}
