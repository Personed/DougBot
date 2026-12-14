import {
  cardOf,
  checklistCount,
  type KanbanAuthor,
  type KanbanBoard,
  type KanbanCard,
  type KanbanCardLink,
  type KanbanCardPatch,
  type KanbanFieldDef,
  useCrmCompanies,
  useCrmContacts,
  useDeleteKanbanCard,
  useKanbanCardActivity,
  useKanbanComment,
  useRemoveKanbanComment,
  useUpdateKanbanCard,
} from "@talos/client";
import { clockAt, formatFullDate, relativeTime } from "@talos/client/lib/format";
import {
  Button,
  Checkbox,
  Chip,
  DatePicker,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  Meter,
  Popover,
  Select,
  Textarea,
  useUnsavedInDialog,
} from "@talos/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useNow } from "@/hooks/useNow";
import {
  DeleteCardDialog,
  KanbanFace,
  KanbanLabelChip,
  sameWho,
  useCopyKanbanLink,
  useKanbanFailed,
  useKanbanPeople,
} from "./parts";

/**
 * A card opened (docs/adr/doug-0050-boards.md, doug-0088): standard properties, typed custom fields,
 * CRM contact/company links, external URLs, archive/restore, comments, and immutable card activity log.
 */
export function KanbanCardDialog({
  board,
  cardId,
  onClose,
}: {
  board: KanbanBoard;
  /** The card open; null: none. */
  cardId: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const failed = useKanbanFailed();
  const copyLink = useCopyKanbanLink();
  const update = useUpdateKanbanCard(org.id, board.id);
  const remove = useDeleteKanbanCard(org.id, board.id);
  const [deleting, setDeleting] = useState(false);
  const card = cardId ? (cardOf(board, cardId) ?? null) : null;
  return (
    <Dialog
      open={card !== null}
      onOpenChange={(o) => !o && onClose()}
      title={card?.title ?? ""}
      closeLabel={t("common.close")}
      width={920}
      className="portal-detail kb-detail"
      leading={card ? <TitleHead key={card.id} board={board} card={card} /> : undefined}
      actions={
        card && (
          <>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon={card.archivedAt ? "unarchive" : "archiveBox"}
              aria-label={card.archivedAt ? t("kanban.detail.restore") : t("kanban.detail.archive")}
              title={card.archivedAt ? t("kanban.detail.restore") : t("kanban.detail.archive")}
              onClick={() => update.mutate({ cardId: card.id, archived: !card.archivedAt }, { onError: failed })}
            />
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="link"
              aria-label={t("kanban.card.copyLink")}
              title={t("kanban.card.copyLink")}
              onClick={() => copyLink(card)}
            />
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="trash"
              aria-label={t("kanban.card.delete")}
              title={t("kanban.card.delete")}
              onClick={() => setDeleting(true)}
            />
          </>
        )
      }
    >
      <DeleteCardDialog
        card={deleting ? card : null}
        onClose={() => setDeleting(false)}
        onDelete={(gone) => {
          onClose();
          remove.mutate(gone.id, { onError: failed });
        }}
      />
      {card && <Detail key={card.id} board={board} card={card} />}
    </Dialog>
  );
}

function usePatch(board: KanbanBoard, card: KanbanCard) {
  const { org } = useOrg();
  const failed = useKanbanFailed();
  const update = useUpdateKanbanCard(org.id, board.id);
  return (patch: KanbanCardPatch) => update.mutate({ cardId: card.id, ...patch }, { onError: failed });
}

function TitleHead({ board, card }: { board: KanbanBoard; card: KanbanCard }) {
  const { t } = useTranslation();
  const patch = usePatch(board, card);
  const [title, setTitle] = useState(card.title);
  useUnsavedInDialog(title.trim() !== card.title);
  return (
    <span className="portal-detail__head">
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon={card.done ? "stageDone" : "stageTodo"}
        className="portal-detail__done"
        aria-pressed={card.done}
        aria-label={t("kanban.card.done")}
        title={card.done ? t("kanban.card.markOpen") : t("kanban.card.markDone")}
        onClick={() => patch({ done: !card.done })}
      />
      <Input
        className="portal-detail__title"
        aria-label={t("kanban.card.title")}
        value={title}
        maxLength={200}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={() => {
          const next = title.trim();
          if (next && next !== card.title) patch({ title: next });
          else setTitle(card.title);
        }}
      />
      {card.archivedAt && <Chip icon="archiveBox">{t("kanban.detail.archivedBadge")}</Chip>}
    </span>
  );
}

const newItemId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().slice(0, 12)
    : Math.random().toString(36).slice(2, 14);

function Detail({ board, card }: { board: KanbanBoard; card: KanbanCard }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const patch = usePatch(board, card);
  const people = useKanbanPeople();
  const contactsQuery = useCrmContacts(org.id, { limit: 100 });
  const companiesQuery = useCrmCompanies(org.id, { limit: 100 });
  const [description, setDescription] = useState(card.description);
  const [check, setCheck] = useState("");
  const [newUrl, setNewUrl] = useState("");
  useUnsavedInDialog(description !== card.description || check.trim() !== "" || newUrl.trim() !== "");
  const checklist = card.checklist.map((c) => ({ id: c.id, text: c.text, done: c.done }));
  const addCheckItem = () => {
    if (!check.trim()) return;
    patch({ checklist: [...checklist, { id: newItemId(), text: check.trim(), done: false }] });
    setCheck("");
  };
  const lists = [...board.lists].sort((a, b) => a.position - b.position);
  const list = lists.find((l) => l.id === card.listId);
  const siblings = list ? [...list.cards].sort((a, b) => a.position - b.position) : [];
  const place = Math.max(
    0,
    siblings.findIndex((c) => c.id === card.id),
  );
  const checks = checklistCount(card);
  const toggle = <T,>(items: readonly T[], item: T, on: boolean, same: (a: T, b: T) => boolean) =>
    on ? [...items.filter((x) => !same(x, item)), item] : items.filter((x) => !same(x, item));
  const dateLabels = {
    previousMonth: t("common.previousMonth"),
    nextMonth: t("common.nextMonth"),
    choose: t("common.chooseDate"),
    clear: t("kanban.detail.noDue"),
  };
  const contacts = contactsQuery.data?.contacts ?? [];
  const companies = companiesQuery.data?.companies ?? [];
  const customFields = board.fields ?? [];
  const links = card.links ?? [];

  const setCustomValue = (fieldId: string, val: string | number | boolean | string[] | null) => {
    patch({ values: { [fieldId]: val } });
  };

  return (
    <DialogBody className="portal-detail__body kb-detail__body">
      <div className="portal-detail__top">
        <div className="kb-detail__props">
          <Field label={t("kanban.detail.list")}>
            <Select
              size="sm"
              value={card.listId}
              onValueChange={(listId) => listId !== card.listId && patch({ listId })}
              options={lists.map((l) => ({ value: l.id, label: l.name }))}
            />
          </Field>
          <Field label={t("kanban.detail.position")}>
            <Select
              size="sm"
              value={String(place)}
              onValueChange={(v) => Number(v) !== place && patch({ listId: card.listId, position: Number(v) })}
              options={siblings.map((_, i) => ({
                value: String(i),
                label: t("kanban.detail.positionOf", { position: i + 1 }),
              }))}
            />
          </Field>
          <Field label={t("kanban.detail.due")}>
            <DatePicker
              size="sm"
              value={card.due}
              short
              onChange={(due) => patch({ due })}
              onClear={() => patch({ due: null })}
              locale={i18n.language}
              labels={dateLabels}
            />
          </Field>
          <Field label={t("kanban.detail.contact")}>
            <Select
              size="sm"
              aria-label={t("kanban.detail.contact")}
              value={card.contactId ?? ""}
              onValueChange={(v) => patch({ contactId: v || null })}
              options={[
                { value: "", label: t("kanban.detail.noContact") },
                ...contacts.map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
          </Field>
          <Field label={t("kanban.detail.company")}>
            <Select
              size="sm"
              aria-label={t("kanban.detail.company")}
              value={card.companyId ?? ""}
              onValueChange={(v) => patch({ companyId: v || null })}
              options={[
                { value: "", label: t("kanban.detail.noCompany") },
                ...companies.map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
          </Field>
        </div>

        {customFields.length > 0 && (
          <Group label={t("kanban.detail.customFields")}>
            <div className="kb-detail__props">
              {customFields.map((f) => (
                <CustomFieldControl
                  key={f.id}
                  field={f}
                  value={card.values?.[f.id] ?? null}
                  locale={i18n.language}
                  contacts={contacts}
                  onCommit={(val) => setCustomValue(f.id, val)}
                />
              ))}
            </div>
          </Group>
        )}

        <Field label={t("kanban.detail.description")}>
          <Textarea
            value={description}
            rows={4}
            maxLength={10000}
            placeholder={t("kanban.detail.descriptionPlaceholder")}
            onChange={(e) => setDescription(e.target.value)}
            onBlur={() => description !== card.description && patch({ description })}
          />
        </Field>
      </div>
      <div className="portal-detail__main">
        <div className="portal-detail__stack">
          <div className="portal-detail__pair">
            <Group label={t("kanban.detail.labels")}>
              <span className="portal-detail__chips">
                {card.labels.flatMap((id) => {
                  const label = board.labels.find((l) => l.id === id);
                  return label ? <KanbanLabelChip key={id} label={label} /> : [];
                })}
                {board.labels.length === 0 ? (
                  <span className="small muted">{t("kanban.detail.noLabels")}</span>
                ) : (
                  <Popover
                    side="bottom"
                    label={t("kanban.detail.labels")}
                    className="portal-detail__pick"
                    trigger={
                      <Button
                        size="sm"
                        iconOnly
                        icon="plus"
                        aria-label={t("kanban.detail.labels")}
                        title={t("kanban.detail.labels")}
                      />
                    }
                  >
                    <ul className="portal-detail__options">
                      {board.labels.map((label) => {
                        const boxId = `kb-label-${card.id}-${label.id}`;
                        return (
                          <li key={label.id}>
                            <Checkbox
                              id={boxId}
                              checked={card.labels.includes(label.id)}
                              onCheckedChange={(on) =>
                                patch({ labels: toggle(card.labels, label.id, on === true, (a, b) => a === b) })
                              }
                            />
                            <label htmlFor={boxId}>
                              <KanbanLabelChip label={label} />
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </Popover>
                )}
              </span>
            </Group>
            <Group label={t("kanban.detail.members")}>
              <span className="portal-detail__chips">
                {people.known(card.members).map((w) => (
                  <span key={`${w.type}:${w.id}`} className="portal-detail__person">
                    <KanbanFace who={w} size="xs" />
                    {w.name}
                  </span>
                ))}
                <Popover
                  side="bottom"
                  label={t("kanban.detail.chooseMembers")}
                  className="portal-detail__pick"
                  trigger={
                    <Button
                      size="sm"
                      iconOnly
                      icon="personAdd"
                      aria-label={t("kanban.detail.chooseMembers")}
                      title={t("kanban.detail.chooseMembers")}
                    />
                  }
                >
                  <ul className="portal-detail__options">
                    {people.choices(card.members).map((w) => {
                      const boxId = `kb-member-${card.id}-${w.type}-${w.id}`;
                      const who: KanbanAuthor = { type: w.type, id: w.id };
                      return (
                        <li key={`${w.type}:${w.id}`}>
                          <Checkbox
                            id={boxId}
                            checked={card.members.some((m) => sameWho(m, who))}
                            onCheckedChange={(on) =>
                              patch({ members: toggle(card.members, who, on === true, sameWho) })
                            }
                          />
                          <label htmlFor={boxId} className="portal-detail__person">
                            <KanbanFace who={w} size="xs" />
                            {w.name}
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </Popover>
              </span>
            </Group>
          </div>
          <Group label={t("kanban.detail.checklist")} aside={checks ? `${checks.done}/${checks.total}` : undefined}>
            {checks && <Meter value={checks.done} max={checks.total} label={t("kanban.card.checks", checks)} />}
            <ul className="portal-detail__checks kb-checks">
              {card.checklist.map((c) => {
                const boxId = `kb-check-${card.id}-${c.id}`;
                return (
                  <li key={c.id} data-done={c.done || undefined}>
                    <Checkbox
                      id={boxId}
                      checked={c.done}
                      aria-label={c.text}
                      onCheckedChange={(done) =>
                        patch({ checklist: checklist.map((x) => (x.id === c.id ? { ...x, done: done === true } : x)) })
                      }
                    />
                    <Input
                      key={c.text}
                      className="kb-checks__text"
                      aria-label={t("kanban.detail.checkText")}
                      defaultValue={c.text}
                      maxLength={300}
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                      onBlur={(e) => {
                        const next = e.currentTarget.value.trim();
                        if (!next) e.currentTarget.value = c.text;
                        else if (next !== c.text)
                          patch({ checklist: checklist.map((x) => (x.id === c.id ? { ...x, text: next } : x)) });
                      }}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="close"
                      aria-label={t("kanban.detail.removeCheck", { text: c.text })}
                      onClick={() => patch({ checklist: checklist.filter((x) => x.id !== c.id) })}
                    />
                  </li>
                );
              })}
            </ul>
            <form
              className="kb-checkadd"
              onSubmit={(e) => {
                e.preventDefault();
                addCheckItem();
              }}
            >
              <Input
                aria-label={t("kanban.detail.addCheck")}
                placeholder={t("kanban.detail.addCheck")}
                value={check}
                maxLength={300}
                onChange={(e) => setCheck(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !check.trim()) return;
                  e.preventDefault();
                  addCheckItem();
                }}
              />
              <Button type="submit" disabled={!check.trim()}>
                {t("kanban.labels.add")}
              </Button>
            </form>
          </Group>

          <Group label={t("kanban.detail.links")}>
            {links.length > 0 && (
              <ul className="kb-links">
                {links.map((lk) => (
                  <li key={`${lk.kind}:${lk.id}`} className="kb-links__row">
                    <span className="small muted">{lk.kind}</span>
                    {lk.kind === "url" ? (
                      <a href={lk.id} target="_blank" rel="noopener noreferrer" className="ac-link">
                        {lk.label || lk.id}
                      </a>
                    ) : (
                      <span>{lk.label || lk.id}</span>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      icon="close"
                      aria-label={t("common.remove")}
                      onClick={() => patch({ links: links.filter((x) => !(x.kind === lk.kind && x.id === lk.id)) })}
                    />
                  </li>
                ))}
              </ul>
            )}
            <form
              className="kb-links__add"
              onSubmit={(e) => {
                e.preventDefault();
                const url = newUrl.trim();
                if (!url) return;
                const next: KanbanCardLink = { kind: "url", id: url };
                patch({ links: [...links, next] });
                setNewUrl("");
              }}
            >
              <Input
                value={newUrl}
                placeholder={t("kanban.detail.linkUrlPlaceholder")}
                aria-label={t("kanban.detail.addLink")}
                onChange={(e) => setNewUrl(e.target.value)}
              />
              <Button type="submit" size="sm" disabled={!newUrl.trim()}>
                {t("kanban.detail.addLink")}
              </Button>
            </form>
          </Group>
        </div>
      </div>
      <Comments board={board} card={card} />
    </DialogBody>
  );
}

function CustomFieldControl({
  field,
  value,
  locale,
  contacts,
  onCommit,
}: {
  field: KanbanFieldDef;
  value: string | number | boolean | string[] | null;
  locale: string;
  contacts: readonly { id: string; name: string }[];
  onCommit: (next: string | number | boolean | string[] | null) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const [draft, setDraft] = useState<string>(value === null ? "" : String(value));

  if (field.type === "checkbox") {
    const checkId = `kb-field-${field.id}`;
    return (
      <Field label={field.name}>
        <label htmlFor={checkId} className="kb-fields__check">
          <Checkbox id={checkId} checked={value === true} onCheckedChange={(on) => onCommit(on === true)} />
          <span>{field.name}</span>
        </label>
      </Field>
    );
  }
  if (field.type === "select") {
    return (
      <Field label={field.name}>
        <Select
          size="sm"
          aria-label={field.name}
          value={typeof value === "string" ? value : ""}
          onValueChange={(v) => onCommit(v || null)}
          options={[{ value: "", label: "—" }, ...(field.options ?? []).map((o) => ({ value: o.id, label: o.label }))]}
        />
      </Field>
    );
  }
  if (field.type === "multi_select") {
    const selected = Array.isArray(value) ? value : [];
    const selectedLabels = (field.options ?? [])
      .filter((o) => selected.includes(o.id))
      .map((o) => o.label)
      .join(", ");
    return (
      <Field label={field.name}>
        <Popover
          side="bottom"
          label={field.name}
          trigger={
            <Button size="sm" variant="default">
              {selectedLabels || "—"}
            </Button>
          }
        >
          <ul className="portal-detail__options">
            {(field.options ?? []).map((opt) => (
              <li key={opt.id}>
                <Checkbox
                  checked={selected.includes(opt.id)}
                  onCheckedChange={(on) =>
                    onCommit(on === true ? [...selected, opt.id] : selected.filter((x) => x !== opt.id))
                  }
                />
                <span>{opt.label}</span>
              </li>
            ))}
          </ul>
        </Popover>
      </Field>
    );
  }
  if (field.type === "date") {
    return (
      <Field label={field.name}>
        <DatePicker
          size="sm"
          value={typeof value === "string" ? value : null}
          short
          locale={locale}
          labels={{
            previousMonth: t("common.previousMonth"),
            nextMonth: t("common.nextMonth"),
            choose: t("common.chooseDate"),
            clear: "—",
          }}
          onChange={(d) => onCommit(d)}
          onClear={() => onCommit(null)}
        />
      </Field>
    );
  }
  if (field.type === "person") {
    return (
      <Field label={field.name}>
        <Select
          size="sm"
          aria-label={field.name}
          value={typeof value === "string" ? value : ""}
          onValueChange={(v) => onCommit(v || null)}
          options={[{ value: "", label: "—" }, ...dir.members.map((m) => ({ value: m.userId, label: m.name }))]}
        />
      </Field>
    );
  }
  if (field.type === "contact") {
    return (
      <Field label={field.name}>
        <Select
          size="sm"
          aria-label={field.name}
          value={typeof value === "string" ? value : ""}
          onValueChange={(v) => onCommit(v || null)}
          options={[{ value: "", label: "—" }, ...contacts.map((c) => ({ value: c.id, label: c.name }))]}
        />
      </Field>
    );
  }
  if (field.type === "currency" || field.type === "number") {
    return (
      <Field label={field.type === "currency" && field.currency ? `${field.name} (${field.currency})` : field.name}>
        <Input
          type="number"
          step="any"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            const clean = draft.trim();
            if (!clean) {
              if (value !== null) onCommit(null);
              return;
            }
            const num = Number(clean);
            if (Number.isFinite(num) && num !== value) onCommit(num);
          }}
        />
      </Field>
    );
  }
  if (field.type === "datetime") {
    const localVal = typeof value === "string" ? value.slice(0, 16) : "";
    return (
      <Field label={field.name}>
        <Input
          type="datetime-local"
          defaultValue={localVal}
          onBlur={(e) => {
            const raw = e.currentTarget.value.trim();
            if (!raw) onCommit(null);
            else {
              const iso = new Date(raw).toISOString();
              if (!Number.isNaN(Date.parse(iso))) onCommit(iso);
            }
          }}
        />
      </Field>
    );
  }
  return (
    <Field label={field.name}>
      <Input
        type={field.type === "email" ? "email" : field.type === "url" ? "url" : field.type === "phone" ? "tel" : "text"}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const clean = draft.trim();
          const prev = typeof value === "string" ? value : "";
          if (clean !== prev) onCommit(clean || null);
        }}
      />
    </Field>
  );
}

function Group({ label, aside, children }: { label: string; aside?: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset brings the browser's own frame and legend placement
    <div className="portal-detail__group" role="group" aria-label={label}>
      <span className="ac-field__label-row">
        <span className="ac-field__label">{label}</span>
        {aside && <span className="small muted tabular">{aside}</span>}
      </span>
      {children}
    </div>
  );
}

function Comments({ board, card }: { board: KanbanBoard; card: KanbanCard }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const failed = useKanbanFailed();
  const people = useKanbanPeople();
  const add = useKanbanComment(org.id, board.id);
  const remove = useRemoveKanbanComment(org.id, board.id);
  const activity = useKanbanCardActivity(org.id, card.id);
  const now = useNow(60_000);
  const [text, setText] = useState("");
  const [deletingComment, setDeletingComment] = useState<string | null>(null);
  useUnsavedInDialog(text.trim() !== "");
  const send = () => {
    if (!text.trim()) return;
    add.mutate({ cardId: card.id, text: text.trim() }, { onSuccess: () => setText(""), onError: failed });
  };
  return (
    <section className="portal-detail__side" aria-label={t("kanban.detail.comments")}>
      <h3 className="ac-field__label">{t("kanban.detail.comments")}</h3>
      <form
        className="portal-detail__say"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <Textarea
          aria-label={t("kanban.detail.writeComment")}
          placeholder={t("kanban.detail.writeComment")}
          value={text}
          rows={2}
          maxLength={5000}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
          }}
        />
        <Button type="submit" size="sm" disabled={!text.trim()} loading={add.isPending}>
          {t("kanban.detail.comment")}
        </Button>
      </form>
      {card.comments.length === 0 && <p className="small muted">{t("kanban.detail.noComments")}</p>}
      <ul className="portal-detail__comments">
        {[...card.comments]
          .sort((a, b) => b.at - a.at)
          .map((c) => {
            const who = { ...c.by, name: people.nameOf(c.by) };
            const iso = new Date(c.at).toISOString();
            return (
              <li key={c.id} className="portal-comment">
                <KanbanFace who={who} size="sm" />
                <div className="portal-comment__body">
                  <span className="portal-comment__head">
                    <b>{who.name}</b>
                    <time className="small muted" dateTime={iso} title={formatFullDate(i18n.language, iso)}>
                      {relativeTime(t, i18n.language, iso, new Date(now))}
                    </time>
                    {c.by.type === "person" && c.by.id === me.user.id && (
                      <Button
                        size="sm"
                        variant="ghost"
                        iconOnly
                        icon="trash"
                        aria-label={t("kanban.detail.deleteComment")}
                        title={t("kanban.detail.deleteComment")}
                        onClick={() => setDeletingComment(c.id)}
                      />
                    )}
                  </span>
                  <p className="portal-comment__text">{c.text}</p>
                </div>
              </li>
            );
          })}
      </ul>
      <Dialog
        open={deletingComment !== null}
        onOpenChange={(o) => !o && !remove.isPending && setDeletingComment(null)}
        title={t("kanban.detail.deleteComment")}
        closeLabel={t("common.close")}
        width={420}
      >
        <DialogFooter>
          <Button disabled={remove.isPending} onClick={() => setDeletingComment(null)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() => {
              if (!deletingComment) return;
              remove.mutate(
                { cardId: card.id, commentId: deletingComment },
                { onSuccess: () => setDeletingComment(null), onError: failed },
              );
            }}
          >
            {t("kanban.detail.deleteComment")}
          </Button>
        </DialogFooter>
      </Dialog>
      <div className="kb-activity">
        <h3 className="ac-field__label">{t("kanban.detail.activity")}</h3>
        {(activity.data?.items.length ?? 0) === 0 ? (
          <p className="small muted">{t("kanban.detail.noActivity")}</p>
        ) : (
          <ul className="kb-activity__list">
            {activity.data?.items.map((item) => {
              const whoName =
                item.actorType === "system"
                  ? t("kanban.detail.someone")
                  : people.nameOf({ type: item.actorType, id: item.actorId });
              const actLabel = t(`kanban.activityKind.${item.kind}`, { defaultValue: item.kind });
              return (
                <li key={item.id} className="small">
                  <b>{whoName}</b> {actLabel} · <span className="muted">{clockAt(i18n.language, item.createdAt)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
