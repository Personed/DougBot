import {
  useCreateCrmContact,
  useCreateKanbanCard,
  useCrmContacts,
  useKanbanBoard,
  useKanbanBoards,
  useLinkWhatsAppContact,
  useWhatsAppCrm,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Chip, Field, Input, Select } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** CRM context side card inside a WhatsApp conversation: contact info, cards, suggestions, and quick card creation. */
export function WhatsAppCrmPanel({
  chatId,
  fallbackName,
  fallbackPhone,
  fallbackJid,
  onClose,
}: {
  chatId: string;
  fallbackName: string;
  fallbackPhone: string | null;
  fallbackJid: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const crmQuery = useWhatsAppCrm(org.id, chatId);
  const contactsQuery = useCrmContacts(org.id, { limit: 100 });
  const link = useLinkWhatsAppContact(org.id);
  const createContact = useCreateCrmContact(org.id);
  const boardsQuery = useKanbanBoards(org.id);
  const boards = boardsQuery.data ?? [];
  const [boardId, setBoardId] = useState<string>("");
  const chosenBoardId = boardId || boards.find((b) => b.kind === "crm")?.id || boards[0]?.id || "";
  const boardQuery = useKanbanBoard(org.id, chosenBoardId || null);
  const lists = boardQuery.data?.lists ?? [];
  const [listId, setListId] = useState<string>("");
  const chosenListId = listId && lists.some((l) => l.id === listId) ? listId : (lists[0]?.id ?? "");
  const [dealTitle, setDealTitle] = useState("");
  const createCard = useCreateKanbanCard(org.id, chosenBoardId);

  const ctx = crmQuery.data;
  const contact = ctx?.contact ?? null;
  const suggested = ctx?.suggestedContacts ?? [];
  const allContacts = contactsQuery.data?.contacts ?? [];
  const [pickId, setPickId] = useState("");

  const errToast = (e: unknown) => toast.show(errorText(t, e, i18n.language), "error");

  const createAndLink = () => {
    createContact.mutate(
      {
        name: fallbackName.trim() || fallbackPhone || fallbackJid,
        phone: fallbackPhone,
        whatsappJid: fallbackJid,
        source: "WhatsApp",
        dedupe: "merge",
      },
      {
        onError: errToast,
        onSuccess: (created) => {
          link.mutate({ chatId, contactId: created.id }, { onError: errToast });
        },
      },
    );
  };

  const addCard = () => {
    if (!chosenBoardId || !chosenListId || !dealTitle.trim() || !contact) return;
    createCard.mutate(
      {
        title: dealTitle.trim(),
        listId: chosenListId,
        contactId: contact.id,
        companyId: contact.companyId,
        links: [{ kind: "whatsapp", id: chatId, label: fallbackName || fallbackJid }],
      },
      {
        onError: errToast,
        onSuccess: () => {
          setDealTitle("");
          void crmQuery.refetch();
        },
      },
    );
  };

  return (
    <aside className="wa-crm" aria-label={t("crm.whatsappPanel.title")}>
      <header className="wa-crm__head">
        <strong>{t("crm.whatsappPanel.title")}</strong>
        <Button size="sm" variant="ghost" iconOnly icon="close" aria-label={t("common.close")} onClick={onClose} />
      </header>
      <div className="wa-crm__body">
        {contact ? (
          <>
            <div className="wa-crm__card">
              <div className="wa-crm__contact-head">
                <strong>{contact.name}</strong>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={link.isPending}
                  onClick={() => link.mutate({ chatId, contactId: null }, { onError: errToast })}
                >
                  {t("crm.whatsappPanel.unlink")}
                </Button>
              </div>
              {contact.companyName && <div className="small muted">{contact.companyName}</div>}
              {contact.email && <div className="small">{contact.email}</div>}
              {contact.phone && <div className="small">{contact.phone}</div>}
              {contact.tags.length > 0 && (
                <div className="wa-crm__tags">
                  {contact.tags.map((tag) => (
                    <Chip key={tag}>{tag}</Chip>
                  ))}
                </div>
              )}
            </div>

            <div className="wa-crm__section">
              <span className="small muted">{t("crm.linkedCards")}</span>
              {(ctx?.cards.length ?? 0) === 0 ? (
                <p className="small muted">—</p>
              ) : (
                <ul className="wa-crm__cards">
                  {ctx?.cards.map((c) => (
                    <li key={c.id}>
                      <Link
                        to="/org/$orgId/kanban/$boardId"
                        params={{ orgId: org.id, boardId: c.boardId }}
                        search={{ card: c.id }}
                        className="ac-link"
                      >
                        {c.title}
                      </Link>
                      <span className="small muted"> · {c.listName}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {boards.length > 0 && (
              <div className="wa-crm__section">
                <span className="small muted">{t("crm.whatsappPanel.createDeal")}</span>
                <Field label={t("crm.whatsappPanel.pickBoard")}>
                  <Select
                    aria-label={t("crm.whatsappPanel.pickBoard")}
                    value={chosenBoardId}
                    onValueChange={(id) => {
                      setBoardId(id);
                      setListId("");
                    }}
                    options={boards.map((b) => ({ value: b.id, label: b.name }))}
                  />
                </Field>
                {lists.length > 0 && (
                  <Field label={t("crm.whatsappPanel.pickList")}>
                    <Select
                      aria-label={t("crm.whatsappPanel.pickList")}
                      value={chosenListId}
                      onValueChange={setListId}
                      options={lists.map((l) => ({ value: l.id, label: l.name }))}
                    />
                  </Field>
                )}
                <Input
                  value={dealTitle}
                  placeholder={t("crm.whatsappPanel.dealTitlePlaceholder")}
                  onChange={(e) => setDealTitle(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!dealTitle.trim() || !chosenListId}
                  loading={createCard.isPending}
                  onClick={addCard}
                >
                  {t("crm.whatsappPanel.createDeal")}
                </Button>
              </div>
            )}
          </>
        ) : (
          <div className="wa-crm__unlinked">
            <p className="small muted">{t("crm.whatsappPanel.unlinked")}</p>
            {suggested.length > 0 && (
              <div className="wa-crm__section">
                <span className="small muted">{t("crm.whatsappPanel.suggested")}</span>
                {suggested.map((s) => (
                  <div key={s.id} className="wa-crm__suggest">
                    <span>{s.name}</span>
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() => link.mutate({ chatId, contactId: s.id }, { onError: errToast })}
                    >
                      {t("crm.whatsappPanel.link")}
                    </Button>
                  </div>
                ))}
              </div>
            )}
            {allContacts.length > 0 && (
              <div className="wa-crm__pick">
                <Select
                  aria-label={t("crm.whatsappPanel.link")}
                  value={pickId}
                  onValueChange={setPickId}
                  options={[{ value: "", label: "—" }, ...allContacts.map((c) => ({ value: c.id, label: c.name }))]}
                />
                <Button
                  size="sm"
                  disabled={!pickId}
                  loading={link.isPending}
                  onClick={() => link.mutate({ chatId, contactId: pickId }, { onError: errToast })}
                >
                  {t("crm.whatsappPanel.link")}
                </Button>
              </div>
            )}
            <Button
              size="sm"
              variant="primary"
              loading={createContact.isPending || link.isPending}
              onClick={createAndLink}
            >
              {t("crm.whatsappPanel.createFromChat")}
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}
