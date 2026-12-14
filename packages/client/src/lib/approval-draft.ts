import { useSyncExternalStore } from "react";
import type { Approval, ApprovalDraft, ApprovalDraftEdits } from "../api/types";

/**
 * An outbound message edited before approving it (docs/adr/doug-0131-editable-approval-drafts.md). The server says
 * what can change (`Approval.editableDraft`); this keeps what the person is typing, by request, so every place that
 * approves it (its card, the dialog over it, "Aprovar tudo") sends the words on screen, and checks them as the server
 * will. Kept in memory only: it goes with the page.
 */

/** The fields as typed: `bcc` is the addresses in one line. */
export interface DraftValues {
  from: string;
  subject: string;
  body: string;
  bcc: string;
}

export type DraftProblem =
  | "body_required"
  | "body_long"
  | "subject_required"
  | "subject_long"
  | "bcc_invalid"
  | "bcc_many";

export interface DraftEntry {
  editable: ApprovalDraft;
  values: DraftValues;
  /** "Salvar": the fields closed, the words kept to go with the approval. */
  saved?: boolean;
}

/** What may be edited of a request by the one reading it: only while it waits on them. */
export const editableOf = (a: Pick<Approval, "status" | "canDecide" | "editableDraft">): ApprovalDraft | null =>
  a.status === "pending" && a.canDecide ? (a.editableDraft ?? null) : null;

export const draftValues = (editable: ApprovalDraft): DraftValues => ({
  from: editable.from?.value ?? "",
  subject: editable.subject?.value ?? "",
  body: editable.body.value,
  bcc: editable.bcc?.value.join(", ") ?? "",
});

export const draftAddresses = (text: string) => [
  ...new Set(
    text
      .split(/[,;\n]+/)
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean),
  ),
];

const lines = (v: string) => v.replace(/\r\n?/g, "\n");
/** The server's own rule for an address (`mail/text.ts`). */
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
export const isDraftAddress = (address: string) => EMAIL.test(address);

/** Only the fields that changed, as `approve` takes them; undefined: nothing did. */
export function draftEdits(editable: ApprovalDraft, values: DraftValues): ApprovalDraftEdits | undefined {
  const out: ApprovalDraftEdits = {};
  if (editable.from && values.from !== editable.from.value) out.from = values.from;
  if (editable.subject && values.subject !== editable.subject.value) out.subject = values.subject;
  if (lines(values.body) !== lines(editable.body.value)) out.body = lines(values.body);
  if (editable.bcc) {
    const bcc = draftAddresses(values.bcc);
    if (bcc.join("\n") !== editable.bcc.value.join("\n")) out.bcc = bcc;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** What the server would refuse, by field. An untouched field is never a problem. */
export function draftProblems(editable: ApprovalDraft, values: DraftValues) {
  const changed = draftEdits(editable, values) ?? {};
  const out: { subject?: DraftProblem; body?: DraftProblem; bcc?: DraftProblem } = {};
  if (changed.body !== undefined) {
    if (editable.body.required && !changed.body.trim()) out.body = "body_required";
    else if (changed.body.length > editable.body.maxLength) out.body = "body_long";
  }
  if (changed.subject !== undefined && editable.subject) {
    if (editable.subject.required && !changed.subject.trim()) out.subject = "subject_required";
    else if (changed.subject.length > editable.subject.maxLength) out.subject = "subject_long";
  }
  if (changed.bcc && editable.bcc) {
    if (changed.bcc.length > editable.bcc.max) out.bcc = "bcc_many";
    else if (changed.bcc.some((a) => !isDraftAddress(a))) out.bcc = "bcc_invalid";
  }
  return out;
}

// ── What is being edited ───────────────────────────────────────────────────────

const entries = new Map<string, DraftEntry>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const approvalDrafts = {
  get: (id: string) => entries.get(id),
  /** "Editar": the fields open with the request's own words (what was already typed, or saved, stays). */
  open(id: string, editable: ApprovalDraft) {
    const entry = entries.get(id);
    if (entry && !entry.saved) return;
    entries.set(id, entry ? { ...entry, saved: false } : { editable, values: draftValues(editable) });
    changed();
  },
  /** "Salvar": the fields close and what was typed waits for the approval; nothing changed, nothing is kept. */
  save(id: string) {
    const entry = entries.get(id);
    if (!entry) return;
    if (draftEdits(entry.editable, entry.values) === undefined) entries.delete(id);
    else entries.set(id, { ...entry, saved: true });
    changed();
  },
  set(id: string, patch: Partial<DraftValues>) {
    const entry = entries.get(id);
    if (!entry) return;
    entries.set(id, { ...entry, values: { ...entry.values, ...patch } });
    changed();
  },
  /** "Cancelar edição", or the request was decided. */
  discard(id: string) {
    if (entries.delete(id)) changed();
  },
  clear() {
    if (entries.size === 0) return;
    entries.clear();
    changed();
  },
};

/** The edits waiting to go with this request's approval; undefined: it goes as asked. */
export function pendingDraftEdits(id: string) {
  const entry = entries.get(id);
  return entry ? draftEdits(entry.editable, entry.values) : undefined;
}

/** Whether what is typed for this request can't be sent. */
export function draftBlocked(id: string) {
  const entry = entries.get(id);
  return entry ? Object.keys(draftProblems(entry.editable, entry.values)).length > 0 : false;
}

/** What is being typed for one request; undefined while it isn't being edited. */
export const useApprovalDraft = (id: string) =>
  useSyncExternalStore(
    subscribe,
    () => entries.get(id),
    () => undefined,
  );

/** Of these requests, how many carry edits and how many can't be sent as typed: for a card's buttons over several. */
export function useApprovalDraftsState(ids: readonly string[]) {
  const key = useSyncExternalStore(
    subscribe,
    () => `${ids.filter((id) => pendingDraftEdits(id)).length}:${ids.filter(draftBlocked).length}`,
    () => "0:0",
  );
  const [edited = 0, blocked = 0] = key.split(":").map(Number);
  return { edited, blocked };
}
