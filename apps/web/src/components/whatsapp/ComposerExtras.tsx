import {
  type Artifact,
  useApi,
  useArtifacts,
  useCreateWhatsAppQuickReply,
  useDeleteWhatsAppQuickReply,
  useSendWhatsAppDriveFile,
  useSendWhatsAppPix,
  useSendWhatsAppVoiceText,
  useSuggestWhatsAppReply,
  useUpdateWhatsAppQuickReply,
  useWhatsAppQuickReplies,
  useWhatsAppVoices,
  type WhatsAppAccount,
  type WhatsAppChat,
  type WhatsAppQuickReply,
} from "@talos/client";
import { clockAt } from "@talos/client/lib/format";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  FormStack,
  Icon,
  type IconName,
  Input,
  Menu,
  MenuItem,
  SearchInput,
  Spinner,
  Textarea,
} from "@talos/ui";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { fillQuickReply, parsePixAmount } from "@/components/whatsapp/composer-rules";
import { useWhatsAppError } from "@/components/whatsapp/whatsapp-errors";
import { showPhone, type WhatsAppWords } from "@/components/whatsapp/words";
import { useToast } from "@/lib/toast";

export interface ComposerExtrasProps {
  account: WhatsAppAccount;
  chat: WhatsAppChat | undefined;
  chatId: string;
  text: string;
  onChangeText: (next: string) => void;
  connected: boolean;
  showPixBar: boolean;
  onShowPixBarChange: (open: boolean) => void;
  w: WhatsAppWords;
}

function artifactIcon(kind: Artifact["kind"]): IconName {
  switch (kind) {
    case "document":
      return "document";
    case "table":
    case "spreadsheet":
      return "spreadsheet";
    case "slides":
      return "slides";
    case "canvas":
      return "canvas";
    case "diagram":
      return "diagram";
    case "diff":
      return "code";
    case "html":
      return "page";
    default:
      return "file";
  }
}

