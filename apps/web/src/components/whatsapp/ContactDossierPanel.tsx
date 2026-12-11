import {
  keys,
  useApi,
  useCreateKanbanCardFromWhatsApp,
  useGenerateWhatsAppDossier,
  useKanbanBoard,
  useKanbanBoards,
  useUpdateKanbanCard,
  useUpdateWhatsAppChatMeta,
  useWhatsAppChatContact,
  useWhatsAppChatDetails,
  useWhatsAppChatMedia,
  useWhatsAppClients,
  type WhatsAppAccount,
  type WhatsAppChat,
  type WhatsAppChatChecklistItem,
  type WhatsAppMediaTab,
  type WhatsAppMessage,
  whatsappFileUrl,
  whatsappPhotoUrl,
  whatsappThumbUrl,
} from "@talos/client";
import { clockAt } from "@talos/client/lib/format";
import { Avatar, Button, Checkbox, Chip, Icon, Input, Segmented, Select, Spinner, Textarea } from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useWhatsAppError } from "@/components/whatsapp/whatsapp-errors";
import { showPhone, type WhatsAppWords } from "@/components/whatsapp/words";
import { useDirectory } from "@/hooks/useDirectory";
import { copyText } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";

export interface ContactDossierPanelProps {
  account: WhatsAppAccount;
  chat: WhatsAppChat;
  onInsertText: (text: string) => void;
  onOpenPix: () => void;
  onOpenMedia?: (item: WhatsAppMessage, items: WhatsAppMessage[]) => void;
  onClose: () => void;
  w: WhatsAppWords;
}

const URL_RE = /https?:\/\/[^\s<>()]+/gi;
/** As the server takes them (`WHATSAPP_CHAT_META_MAX`). */
const NOTES_MAX = 20_000;
const TAG_MAX = 40;

/** Pulls safe web links out of a message's text (http/https only). */
function extractLinks(text: string): string[] {
  const found = text.match(URL_RE) ?? [];
  const cleaned = found.map((u) => u.replace(/[.,;:!?)\]}]+$/, "")).filter((u) => /^https?:\/\//i.test(u));
  return [...new Set(cleaned)];
}

/** Whose move a post's stage is, as a chip's tone: a stage this screen doesn't know is nobody's in particular. */
const STAGE_TONES: Record<string, "done" | "waiting" | "info"> = {
  approval: "waiting",
  adjusting: "waiting",
  in_review: "waiting",
  scheduled: "info",
  approved: "done",
  posted: "done",
  done: "done",
};

/** A stage's or a kind's words; one this screen has none for reads as the server told it. */
const wordOf = (words: Record<string, string>, key: string) => (Object.hasOwn(words, key) ? words[key] : key);

function formatBrl(locale: string, value: number): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency: "BRL" }).format(value);
  } catch {
    return `R$ ${value.toFixed(2)}`;
  }
}

/**
 * Contact dossier panel (3rd column of the WhatsApp cockpit): identity, quick actions,
 * client portal work, Kanban card tracking, AI dossier reading, internal tags/notes/checklist,
 * and shared media/docs/links.
 */
