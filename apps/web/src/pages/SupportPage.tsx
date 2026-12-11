import { useAuthConfig } from "@talos/client";
import { LEGAL_EMAIL } from "@talos/client/lib/errors";
import { legalLinkFor } from "@talos/client/lib/legal-links";
import { supportContactOf, whatsAppHref } from "@talos/client/lib/support";
import { Logo } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { BRAND } from "@/docs/doug-docs";
import { useDocumentTitle } from "@/lib/desktop";
import "./legal.css";

type Words = {
  title: string;
  lead: string;
  writeTo: string;
  whatsapp: string;
  include: string;
  items: string[];
  deletionTitle: string;
  deletion: string;
  legalTitle: string;
  legal: string;
  terms: string;
  privacy: string;
};

/** The page's own words, in the two languages TALOS's documents are written in; any other language reads English. */
const WORDS: Record<"en" | "pt", Words> = {
  en: {
    title: "Support",
    lead: "TALOS is a workspace where people and AI agents work together. If something does not work, or you have a question about your account, write to us.",
    writeTo: "Write to",
    whatsapp: "WhatsApp",
    include: "To help us answer faster, tell us:",
    items: [
      "the email address of your account and the name of your workspace;",
      "what you were doing, what you expected and what happened instead;",
      "the device (web, Mac, Windows, Linux, iPhone, Android or browser extension) and a screenshot, if you can.",
    ],
    deletionTitle: "Delete your account or workspace",
    deletion:
      "You can delete your account or a workspace yourself, in your account settings in the app. A deletion takes effect after a 7-day window in which you can still restore it.",
    legalTitle: "Legal and privacy",
    legal: "Questions about the Terms, your personal data or a restriction on your account:",
    terms: "Terms of Use",
    privacy: "Privacy Policy",
  },
  pt: {
    title: "Suporte",
    lead: "O TALOS é um espaço de trabalho onde pessoas e agentes de IA trabalham juntos. Se algo não funciona, ou se você tem uma dúvida sobre a sua conta, escreva para nós.",
    writeTo: "Escreva para",
    whatsapp: "WhatsApp",
    include: "Para responder mais rápido, conte:",
    items: [
      "o e-mail da sua conta e o nome do seu workspace;",
      "o que você estava fazendo, o que esperava e o que aconteceu;",
      "o aparelho (web, Mac, Windows, Linux, iPhone, Android ou extensão do navegador) e, se puder, uma captura de tela.",
    ],
    deletionTitle: "Excluir a sua conta ou um workspace",
    deletion:
      "Você mesmo exclui a sua conta ou um workspace, nas configurações da conta no app. A exclusão vale depois de 7 dias, e nesse prazo ainda dá para restaurar.",
    legalTitle: "Jurídico e privacidade",
    legal: "Dúvidas sobre os Termos, sobre os seus dados pessoais ou sobre uma restrição na sua conta:",
    terms: "Termos de Uso",
    privacy: "Política de Privacidade",
  },
};

/**
 * `/support` (and `/suporte`): TALOS's public support page, for the stores' listings and for anyone with no account.
 * It names whoever runs this server (`SUPPORT_EMAIL`, `SUPPORT_WHATSAPP`, else the legal address), how to ask, how to
 * delete an account, and links the Terms and the Privacy Policy in the reader's language. Public, no sign-in.
 */
export function SupportPage() {
  const { t, i18n } = useTranslation();
  const config = useAuthConfig().data;
  const contact = supportContactOf(config);
  const pt = i18n.language.toLowerCase().startsWith("pt");
  const w = WORDS[pt ? "pt" : "en"];
  const email = contact?.email ?? LEGAL_EMAIL;
  const here = window.location.origin;
  const terms = legalLinkFor("/terms", "terms", i18n.language, here);
  const privacy = legalLinkFor("/privacy", "privacy", i18n.language, here);
  useDocumentTitle(`${w.title} · ${BRAND}`);
  return (
    <div className="legal" lang={pt ? "pt-BR" : "en"}>
      <header className="legal__bar">
        <Link to="/" aria-label={t("legal.home")}>
          <Logo size={24} />
        </Link>
      </header>
      <main className="page page--narrow">
        <header className="legal__head">
          <h1 className="page-title">{w.title}</h1>
          <p className="page-sub">{w.lead}</p>
        </header>
        <article className="md legal__doc">
          <p>
            {w.writeTo} <a href={`mailto:${email}`}>{email}</a>
            {contact?.whatsapp && (
              <>
                {" · "}
                {w.whatsapp}: <a href={whatsAppHref(contact.whatsapp)}>{contact.whatsapp}</a>
              </>
            )}
          </p>
          <p>{w.include}</p>
          <ul>
            {w.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <h2>{w.deletionTitle}</h2>
          <p>{w.deletion}</p>
          <h2>{w.legalTitle}</h2>
          <p>
            {w.legal} <a href={`mailto:${LEGAL_EMAIL}`}>{LEGAL_EMAIL}</a>
          </p>
          <ul>
            <li>
              <a href={terms}>{w.terms}</a>
            </li>
            <li>
              <a href={privacy}>{w.privacy}</a>
            </li>
          </ul>
        </article>
      </main>
    </div>
  );
}