/** Dialog to create, edit and delete workspace/account quick replies. */
function QuickRepliesDialog({
  accountId,
  replies,
  onClose,
  w,
}: {
  accountId: string;
  replies: WhatsAppQuickReply[];
  onClose: () => void;
  w: WhatsAppWords;
}) {
  const { org } = useOrg();
  const create = useCreateWhatsAppQuickReply(org.id);
  const update = useUpdateWhatsAppQuickReply(org.id);
  const remove = useDeleteWhatsAppQuickReply(org.id);
  const toast = useToast();
  const say = useWhatsAppError();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [shortcut, setShortcut] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");

  const resetForm = () => {
    setEditingId(null);
    setShortcut("");
    setTitle("");
    setBody("");
  };

  const startEdit = (reply: WhatsAppQuickReply) => {
    setEditingId(reply.id);
    setShortcut(reply.shortcut);
    setTitle(reply.title);
    setBody(reply.body);
  };

  const saving = create.isPending || update.isPending;
  const cleanShortcut = shortcut.trim().replace(/^\/+/, "");
  const canSave = cleanShortcut.length > 0 && body.trim().length > 0 && !saving;

  const submit = () => {
    if (!canSave) return;
    if (editingId) {
      update.mutate(
        { replyId: editingId, shortcut: cleanShortcut, title: title.trim() || cleanShortcut, body: body.trim() },
        {
          onSuccess: () => resetForm(),
          onError: (e) => toast.show(say(e), "error"),
        },
      );
    } else {
      create.mutate(
        { accountId, shortcut: cleanShortcut, title: title.trim() || cleanShortcut, body: body.trim() },
        {
          onSuccess: () => resetForm(),
          onError: (e) => toast.show(say(e), "error"),
        },
      );
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={w.extras.manageReplies}
      closeLabel={w.connectDialog.close}
      width={560}
    >
      <DialogBody>
        <div className="wa-qr-mgr">
          <FormStack className="wa-qr-mgr__form">
            <div className="wa-qr-mgr__row">
              <Field label={w.extras.shortcut}>
                <Input
                  value={shortcut}
                  placeholder={w.extras.shortcutPlaceholder}
                  onChange={(e) => setShortcut(e.target.value)}
                />
              </Field>
              <Field label={w.extras.title}>
                <Input
                  value={title}
                  placeholder={w.extras.titlePlaceholder}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </Field>
            </div>
            <Field label={w.extras.body} example={w.extras.bodyHint}>
              <Textarea
                rows={3}
                value={body}
                placeholder={w.extras.bodyPlaceholder}
                onChange={(e) => setBody(e.target.value)}
              />
            </Field>
            <div className="wa-qr-mgr__actions">
              {editingId && (
                <Button variant="ghost" size="sm" onClick={resetForm}>
                  {w.extras.cancel}
                </Button>
              )}
              <Button variant="primary" size="sm" loading={saving} disabled={!canSave} onClick={submit}>
                {editingId ? w.extras.save : w.extras.newReply}
              </Button>
            </div>
          </FormStack>

          <div className="wa-qr-mgr__list">
            {replies.length === 0 ? (
              <p className="wa-qr-mgr__empty">{w.extras.quickRepliesEmpty}</p>
            ) : (
              replies.map((reply) => (
                <div key={reply.id} className="wa-qr-mgr__item">
                  <div className="wa-qr-mgr__item-text">
                    <div className="wa-qr-mgr__item-head">
                      <code className="ac-inlinecode">/{reply.shortcut}</code>
                      <strong>{reply.title}</strong>
                    </div>
                    <p>{reply.body}</p>
                  </div>
                  <div className="wa-qr-mgr__item-btns">
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon="edit"
                      aria-label={w.extras.editReply}
                      onClick={() => startEdit(reply)}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon="trash"
                      aria-label={w.extras.deleteReply}
                      loading={remove.isPending && remove.variables === reply.id}
                      onClick={() =>
                        remove.mutate(reply.id, {
                          onSuccess: () => {
                            if (editingId === reply.id) resetForm();
                          },
                          onError: (e) => toast.show(say(e), "error"),
                        })
                      }
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="default" onClick={onClose}>
          {w.connectDialog.close}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** Dialog to pick an existing Drive file and confirm sharing it with this WhatsApp conversation. */
function DrivePickerDialog({
  accountId,
  accountLabel,
  chatId,
  recipient,
  onClose,
  w,
}: {
  accountId: string;
  accountLabel: string;
  chatId: string;
  recipient: string;
  onClose: () => void;
  w: WhatsAppWords;
}) {
  const { i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const say = useWhatsAppError();
  const [search, setSearch] = useState("");
  const filters = useMemo(() => (search.trim() ? { q: search.trim() } : {}), [search]);
  const drive = useArtifacts(org.id, filters, Boolean(api.artifacts?.page));
  const sendDrive = useSendWhatsAppDriveFile(org.id, accountId);
  const [selected, setSelected] = useState<Artifact | null>(null);
  const sendingNow = useRef(false);
  const [sending, setSending] = useState(false);

  const items = drive.artifacts ?? [];

  const confirm = async () => {
    if (!selected || sendingNow.current) return;
    sendingNow.current = true;
    setSending(true);
    try {
      await sendDrive.mutateAsync({ chatId, artifactId: selected.id });
      toast.show(w.extras.driveSent);
      onClose();
    } catch (e) {
      toast.show(say(e), "error");
      sendingNow.current = false;
      setSending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !sendingNow.current && onClose()}
      title={w.extras.driveTitle}
      description={selected ? w.extras.driveConfirm(selected.title, recipient, accountLabel) : undefined}
      closeLabel={w.connectDialog.close}
      width={480}
    >
      <DialogBody>
        <div className="wa-drive">
          <SearchInput
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={w.extras.driveSearch}
            aria-label={w.extras.driveSearch}
          />
          <div className="wa-drive-list">
            {drive.isPending ? (
              <span className="wa-side__wait" role="status">
                <Spinner />
              </span>
            ) : items.length === 0 ? (
              <p className="wa-drive__empty">{w.extras.driveEmpty}</p>
            ) : (
              items.map((file) => (
                <button
                  key={file.id}
                  type="button"
                  className="wa-drive-list__item"
                  disabled={sending}
                  aria-pressed={selected?.id === file.id}
                  onClick={() => setSelected(file)}
                >
                  <Icon name={artifactIcon(file.kind)} size={16} />
                  <span className="wa-drive-list__info">
                    <strong>{file.title}</strong>
                    <small>{clockAt(i18n.language, file.updatedAt)}</small>
                  </span>
                  {selected?.id === file.id && <Icon name="check" size={14} />}
                </button>
              ))
            )}
            {drive.hasNextPage && (
              <Button
                className="wa-side__more"
                variant="ghost"
                size="sm"
                loading={drive.isFetchingNextPage}
                onClick={() => void drive.fetchNextPage()}
              >
                {w.loadMoreChats}
              </Button>
            )}
          </div>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="default" disabled={sending} onClick={onClose}>
          {w.connectDialog.cancel}
        </Button>
        <Button variant="primary" icon="send" disabled={!selected || sending} loading={sending} onClick={confirm}>
          {w.composer.send}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** What the box's extras give the composer: lines for its menus and what those lines open over it. */
export interface ComposerExtrasParts {
  /** In the "+" menu, after attach and emoji: what adds something to the conversation. Null when there is none. */
  plusItems: ReactNode;
  /** The sparkle's menu, at the box's right: what an AI writes here. Null when there is none. */
  tool: ReactNode;
  /** Over the box: the quick replies ("/" opens them too), the Pix drawer, and the dialogs. */
  panels: ReactNode;
}

/**
 * What a WhatsApp conversation's box does beyond words and files: quick replies ("/" and their manager), a reply or a
 * follow-up drafted by an AI (never sent on its own), a Drive file, a Pix charge, and the words as an AI voice message.
 * Each one is a line of the box's own two menus, never a row of buttons over it: what adds something to the
 * conversation goes in "+", what an AI writes in the sparkle.
 */
export function useComposerExtras({
  account,
  chat,
  chatId,
  text,
  onChangeText,
  connected,
  showPixBar,
  onShowPixBarChange,
  w,
}: ComposerExtrasProps): ComposerExtrasParts {
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const say = useWhatsAppError();

  const canQuick = Boolean(api.whatsapp?.quickReplies);
  const canSuggest = Boolean(api.whatsapp?.suggestReply);
  const canDrive = Boolean(chat && api.whatsapp?.sendDriveFile && api.artifacts?.page);
  const canPix = Boolean(api.whatsapp?.sendPix);
  const canVoice = Boolean(api.whatsapp?.sendVoiceText && api.whatsapp?.voices);

  const quickReplies = useWhatsAppQuickReplies(org.id, account.id, connected && canQuick);
  const voices = useWhatsAppVoices(org.id, connected && canVoice);
  const suggest = useSuggestWhatsAppReply(org.id, account.id);
  const sendPix = useSendWhatsAppPix(org.id, account.id);
  const sendVoice = useSendWhatsAppVoiceText(org.id, account.id);

  const [quickOpen, setQuickOpen] = useState(false);
  const [manageQuickOpen, setManageQuickOpen] = useState(false);
  const [driveOpen, setDriveOpen] = useState(false);
  const [pixAmount, setPixAmount] = useState("");
  const [pixDesc, setPixDesc] = useState("");

  const slashTriggered = connected && canQuick && text.startsWith("/") && !text.includes("\n");
  const popoverOpen = slashTriggered || quickOpen;

  const replies = quickReplies.data?.replies ?? [];
  const filteredReplies = useMemo(() => {
    const q = slashTriggered ? text.slice(1).trim().toLowerCase() : "";
    if (!q) return replies;
    return replies.filter(
      (r) =>
        r.shortcut.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || r.body.toLowerCase().includes(q),
    );
  }, [replies, slashTriggered, text]);

  const pickQuickReply = (reply: WhatsAppQuickReply) => {
    const filled = fillQuickReply(reply.body, chat);
    // A shortcut typed is replaced by its reply; picked from the button, it joins what is already written.
    onChangeText(slashTriggered || !text.trim() ? filled : `${text.trimEnd()}\n${filled}`);
    setQuickOpen(false);
  };

  const runSuggest = (kind: "reply" | "followup") =>
    suggest.mutate(
      { chatId, kind },
      {
        onSuccess: (res) => {
          if (res.text) onChangeText(res.text);
        },
        onError: (e) => toast.show(say(e), "error"),
      },
    );

  const handleSendPix = () => {
    // Enter pressed twice must not charge twice.
    if (sendPix.isPending) return;
    const parsed = parsePixAmount(pixAmount);
    if (parsed === null) {
      toast.show(w.extras.pixBadAmount, "error");
      return;
    }
    sendPix.mutate(
      { chatId, amount: parsed, description: pixDesc.trim() || undefined },
      {
        onSuccess: () => {
          setPixAmount("");
          setPixDesc("");
          onShowPixBarChange(false);
          toast.show(w.extras.pixSent);
        },
        onError: (e) => toast.show(say(e), "error"),
      },
    );
  };

  const handleSendVoice = () => {
    const trimmed = text.trim();
    if (!trimmed || sendVoice.isPending) return;
    sendVoice.mutate(
      { chatId, text: trimmed, voice: account.agentStyle?.voice ?? null },
      {
        onSuccess: () => {
          onChangeText("");
          toast.show(w.extras.voiceSent);
        },
        onError: (e) => toast.show(say(e), "error"),
      },
    );
  };

  // The words as a voice message: only with words to say and a server whose voices are on.
  const voiceAvailable = canVoice && Boolean(voices.data?.on) && text.trim().length > 0;
  const pixConfigured = Boolean(account.pixConfig?.key);

  const plusItems =
    canQuick || canDrive || canPix ? (
      <>
        {canQuick && (
          <MenuItem icon="bolt" onSelect={() => setQuickOpen(true)}>
            {w.extras.quickReplies}
          </MenuItem>
        )}
        {canDrive && (
          <MenuItem icon="drive" onSelect={() => setDriveOpen(true)}>
            {w.extras.drivePlus}
          </MenuItem>
        )}
        {canPix && (
          <MenuItem icon="coin" onSelect={() => onShowPixBarChange(true)}>
            {w.extras.pixPlus}
          </MenuItem>
        )}
      </>
    ) : null;

  const tool =
    connected && (canSuggest || voiceAvailable) ? (
      <Menu
        side="top"
        align="end"
        label={w.extras.aiMenu}
        trigger={
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="sparkle"
            aria-label={w.extras.aiMenu}
            title={w.extras.aiMenu}
            loading={suggest.isPending || sendVoice.isPending}
          />
        }
      >
        {canSuggest && (
          <>
            <MenuItem icon="sparkle" onSelect={() => runSuggest("reply")}>
              {w.extras.suggest}
            </MenuItem>
            <MenuItem icon="clock" onSelect={() => runSuggest("followup")}>
              {w.extras.followup}
            </MenuItem>
          </>
        )}
        {voiceAvailable && (
          <MenuItem icon="waveform" onSelect={handleSendVoice}>
            {w.extras.voiceSend}
          </MenuItem>
        )}
      </Menu>
    ) : null;

  const pixOpen = showPixBar && canPix;
  const panels = (
    <>
      {(popoverOpen || pixOpen) && (
        <div className="wa-conv__extras">
          {popoverOpen && (
            <section className="wa-quick-pop" aria-label={w.extras.quickReplies}>
              <div className="wa-quick-pop__list">
                {quickReplies.isPending ? (
                  <span className="wa-quick-pop__wait" role="status">
                    <Spinner size={16} />
                  </span>
                ) : filteredReplies.length === 0 ? (
                  <p className="wa-quick-pop__empty">{w.extras.quickRepliesEmpty}</p>
                ) : (
                  filteredReplies.map((reply) => (
                    <button
                      key={reply.id}
                      type="button"
                      className="wa-quick-pop__item"
                      onClick={() => pickQuickReply(reply)}
                    >
                      <span className="wa-quick-pop__head">
                        <code className="ac-inlinecode">/{reply.shortcut}</code>
                        <strong>{reply.title}</strong>
                      </span>
                      <span className="wa-quick-pop__body">{reply.body}</span>
                    </button>
                  ))
                )}
              </div>
              <div className="wa-quick-pop__foot">
                <Button
                  variant="link"
                  onClick={() => {
                    setQuickOpen(false);
                    setManageQuickOpen(true);
                  }}
                >
                  {w.extras.manageReplies}
                </Button>
                {quickOpen && !slashTriggered && (
                  <Button
                    variant="ghost"
                    size="sm"
                    iconOnly
                    icon="close"
                    aria-label={w.connectDialog.close}
                    onClick={() => setQuickOpen(false)}
                  />
                )}
              </div>
            </section>
          )}

          {pixOpen && (
            <section className="wa-pix-drawer" aria-label={w.extras.pix}>
              <div className="wa-pix-drawer__head">
                <span className="wa-pix-drawer__title">
                  <Icon name="coin" size={16} />
                  <strong>{w.extras.pix}</strong>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon="close"
                  aria-label={w.connectDialog.close}
                  onClick={() => onShowPixBarChange(false)}
                />
              </div>
              {!pixConfigured && <p className="wa-pix-drawer__warn">{w.extras.pixUnconfigured}</p>}
              <div className="wa-pix-drawer__fields">
                <Input
                  className="wa-pix-drawer__amount"
                  inputMode="decimal"
                  value={pixAmount}
                  placeholder={w.extras.pixAmountPlaceholder}
                  aria-label={w.extras.pixAmount}
                  onChange={(e) => setPixAmount(e.target.value)}
                />
                <Input
                  className="wa-pix-drawer__desc"
                  value={pixDesc}
                  maxLength={200}
                  placeholder={w.extras.pixDescPlaceholder}
                  aria-label={w.extras.pixDesc}
                  onChange={(e) => setPixDesc(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && connected && pixConfigured) {
                      e.preventDefault();
                      handleSendPix();
                    }
                  }}
                />
                <Button
                  variant="primary"
                  icon="send"
                  loading={sendPix.isPending}
                  disabled={!connected || !pixConfigured}
                  onClick={handleSendPix}
                >
                  {w.extras.pixSend}
                </Button>
              </div>
            </section>
          )}
        </div>
      )}
      {manageQuickOpen && (
        <QuickRepliesDialog accountId={account.id} replies={replies} onClose={() => setManageQuickOpen(false)} w={w} />
      )}
      {driveOpen && chat && (
        <DrivePickerDialog
          key={`${org.id}:${account.id}:${chatId}`}
          accountId={account.id}
          accountLabel={[account.label, showPhone(account.phone)].filter(Boolean).join(" · ")}
          chatId={chatId}
          recipient={
            [chat.name, showPhone(chat.phone)].filter(Boolean).join(" · ") || (chat.group ? w.group : w.unknown)
          }
          onClose={() => setDriveOpen(false)}
          w={w}
        />
      )}
    </>
  );

  return { plusItems, tool, panels };
}
