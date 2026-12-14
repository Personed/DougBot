import {
  type CrmCompany,
  type CrmContact,
  useApi,
  useCreateCrmCompany,
  useCreateCrmContact,
  useCrmCompanies,
  useCrmCompany,
  useCrmContact,
  useCrmContacts,
  useDeleteCrmCompany,
  useDeleteCrmContact,
  useMergeCrmContacts,
  useUpdateCrmCompany,
  useUpdateCrmContact,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { clockAt } from "@talos/client/lib/format";
import {
  Button,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  Input,
  SearchInput,
  Select,
  Textarea,
} from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useToast } from "@/lib/toast";
import { KanbanCsvDialog } from "./KanbanCsvDialog";
import { downloadCsv } from "./parts";

/** Contacts & Companies directory inside Quadros (`/org/$orgId/kanban?tab=contacts|companies`). */
export function CrmDirectory({ tab }: { tab: "contacts" | "companies" }) {
  return tab === "contacts" ? <ContactsPanel /> : <CompaniesPanel />;
}

function ContactsPanel() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<CrmContact | "new" | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [csvOpen, setCsvOpen] = useState(false);

  const contactsQuery = useCrmContacts(org.id, { ...(q.trim() && { q: q.trim() }), limit: 100 });
  const companiesQuery = useCrmCompanies(org.id, { limit: 200 });
  const contacts = contactsQuery.data?.contacts ?? [];
  const companies = companiesQuery.data?.companies ?? [];

  const exportCsv = async () => {
    try {
      const csv = await api.crm.exportContactsCsv(org.id);
      downloadCsv("crm-contacts.csv", csv);
    } catch (err) {
      toast.show(errorText(t, err, i18n.language), "error");
    }
  };

  return (
    <div className="crm-dir">
      <div className="crm-dir__bar">
        <SearchInput
          value={q}
          placeholder={t("crm.searchContacts")}
          aria-label={t("crm.contactsTitle")}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="crm-dir__actions">
          <Button variant="ghost" icon="download" size="sm" onClick={() => void exportCsv()}>
            {t("kanban.board.exportCsv")}
          </Button>
          <Button variant="ghost" icon="upload" size="sm" onClick={() => setCsvOpen(true)}>
            {t("kanban.board.importCsv")}
          </Button>
          <Button variant="primary" icon="plus" size="sm" onClick={() => setEditing("new")}>
            {t("crm.newContact")}
          </Button>
        </div>
      </div>

      {contactsQuery.isLoading && <LoadingCards count={3} />}
      {contactsQuery.isError && !contactsQuery.data && (
        <ErrorState error={contactsQuery.error} onRetry={() => void contactsQuery.refetch()} />
      )}
      {contactsQuery.data && contacts.length === 0 && (
        <EmptyState
          size="page"
          icon="person"
          title={t("crm.emptyContacts")}
          actions={
            <Button variant="primary" icon="plus" onClick={() => setEditing("new")}>
              {t("crm.newContact")}
            </Button>
          }
        />
      )}
      {contacts.length > 0 && (
        <div className="kb-table-wrap">
          <table className="kb-table">
            <thead>
              <tr>
                <th>{t("crm.fields.name")}</th>
                <th>{t("crm.fields.company")}</th>
                <th>{t("crm.fields.email")}</th>
                <th>{t("crm.fields.phone")}</th>
                <th>{t("crm.fields.source")}</th>
                <th>{t("crm.fields.tags")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {contacts.map((ct) => (
                <tr key={ct.id}>
                  <td>
                    <button type="button" className="kb-table__open" onClick={() => setDetailId(ct.id)}>
                      {ct.name}
                    </button>
                  </td>
                  <td>{ct.companyName ?? <span className="muted">—</span>}</td>
                  <td>{ct.email ?? <span className="muted">—</span>}</td>
                  <td>{ct.phone ?? <span className="muted">—</span>}</td>
                  <td>{ct.source ?? <span className="muted">—</span>}</td>
                  <td>
                    <div className="kb-table__labels">
                      {ct.tags.map((tg) => (
                        <Chip key={tg}>{tg}</Chip>
                      ))}
                    </div>
                  </td>
                  <td className="crm-dir__row-actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="edit"
                      aria-label={t("crm.edit")}
                      onClick={() => setEditing(ct)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing !== null && (
        <ContactFormDialog
          contact={editing === "new" ? null : editing}
          companies={companies}
          onClose={() => setEditing(null)}
        />
      )}
      {detailId && (
        <ContactDetailDialog
          contactId={detailId}
          allContacts={contacts}
          onEdit={(ct) => {
            setDetailId(null);
            setEditing(ct);
          }}
          onClose={() => setDetailId(null)}
        />
      )}
      <KanbanCsvDialog open={csvOpen} mode="contacts" onClose={() => setCsvOpen(false)} />
    </div>
  );
}

function ContactFormDialog({
  contact,
  companies,
  onClose,
}: {
  contact: CrmContact | null;
  companies: readonly CrmCompany[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const create = useCreateCrmContact(org.id);
  const update = useUpdateCrmContact(org.id);

  const [name, setName] = useState(contact?.name ?? "");
  const [companyId, setCompanyId] = useState(contact?.companyId ?? "");
  const [email, setEmail] = useState(contact?.email ?? "");
  const [phone, setPhone] = useState(contact?.phone ?? "");
  const [whatsappJid, setWhatsappJid] = useState(contact?.whatsappJid ?? "");
  const [role, setRole] = useState(contact?.role ?? "");
  const [source, setSource] = useState(contact?.source ?? "");
  const [tagsText, setTagsText] = useState((contact?.tags ?? []).join(", "));
  const [ownerUserId, setOwnerUserId] = useState(contact?.ownerUserId ?? "");

  const pending = create.isPending || update.isPending;

  const submit = (dedupe: "error" | "merge" = "error") => {
    if (!name.trim()) return;
    const payload = {
      name: name.trim(),
      companyId: companyId || null,
      email: email.trim() || null,
      phone: phone.trim() || null,
      whatsappJid: whatsappJid.trim() || null,
      role: role.trim() || null,
      source: source.trim() || null,
      tags: tagsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      ownerUserId: ownerUserId || null,
    };
    if (contact) {
      update.mutate(
        { contactId: contact.id, ...payload },
        {
          onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
          onSuccess: onClose,
        },
      );
      return;
    }
    create.mutate(
      { ...payload, dedupe },
      {
        onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
        onSuccess: onClose,
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !pending && onClose()}
      title={contact ? contact.name : t("crm.newContact")}
      closeLabel={t("common.close")}
      width={540}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit("error");
        }}
      >
        <DialogBody className="kb-new">
          <Field label={t("crm.fields.name")}>
            <Input value={name} maxLength={160} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="kb-detail__props">
            <Field label={t("crm.fields.email")}>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label={t("crm.fields.phone")}>
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
            </Field>
          </div>
          <div className="kb-detail__props">
            <Field label={t("crm.fields.company")}>
              <Select
                aria-label={t("crm.fields.company")}
                value={companyId}
                onValueChange={setCompanyId}
                options={[{ value: "", label: "—" }, ...companies.map((c) => ({ value: c.id, label: c.name }))]}
              />
            </Field>
            <Field label={t("crm.fields.owner")}>
              <Select
                aria-label={t("crm.fields.owner")}
                value={ownerUserId}
                onValueChange={setOwnerUserId}
                options={[{ value: "", label: "—" }, ...dir.members.map((m) => ({ value: m.userId, label: m.name }))]}
              />
            </Field>
          </div>
          <div className="kb-detail__props">
            <Field label={t("crm.fields.role")}>
              <Input value={role} maxLength={120} onChange={(e) => setRole(e.target.value)} />
            </Field>
            <Field label={t("crm.fields.source")}>
              <Input value={source} maxLength={120} onChange={(e) => setSource(e.target.value)} />
            </Field>
          </div>
          <Field label={t("crm.fields.whatsappJid")}>
            <Input value={whatsappJid} maxLength={160} onChange={(e) => setWhatsappJid(e.target.value)} />
          </Field>
          <Field label={t("crm.fields.tags")}>
            <Input
              value={tagsText}
              placeholder={t("kanban.fieldsEditor.optionsPlaceholder")}
              onChange={(e) => setTagsText(e.target.value)}
            />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose} disabled={pending}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={pending} disabled={!name.trim()}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function ContactDetailDialog({
  contactId,
  allContacts,
  onEdit,
  onClose,
}: {
  contactId: string;
  allContacts: readonly CrmContact[];
  onEdit: (contact: CrmContact) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const detailQuery = useCrmContact(org.id, contactId);
  const remove = useDeleteCrmContact(org.id);
  const merge = useMergeCrmContacts(org.id);
  const [mergeTarget, setMergeTarget] = useState("");
  const contact = detailQuery.data;
  const mergeChoices = allContacts.filter((c) => c.id !== contactId);

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={contact?.name ?? t("crm.contactsTitle")}
      closeLabel={t("common.close")}
      width={680}
      actions={
        contact && (
          <>
            <Button size="sm" variant="ghost" icon="edit" onClick={() => onEdit(contact)}>
              {t("crm.edit")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="trash"
              aria-label={t("crm.deleteContact")}
              onClick={() =>
                remove.mutate(contact.id, {
                  onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
                  onSuccess: onClose,
                })
              }
            />
          </>
        )
      }
    >
      <DialogBody className="kb-new">
        {detailQuery.isLoading && <LoadingCards count={2} />}
        {detailQuery.isError && <ErrorState error={detailQuery.error} onRetry={() => void detailQuery.refetch()} />}
        {contact && (
          <>
            <div className="crm-detail__meta">
              {contact.email && <span>{contact.email}</span>}
              {contact.phone && <span>{contact.phone}</span>}
              {contact.company && <span>{contact.company.name}</span>}
              {contact.source && <span>{contact.source}</span>}
            </div>

            {mergeChoices.length > 0 && (
              <div className="crm-detail__merge">
                <Select
                  aria-label={t("crm.mergeInto")}
                  value={mergeTarget}
                  onValueChange={setMergeTarget}
                  options={[
                    { value: "", label: t("crm.mergeInto") },
                    ...mergeChoices.map((c) => ({ value: c.id, label: c.name })),
                  ]}
                />
                {mergeTarget && (
                  <Button
                    size="sm"
                    variant="default"
                    loading={merge.isPending}
                    onClick={() =>
                      merge.mutate(
                        { contactId: contact.id, targetId: mergeTarget },
                        {
                          onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
                          onSuccess: onClose,
                        },
                      )
                    }
                  >
                    {t("crm.confirm")}
                  </Button>
                )}
              </div>
            )}

            <div className="crm-detail__section">
              <h3>{t("crm.linkedCards")}</h3>
              {contact.cards.length === 0 ? (
                <p className="small muted">—</p>
              ) : (
                <ul className="crm-detail__list">
                  {contact.cards.map((card) => (
                    <li key={card.id}>
                      <Link
                        to="/org/$orgId/kanban/$boardId"
                        params={{ orgId: org.id, boardId: card.boardId }}
                        search={{ card: card.id }}
                        className="ac-link"
                      >
                        {card.title}
                      </Link>
                      <span className="small muted">
                        {" "}
                        · {card.boardName} ({card.listName})
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="crm-detail__section">
              <h3>{t("crm.timeline")}</h3>
              {contact.timeline.length === 0 ? (
                <p className="small muted">{t("crm.noTimeline")}</p>
              ) : (
                <ul className="crm-detail__list">
                  {contact.timeline.map((item) => (
                    <li key={`${item.kind}-${item.id}`} className="crm-detail__event">
                      <span className="small muted">{clockAt(i18n.language, item.at)}</span>
                      {item.kind === "card_activity" ? (
                        <span>
                          {" "}
                          · {item.cardTitle} ({item.activityKind})
                        </span>
                      ) : (
                        <span>
                          {" "}
                          · WhatsApp ({item.accountLabel || item.jid}): {item.lastText}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </DialogBody>
    </Dialog>
  );
}

function CompaniesPanel() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<CrmCompany | "new" | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const query = useCrmCompanies(org.id, { ...(q.trim() && { q: q.trim() }), limit: 100 });
  const companies = query.data?.companies ?? [];

  return (
    <div className="crm-dir">
      <div className="crm-dir__bar">
        <SearchInput
          value={q}
          placeholder={t("crm.searchCompanies")}
          aria-label={t("crm.companiesTitle")}
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="crm-dir__actions">
          <Button variant="primary" icon="plus" size="sm" onClick={() => setEditing("new")}>
            {t("crm.newCompany")}
          </Button>
        </div>
      </div>

      {query.isLoading && <LoadingCards count={3} />}
      {query.isError && !query.data && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {query.data && companies.length === 0 && (
        <EmptyState
          size="page"
          icon="globe"
          title={t("crm.emptyCompanies")}
          actions={
            <Button variant="primary" icon="plus" onClick={() => setEditing("new")}>
              {t("crm.newCompany")}
            </Button>
          }
        />
      )}
      {companies.length > 0 && (
        <div className="kb-table-wrap">
          <table className="kb-table">
            <thead>
              <tr>
                <th>{t("crm.fields.name")}</th>
                <th>{t("crm.fields.domain")}</th>
                <th>{t("crm.fields.segment")}</th>
                <th>{t("crm.contactsTitle")}</th>
                <th>{t("crm.linkedCards")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {companies.map((co) => (
                <tr key={co.id}>
                  <td>
                    <button type="button" className="kb-table__open" onClick={() => setDetailId(co.id)}>
                      {co.name}
                    </button>
                  </td>
                  <td>{co.domain ?? <span className="muted">—</span>}</td>
                  <td>{co.segment ?? <span className="muted">—</span>}</td>
                  <td>{t("crm.contactsCount", { count: co.contactCount })}</td>
                  <td>{t("crm.cardsCount", { count: co.cardCount })}</td>
                  <td className="crm-dir__row-actions">
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="edit"
                      aria-label={t("crm.edit")}
                      onClick={() => setEditing(co)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing !== null && (
        <CompanyFormDialog company={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
      {detailId && (
        <CompanyDetailDialog
          companyId={detailId}
          onEdit={(co) => {
            setDetailId(null);
            setEditing(co);
          }}
          onClose={() => setDetailId(null)}
        />
      )}
    </div>
  );
}

function CompanyFormDialog({ company, onClose }: { company: CrmCompany | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const create = useCreateCrmCompany(org.id);
  const update = useUpdateCrmCompany(org.id);
  const [name, setName] = useState(company?.name ?? "");
  const [domain, setDomain] = useState(company?.domain ?? "");
  const [segment, setSegment] = useState(company?.segment ?? "");
  const [notes, setNotes] = useState(company?.notes ?? "");
  const pending = create.isPending || update.isPending;

  const submit = () => {
    if (!name.trim()) return;
    const payload = {
      name: name.trim(),
      domain: domain.trim() || null,
      segment: segment.trim() || null,
      notes,
    };
    const handlers = {
      onError: (e: unknown) => toast.show(errorText(t, e, i18n.language), "error"),
      onSuccess: onClose,
    };
    if (company) update.mutate({ companyId: company.id, ...payload }, handlers);
    else create.mutate(payload, handlers);
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !pending && onClose()}
      title={company ? company.name : t("crm.newCompany")}
      closeLabel={t("common.close")}
      width={500}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <DialogBody className="kb-new">
          <Field label={t("crm.fields.name")}>
            <Input value={name} maxLength={160} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="kb-detail__props">
            <Field label={t("crm.fields.domain")}>
              <Input value={domain} maxLength={120} onChange={(e) => setDomain(e.target.value)} />
            </Field>
            <Field label={t("crm.fields.segment")}>
              <Input value={segment} maxLength={120} onChange={(e) => setSegment(e.target.value)} />
            </Field>
          </div>
          <Field label={t("crm.fields.notes")}>
            <Textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose} disabled={pending}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={pending} disabled={!name.trim()}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function CompanyDetailDialog({
  companyId,
  onEdit,
  onClose,
}: {
  companyId: string;
  onEdit: (company: CrmCompany) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const query = useCrmCompany(org.id, companyId);
  const remove = useDeleteCrmCompany(org.id);
  const company = query.data;

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={company?.name ?? t("crm.companiesTitle")}
      closeLabel={t("common.close")}
      width={600}
      actions={
        company && (
          <>
            <Button size="sm" variant="ghost" icon="edit" onClick={() => onEdit(company)}>
              {t("crm.edit")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="trash"
              aria-label={t("crm.deleteCompany")}
              onClick={() =>
                remove.mutate(company.id, {
                  onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
                  onSuccess: onClose,
                })
              }
            />
          </>
        )
      }
    >
      <DialogBody className="kb-new">
        {query.isLoading && <LoadingCards count={2} />}
        {query.isError && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
        {company && (
          <>
            <div className="crm-detail__meta">
              {company.domain && <span>{company.domain}</span>}
              {company.segment && <span>{company.segment}</span>}
            </div>
            {company.notes && <p className="small">{company.notes}</p>}
            <div className="crm-detail__section">
              <h3>{t("crm.contactsTitle")}</h3>
              {company.contacts.length === 0 ? (
                <p className="small muted">—</p>
              ) : (
                <ul className="crm-detail__list">
                  {company.contacts.map((ct) => (
                    <li key={ct.id}>
                      {ct.name}
                      {ct.email ? ` · ${ct.email}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="crm-detail__section">
              <h3>{t("crm.linkedCards")}</h3>
              {company.cards.length === 0 ? (
                <p className="small muted">—</p>
              ) : (
                <ul className="crm-detail__list">
                  {company.cards.map((card) => (
                    <li key={card.id}>
                      <Link
                        to="/org/$orgId/kanban/$boardId"
                        params={{ orgId: org.id, boardId: card.boardId }}
                        search={{ card: card.id }}
                        className="ac-link"
                      >
                        {card.title}
                      </Link>
                      <span className="small muted">
                        {" "}
                        · {card.boardName} ({card.listName})
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </DialogBody>
    </Dialog>
  );
}
