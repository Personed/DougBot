/*
 * Portal in the lab's shape (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-26): the clients as one list, each
 * with what waits on it (for approval, in adjustment), its next post and its portal link at hand, and "Subir para
 * aprovação" on top. A client opens on its own page (production's, `?client=`), which holds what the lab's client view
 * holds: its board, its schedule (Cronograma), its materials and what was posted. Production's data and routes
 * (ADR 9001, docs/adr/doug-0031-embedded-approval-portal.md).
 */
import { usePortalOverview } from "@talos/client";
import { formatShortDate } from "@talos/client/lib/format";
import { can } from "@talos/client/lib/permissions";
import { isPortalProject, portalClientName, portalCountWords, portalTotals } from "@talos/client/lib/portal";
import { Button, Icon } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { ClientChanges } from "@/components/portal/ClientChanges";
import { ClientMark } from "@/components/portal/client-color";
import { HiddenClients } from "@/components/portal/client-edit";
import { NewBoardButton } from "@/components/portal/NewBoardDialog";
import { usePortalClientsQuery } from "@/components/portal/portal-link";
import { SendDialog } from "@/components/portal/SendDialog";
import { usePortalOn } from "@/components/SidebarSetup";
import { useToast } from "@/lib/toast";
import { NoClients, PortalSoon } from "../PortalPage";
import "./lab-pages.css";

export function LabPortal() {
  // A workspace that doesn't hold the server's portal (ADR 9001 §18) says "Em breve", as the full page does.
  return usePortalOn() ? <LabPortalHere /> : <PortalSoon />;
}

function LabPortalHere() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const overview = usePortalOverview(org.id);
  const changes = can(org, "assign_work");
  // The clients' own links, where the server keeps the portal itself and the person may manage it.
  const links = usePortalClientsQuery(changes);
  const [sending, setSending] = useState(false);
  const clients = overview.data?.clients ?? [];
  const totals = portalTotals(clients);
  const linkOf = (client: string) => links.data?.links?.[client] ?? null;
  const copy = (link: string) =>
    void navigator.clipboard?.writeText(link).then(
      () => toast.show(t("lab.portal.copied")),
      () => undefined,
    );

  return (
    <div className="lab-page">
      <header className="lab-page__head">
        <div>
          <h1 className="lab-page__title">{t("portal.title")}</h1>
          <p className="lab-page__subtitle">
            {clients.length > 0
              ? `${portalCountWords(t, clients)} · ${t("portal.open", { count: totals.open })}`
              : t("portal.subtitle")}
          </p>
        </div>
        {changes && overview.data && (
          <div className="lab-page__actions">
            <NewBoardButton />
            {clients.length > 0 && (
              <Button variant="primary" icon="send" onClick={() => setSending(true)}>
                {t("ux.reviewForClient")}
              </Button>
            )}
          </div>
        )}
      </header>
      {sending && (
        <SendDialog
          open
          client={null}
          clients={clients.map((c) => c.client)}
          card={null}
          onClose={() => setSending(false)}
          clientLinks={links.data?.links}
        />
      )}
      {changes && <ClientChanges />}
      {overview.isPending ? (
        <LoadingLine />
      ) : overview.isError ? (
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      ) : clients.length === 0 ? (
        <NoClients changes={changes} />
      ) : (
        // Clients and projects each under their own name: a project is no client (docs/adr/doug-0111).
        [
          { key: "clients", title: t("lab.portal.clients"), boards: clients.filter((c) => !isPortalProject(c)) },
          { key: "projects", title: t("lab.portal.projects"), boards: clients.filter(isPortalProject) },
        ]
          .filter((kind) => kind.boards.length > 0)
          .map((kind) => (
            <section key={kind.key} className="lab-page__section" aria-label={kind.title}>
              <h2 className="lab-page__section-title">
                {kind.title}
                <span className="lab-page__count">{kind.boards.length}</span>
              </h2>
              <ul className="lab-rows lab-page__card">
                {kind.boards.map((c) => {
                  const name = c.name || portalClientName(c.client);
                  const waiting = c.counts.approval;
                  const link = linkOf(c.client);
                  return (
                    <li key={c.client} className="lab-rows__item">
                      <Link
                        to="/org/$orgId/portal"
                        params={{ orgId: org.id }}
                        search={{ client: c.client }}
                        className="lab-rows__row"
                      >
                        <ClientMark
                          client={c.client}
                          logo={c.logo ?? undefined}
                          color={c.color ?? undefined}
                          size={32}
                        />
                        <span className="lab-rows__text">
                          <span className="lab-rows__title">{name}</span>
                          <span className="lab-rows__detail">
                            {[
                              `${t("portal.columns.approval")} ${c.counts.approval}`,
                              `${t("portal.columns.adjusting")} ${c.counts.adjusting}`,
                              c.next ? t("portal.next", { when: formatShortDate(i18n.language, c.next) }) : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                        {waiting > 0 && (
                          <span className="lab-rows__badge" data-tone="waiting">
                            {t("lab.portal.waiting", { count: waiting })}
                          </span>
                        )}
                      </Link>
                      {link && (
                        <button
                          type="button"
                          className="lab-rows__action"
                          aria-label={t("lab.portal.copyLink", { name })}
                          title={t("lab.portal.copyLink", { name })}
                          onClick={() => copy(link)}
                        >
                          <Icon name="link" size={16} />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
      )}
      {changes && <HiddenClients hidden={overview.data?.hidden ?? []} />}
    </div>
  );
}