export function ContactDossierPanel({
  account,
  chat,
  onInsertText,
  onOpenPix,
  onOpenMedia,
  onClose,
  w,
}: ContactDossierPanelProps) {
  const { i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const dir = useDirectory(org.id);
  const toast = useToast();
  const say = useWhatsAppError();

  const details = useWhatsAppChatDetails(org.id, account.id, chat.id, true);
  const mergedChat = details.data?.chat ?? chat;
  const portalWork = details.data?.portalWork ?? [];
  const kanbanCard = details.data?.kanbanCard ?? null;
  const kanbanBoard = details.data?.kanbanBoard ?? null;
  const mediaCounts = details.data?.mediaCounts;

  const canKanban = Boolean(api.kanban?.list);
  const canCreateCard = Boolean(api.whatsapp?.createKanbanCard);
  const showKanban = canKanban && (canCreateCard || Boolean(kanbanCard));
  const boards = useKanbanBoards(org.id, canKanban && canCreateCard);
  const [selectedBoardId, setSelectedBoardId] = useState<string>(() => account.kanbanBoardId ?? "");
  const [selectedListId, setSelectedListId] = useState<string>("");

  const activeBoardId = useMemo(() => {
    const list = boards.data ?? [];
    if (selectedBoardId && list.some((b) => b.id === selectedBoardId)) return selectedBoardId;
    if (account.kanbanBoardId && list.some((b) => b.id === account.kanbanBoardId)) return account.kanbanBoardId;
    return list[0]?.id ?? "";
  }, [boards.data, selectedBoardId, account.kanbanBoardId]);

  const activeBoardQuery = useKanbanBoard(org.id, !kanbanCard && canKanban && activeBoardId ? activeBoardId : null);
  const activeBoardLists = activeBoardQuery.data?.lists ?? [];
  const effectiveListId = useMemo(() => {
    if (selectedListId && activeBoardLists.some((l) => l.id === selectedListId)) return selectedListId;
    return activeBoardLists[0]?.id ?? "";
  }, [activeBoardLists, selectedListId]);

  const updateMeta = useUpdateWhatsAppChatMeta(org.id, account.id);
  const generateDossier = useGenerateWhatsAppDossier(org.id, account.id);
  const createCard = useCreateKanbanCardFromWhatsApp(org.id, account.id);
  const updateCard = useUpdateKanbanCard(org.id, kanbanCard?.boardId ?? activeBoardId);
  const clients = useWhatsAppClients(org.id, !mergedChat.group && Boolean(api.whatsapp?.clients));
  const setContact = useWhatsAppChatContact(org.id, account.id);

  const [tagDraft, setTagDraft] = useState("");
  const [notesDraft, setNotesDraft] = useState(mergedChat.notes ?? "");
  const [notesDirty, setDirtyState] = useState(false);
  /** Read where a render's own values are too old: when the server's notes arrive, and when a save comes back. */
  const notesNow = useRef({ draft: notesDraft, dirty: false, saving: null as string | null });
  notesNow.current.draft = notesDraft;
  const setNotesDirty = (dirty: boolean) => {
    notesNow.current.dirty = dirty;
    setDirtyState(dirty);
  };
  const [checkDraft, setCheckDraft] = useState("");
  const [mediaTab, setMediaTab] = useState<WhatsAppMediaTab>("media");
  const [brokenThumbs, setBrokenThumbs] = useState<Set<string>>(() => new Set());
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || window.innerWidth > 1120) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('[role="dialog"]')) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const mediaQuery = useWhatsAppChatMedia(org.id, account.id, chat.id, mediaTab, true);
  const shared = mediaQuery.data?.items ?? [];
  // A picture WhatsApp told nothing to fetch with opens only on the phone: no broken tile for it.
  const mediaItems = mediaTab === "media" ? shared.filter((item) => item.file) : shared;

  // The server's notes take the field only while nothing typed here is waiting (the panel remounts per chat).
  const serverNotes = mergedChat.notes ?? "";
  useEffect(() => {
    if (!notesNow.current.dirty) setNotesDraft(serverNotes);
  }, [serverNotes]);

  const title = mergedChat.name || showPhone(mergedChat.phone) || (mergedChat.group ? w.group : w.unknown);
  const phoneLabel = showPhone(mergedChat.phone);
  const photo = whatsappPhotoUrl(org.id, account.id, mergedChat);
  const connected = account.status === "connected";

  const tags = mergedChat.tags ?? [];
  const checklist: WhatsAppChatChecklistItem[] = mergedChat.checklist ?? [];
  const dossier = mergedChat.dossier ?? null;

  const canMeta = Boolean(api.whatsapp?.updateChatMeta);
  const canDossier = Boolean(api.whatsapp?.generateDossier);
  const canPix = Boolean(api.whatsapp?.sendPix);

  const whoValue = mergedChat.member ? `m:${mergedChat.member}` : mergedChat.client ? `c:${mergedChat.client}` : "none";
  const whoOptions = useMemo(() => {
    const people = [...dir.memberById.values()];
    const opts = [
      { value: "none", label: w.who.none },
      ...people.map((m) => ({ value: `m:${m.userId}`, label: w.who.member(m.name) })),
      ...(clients.data?.clients ?? []).map((c) => ({ value: `c:${c}`, label: w.who.client(c) })),
    ];
    if (!opts.some((o) => o.value === whoValue)) {
      opts.push({
        value: whoValue,
        label: mergedChat.member ? w.who.member(mergedChat.member) : w.who.client(mergedChat.client ?? ""),
      });
    }
    return opts;
  }, [dir.memberById, clients.data, whoValue, mergedChat.member, mergedChat.client, w.who]);

  const addTag = () => {
    const clean = tagDraft.trim();
    if (!clean || !canMeta) return;
    if (tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setTagDraft("");
      return;
    }
    const next = [...tags, clean];
    setTagDraft("");
    updateMeta.mutate({ chatId: chat.id, tags: next }, { onError: (e) => toast.show(say(e), "error") });
  };

  const removeTag = (tag: string) => {
    if (!canMeta) return;
    updateMeta.mutate(
      { chatId: chat.id, tags: tags.filter((t) => t !== tag) },
      { onError: (e) => toast.show(say(e), "error") },
    );
  };

  const saveNotes = () => {
    const saved = notesDraft;
    // Leaving the field and pressing save are one save.
    if (!canMeta || !notesDirty || notesNow.current.saving === saved) return;
    notesNow.current.saving = saved;
    updateMeta.mutate(
      { chatId: chat.id, notes: saved },
      {
        onSuccess: () => {
          // What was typed while it saved is still to be saved.
          if (notesNow.current.draft === saved) setNotesDirty(false);
          toast.show(w.dossier.notesSaved);
        },
        onError: (e) => toast.show(say(e), "error"),
        onSettled: () => {
          notesNow.current.saving = null;
        },
      },
    );
  };

  const addCheckItem = () => {
    const clean = checkDraft.trim();
    if (!clean || !canMeta) return;
    const itemId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `chk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const next: WhatsAppChatChecklistItem[] = [...checklist, { id: itemId, text: clean, done: false }];
    setCheckDraft("");
    updateMeta.mutate({ chatId: chat.id, checklist: next }, { onError: (e) => toast.show(say(e), "error") });
  };

  const toggleCheckItem = (itemId: string, done: boolean) => {
    if (!canMeta) return;
    const next = checklist.map((item) => (item.id === itemId ? { ...item, done } : item));
    updateMeta.mutate({ chatId: chat.id, checklist: next }, { onError: (e) => toast.show(say(e), "error") });
  };

  const removeCheckItem = (itemId: string) => {
    if (!canMeta) return;
    const next = checklist.filter((item) => item.id !== itemId);
    updateMeta.mutate({ chatId: chat.id, checklist: next }, { onError: (e) => toast.show(say(e), "error") });
  };

  const insertPortalSummary = () => {
    const clientName = mergedChat.client ?? title;
    // It goes to the client: stages and kinds in words, never the board's own keys.
    const lines = portalWork.map((item) => {
      const kind = item.type ? ` (${wordOf(w.dossier.portalKind, item.type)})` : "";
      return `• ${item.title}${kind} — ${wordOf(w.dossier.portalStatus, item.status)}`;
    });
    const text = [w.dossier.portalStatusHeader(clientName), ...lines].join("\n");
    onInsertText(text);
  };

  const handleCreateCard = () => {
    if (!activeBoardId || !effectiveListId || !canCreateCard) return;
    createCard.mutate(
      {
        chatId: chat.id,
        boardId: activeBoardId,
        listId: effectiveListId,
        title,
        description: dossier?.summary || undefined,
      },
      {
        onSuccess: () => toast.show(w.dossier.cardCreated),
        onError: (e) => toast.show(say(e), "error"),
      },
    );
  };

  const handleMoveCard = (nextListId: string) => {
    if (!kanbanCard || nextListId === kanbanCard.listId) return;
    updateCard.mutate(
      { cardId: kanbanCard.id, listId: nextListId },
      {
        onSuccess: () => {
          toast.show(w.dossier.cardMoved);
          void qc.invalidateQueries({ queryKey: keys.whatsapp(org.id) });
        },
        onError: (e) => toast.show(say(e), "error"),
      },
    );
  };

  const urgencyTone = dossier?.urgency === "high" ? "waiting" : dossier?.urgency === "normal" ? "info" : "neutral";
  const urgencyLabel = dossier?.urgency ? w.dossier.urgencies[dossier.urgency] : null;

  return (
    <aside className="wa-dossier" aria-label={w.dossier.title}>
      <header className="wa-dossier__head">
        <div className="wa-dossier__identity">
          <Avatar name={title} size="md" imageUrl={photo ?? undefined} />
          <div className="wa-dossier__who">
            <strong className="wa-dossier__name">{title}</strong>
            {phoneLabel && (
              <span className="wa-dossier__phone">
                <span>{phoneLabel}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="copy"
                  aria-label={w.dossier.copyPhone}
                  onClick={() => void copyText(phoneLabel, () => toast.show(w.contact.copied))}
                />
              </span>
            )}
          </div>
          {canPix && (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="coin"
              aria-label={w.dossier.chargePix}
              title={w.dossier.chargePix}
              disabled={!connected}
              onClick={onOpenPix}
            />
          )}
          <Button variant="ghost" size="sm" iconOnly icon="close" aria-label={w.dossier.close} onClick={onClose} />
        </div>
        {!mergedChat.group && (
          <Select
            className="wa-dossier__who-select"
            size="sm"
            aria-label={w.who.label}
            value={whoValue}
            disabled={setContact.isPending}
            options={whoOptions}
            onValueChange={(next) =>
              setContact.mutate(
                {
                  chatId: chat.id,
                  member: next.startsWith("m:") ? next.slice(2) : null,
                  client: next.startsWith("c:") ? next.slice(2) : null,
                },
                { onError: (e) => toast.show(say(e), "error") },
              )
            }
          />
        )}
      </header>

      <div className="wa-dossier__body">
        {/* Client portal */}
        {(mergedChat.client || portalWork.length > 0) && (
          <section className="wa-dossier__section">
            <div className="wa-dossier__section-head">
              <h3>{w.dossier.portalTitle}</h3>
              {mergedChat.client && <span className="wa-dossier__sub">{mergedChat.client}</span>}
            </div>
            {portalWork.length === 0 ? (
              <p className="wa-dossier__muted">{w.dossier.portalEmpty}</p>
            ) : (
              <>
                <ul className="wa-dossier__portal-list">
                  {portalWork.map((item) => (
                    <li key={item.id} className="wa-dossier__portal-item">
                      <div className="wa-dossier__portal-main">
                        <strong>{item.title}</strong>
                      </div>
                      <div className="wa-dossier__portal-meta">
                        {item.type && <small>{wordOf(w.dossier.portalKind, item.type)}</small>}
                        <Chip tone={STAGE_TONES[item.status] ?? "neutral"}>
                          {wordOf(w.dossier.portalStatus, item.status)}
                        </Chip>
                      </div>
                    </li>
                  ))}
                </ul>
                <Button
                  variant="default"
                  size="sm"
                  icon="message"
                  block
                  disabled={!connected}
                  onClick={insertPortalSummary}
                >
                  {w.dossier.insertStatus}
                </Button>
              </>
            )}
          </section>
        )}

        {/* Kanban */}
        {showKanban && (
          <section className="wa-dossier__section">
            <div className="wa-dossier__section-head">
              <h3>{w.dossier.kanbanTitle}</h3>
              {kanbanBoard && <span className="wa-dossier__sub">{kanbanBoard.name}</span>}
            </div>
            {kanbanCard ? (
              <div className="wa-dossier__kanban-card">
                {(kanbanCard.done || kanbanCard.title.trim().toLowerCase() !== title.trim().toLowerCase()) && (
                  <div className="wa-dossier__kanban-title">
                    <strong>{kanbanCard.title}</strong>
                    {kanbanCard.done && <Chip tone="done">{w.dossier.cardDone}</Chip>}
                  </div>
                )}
                {kanbanBoard && kanbanBoard.lists.length > 0 && (
                  <Select
                    size="sm"
                    aria-label={w.dossier.kanbanList}
                    value={kanbanCard.listId}
                    disabled={updateCard.isPending}
                    options={kanbanBoard.lists.map((l) => ({ value: l.id, label: l.name }))}
                    onValueChange={handleMoveCard}
                  />
                )}
              </div>
            ) : boards.isLoading ? (
              <span className="wa-dossier__wait" role="status">
                <Spinner size={16} />
              </span>
            ) : (boards.data?.length ?? 0) === 0 ? (
              <p className="wa-dossier__muted">{w.dossier.noBoard}</p>
            ) : (
              <div className="wa-dossier__kanban-create">
                <Select
                  size="sm"
                  aria-label={w.dossier.kanbanBoard}
                  value={activeBoardId}
                  options={(boards.data ?? []).map((b) => ({ value: b.id, label: b.name }))}
                  onValueChange={(nextBoard) => {
                    setSelectedBoardId(nextBoard);
                    setSelectedListId("");
                  }}
                />
                {activeBoardLists.length > 0 && (
                  <Select
                    size="sm"
                    aria-label={w.dossier.kanbanList}
                    value={effectiveListId}
                    options={activeBoardLists.map((l) => ({ value: l.id, label: l.name }))}
                    onValueChange={setSelectedListId}
                  />
                )}
                {canCreateCard && (
                  <Button
                    variant="default"
                    size="sm"
                    icon="plus"
                    block
                    disabled={!activeBoardId || !effectiveListId}
                    loading={createCard.isPending}
                    onClick={handleCreateCard}
                  >
                    {w.dossier.createCard}
                  </Button>
                )}
              </div>
            )}
          </section>
        )}

        {/* AI Dossier Reading */}
        {(dossier || canDossier) && (
          <section className="wa-dossier__section">
            <div className="wa-dossier__section-head">
              <h3>{w.dossier.aiReading}</h3>
              {canDossier && (
                <Button
                  variant="link"
                  loading={generateDossier.isPending}
                  onClick={() => generateDossier.mutate(chat.id, { onError: (e) => toast.show(say(e), "error") })}
                >
                  {dossier ? w.dossier.refreshReading : w.dossier.generateReading}
                </Button>
              )}
            </div>
            {dossier ? (
              <div className="wa-dossier__ai">
                {dossier.summary && <p className="wa-dossier__summary">{dossier.summary}</p>}
                <div className="wa-dossier__ai-badges">
                  {urgencyLabel && (
                    <Chip tone={urgencyTone}>
                      {w.dossier.urgency}: {urgencyLabel}
                    </Chip>
                  )}
                  {typeof dossier.dealValue === "number" && (
                    <Chip icon="coin">{formatBrl(i18n.language, dossier.dealValue)}</Chip>
                  )}
                </div>
                {dossier.pain && (
                  <div className="wa-dossier__kv">
                    <small>{w.dossier.pain}</small>
                    <span>{dossier.pain}</span>
                  </div>
                )}
                {dossier.nextStep && (
                  <div className="wa-dossier__kv">
                    <small>{w.dossier.nextStep}</small>
                    <span>{dossier.nextStep}</span>
                  </div>
                )}
              </div>
            ) : (
              <p className="wa-dossier__muted">{w.dossier.noReading}</p>
            )}
          </section>
        )}

        {/* Tags */}
        {(tags.length > 0 || canMeta) && (
          <section className="wa-dossier__section">
            <div className="wa-dossier__section-head">
              <h3>{w.dossier.tags}</h3>
            </div>
            {tags.length > 0 && (
              <div className="wa-dossier__tags">
                {tags.map((tag) => (
                  <span key={tag} className="wa-dossier__tag">
                    <span>{tag}</span>
                    {canMeta && (
                      <button
                        type="button"
                        className="wa-dossier__tag-x"
                        aria-label={w.dossier.removeTag(tag)}
                        onClick={() => removeTag(tag)}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}
            {canMeta && (
              <div className="wa-dossier__inline">
                <Input
                  value={tagDraft}
                  maxLength={TAG_MAX}
                  placeholder={w.dossier.addTag}
                  aria-label={w.dossier.addTag}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addTag();
                    }
                  }}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="plus"
                  aria-label={w.dossier.addTag}
                  disabled={!tagDraft.trim() || updateMeta.isPending}
                  onClick={addTag}
                />
              </div>
            )}
          </section>
        )}

        {/* Internal notes */}
        {(serverNotes || canMeta) && (
          <section className="wa-dossier__section">
            <div className="wa-dossier__section-head">
              <h3>{w.dossier.notes}</h3>
              {canMeta && notesDirty && (
                <Button variant="link" loading={updateMeta.isPending} onClick={saveNotes}>
                  {w.dossier.saveNotes}
                </Button>
              )}
            </div>
            <Textarea
              rows={3}
              autoGrow
              value={notesDraft}
              readOnly={!canMeta}
              maxLength={NOTES_MAX}
              placeholder={w.dossier.notesPlaceholder}
              aria-label={w.dossier.notes}
              onChange={(e) => {
                setNotesDraft(e.target.value);
                setNotesDirty(e.target.value !== serverNotes);
              }}
              onBlur={saveNotes}
            />
          </section>
        )}

        {/* Checklist */}
        {(checklist.length > 0 || canMeta) && (
          <section className="wa-dossier__section">
            <div className="wa-dossier__section-head">
              <h3>{w.dossier.checklist}</h3>
            </div>
            {checklist.length > 0 && (
              <ul className="wa-dossier__checks">
                {checklist.map((item) => (
                  <li key={item.id} className="wa-dossier__check" data-done={item.done || undefined}>
                    <Checkbox
                      checked={item.done}
                      disabled={!canMeta}
                      aria-label={item.text}
                      onCheckedChange={(checked) => toggleCheckItem(item.id, checked === true)}
                    />
                    <span className="wa-dossier__check-text">{item.text}</span>
                    {canMeta && (
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        icon="trash"
                        aria-label={w.dossier.removeCheck(item.text)}
                        onClick={() => removeCheckItem(item.id)}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canMeta && (
              <div className="wa-dossier__inline">
                <Input
                  value={checkDraft}
                  placeholder={w.dossier.addCheck}
                  aria-label={w.dossier.addCheck}
                  onChange={(e) => setCheckDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addCheckItem();
                    }
                  }}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="plus"
                  aria-label={w.dossier.addCheck}
                  disabled={!checkDraft.trim() || updateMeta.isPending}
                  onClick={addCheckItem}
                />
              </div>
            )}
          </section>
        )}

        {/* Media, Docs & Links */}
        {Boolean(api.whatsapp?.chatMedia) && (
          <section className="wa-dossier__section">
            <div className="wa-dossier__section-head">
              <h3>{w.dossier.mediaTitle}</h3>
            </div>
            <Segmented
              size="sm"
              block
              label={w.dossier.mediaTitle}
              value={mediaTab}
              onValueChange={setMediaTab}
              options={[
                { value: "media", label: w.dossier.mediaTab, count: mediaCounts?.media },
                { value: "docs", label: w.dossier.docsTab, count: mediaCounts?.docs },
                { value: "links", label: w.dossier.linksTab, count: mediaCounts?.links },
              ]}
            />
            <div className="wa-dossier__media-wrap">
              {mediaQuery.isPending ? (
                <span className="wa-dossier__wait" role="status">
                  <Spinner size={16} />
                </span>
              ) : mediaItems.length === 0 ? (
                <p className="wa-dossier__muted">{w.dossier.emptyMedia}</p>
              ) : mediaTab === "media" ? (
                <div className="wa-dossier__media-grid">
                  {mediaItems.map((item) => {
                    const href = whatsappFileUrl(org.id, account.id, item.id);
                    // A video with no picture of its own is no picture: its tile is the play mark alone.
                    const thumb = brokenThumbs.has(item.id)
                      ? null
                      : item.thumb
                        ? whatsappThumbUrl(org.id, account.id, item.id)
                        : item.kind === "video"
                          ? null
                          : href;
                    const label = item.media?.fileName ?? (item.kind === "video" ? w.kind.video : w.kind.image);
                    const content = (
                      <>
                        {thumb && (
                          <img
                            src={thumb}
                            alt={item.media?.fileName ?? ""}
                            loading="lazy"
                            onError={() => setBrokenThumbs((prev) => new Set(prev).add(item.id))}
                          />
                        )}
                        {item.kind === "video" && (
                          <span className="wa-dossier__media-play" aria-hidden="true">
                            <Icon name="play" size={14} />
                          </span>
                        )}
                      </>
                    );
                    if (onOpenMedia) {
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className="wa-dossier__media-tile"
                          onClick={() => onOpenMedia(item, mediaItems)}
                          aria-label={label}
                          title={label}
                        >
                          {content}
                        </button>
                      );
                    }
                    return (
                      <a
                        key={item.id}
                        className="wa-dossier__media-tile"
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={label}
                      >
                        {content}
                      </a>
                    );
                  })}
                </div>
              ) : mediaTab === "docs" ? (
                <ul className="wa-dossier__file-list">
                  {mediaItems.map((item) => (
                    <li key={item.id}>
                      <a
                        className="wa-dossier__file-row"
                        href={item.file ? whatsappFileUrl(org.id, account.id, item.id) : undefined}
                        download={item.media?.fileName ?? ""}
                      >
                        <Icon name="document" size={16} />
                        <span className="wa-dossier__file-info">
                          <strong>{item.media?.fileName ?? w.doc.file}</strong>
                          <small>{clockAt(i18n.language, item.at)}</small>
                        </span>
                        {item.file && <Icon name="download" size={14} />}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <ul className="wa-dossier__link-list">
                  {mediaItems.flatMap((item) =>
                    extractLinks(item.body).map((url) => (
                      <li key={`${item.id}:${url}`}>
                        <a className="wa-dossier__link-row" href={url} target="_blank" rel="noopener noreferrer">
                          <Icon name="link" size={14} />
                          <span className="wa-dossier__link-url">{url}</span>
                          <Icon name="external" size={14} />
                        </a>
                      </li>
                    )),
                  )}
                </ul>
              )}
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}
