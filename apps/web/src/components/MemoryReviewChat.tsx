import {
  type MemoryReviewChangeMeta,
  type Message,
  type SkillEventMeta,
  type SkillSuggestionMeta,
  useDismissSkillSuggestion,
  useSaveSkillSuggestion,
} from "@talos/client";
import { Button, Chip, Icon } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { inPlaceClick } from "@/lib/navigate";
import { useToast } from "@/lib/toast";
import { useOpenAgentPanel } from "./agent-panel-context";
import { useOrg } from "./org-context";

export interface MemoryReviewNoticeMeta {
  changes: MemoryReviewChangeMeta[];
  skillEvent: SkillEventMeta | null;
}

/** Extracts background memory review notice metadata (docs/adr/doug-0096-memory-reviewer.md). */
export function memoryReviewNoticeOf(meta: Record<string, unknown>): MemoryReviewNoticeMeta | null {
  if (meta.memoryReview !== true) return null;
  if (skillSuggestionOf(meta)) return null;
  const rawChanges = Array.isArray(meta.memoryReviewChanges) ? meta.memoryReviewChanges : [];
  const changes: MemoryReviewChangeMeta[] = [];
  for (const item of rawChanges) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    if (
      (o.op === "add" || o.op === "update" || o.op === "forget") &&
      typeof o.itemId === "string" &&
      typeof o.content === "string"
    ) {
      changes.push({
        op: o.op,
        itemId: o.itemId,
        content: o.content,
        previousContent: typeof o.previousContent === "string" ? o.previousContent : undefined,
        inclusion: o.inclusion === "essential" || o.inclusion === "searchable" ? o.inclusion : undefined,
      });
    }
  }
  let skillEvent: SkillEventMeta | null = null;
  if (meta.skillEvent && typeof meta.skillEvent === "object") {
    const s = meta.skillEvent as Record<string, unknown>;
    if (
      (s.action === "created" || s.action === "updated") &&
      typeof s.skillId === "string" &&
      typeof s.name === "string"
    ) {
      skillEvent = {
        action: s.action,
        skillId: s.skillId,
        slug: typeof s.slug === "string" ? s.slug : s.name,
        name: s.name,
        revision: typeof s.revision === "number" ? s.revision : 1,
      };
    }
  }
  return { changes, skillEvent };
}

/** Extracts Ask-first skill suggestion metadata from a silent chat message. */
export function skillSuggestionOf(meta: Record<string, unknown>): SkillSuggestionMeta | null {
  const raw = meta.skillSuggestion;
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if ((o.action !== "create" && o.action !== "update") || typeof o.name !== "string" || typeof o.lesson !== "string") {
    return null;
  }
  const status = o.status === "saved" || o.status === "dismissed" ? o.status : "pending";
  return {
    action: o.action,
    skillId: typeof o.skillId === "string" ? o.skillId : undefined,
    name: o.name,
    lesson: o.lesson,
    status,
    savedSkillId: typeof o.savedSkillId === "string" ? o.savedSkillId : undefined,
    savedRevision: typeof o.savedRevision === "number" ? o.savedRevision : undefined,
  };
}

/**
 * One discreet expandable line in chat for silent background memory/skill review notices
 * (docs/adr/doug-0096-memory-reviewer.md).
 */
export function MemoryReviewNotice({
  message,
  notice,
  agentId,
}: {
  message: Message;
  notice: MemoryReviewNoticeMeta;
  agentId: string | null;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const openPanel = useOpenAgentPanel();
  const [open, setOpen] = useState(false);

  const hasChanges = notice.changes.length > 0;
  const label = message.body.trim() || t("memoryReview.noticeLabel");

  const opLabel = (op: MemoryReviewChangeMeta["op"]) =>
    op === "add" ? t("memoryReview.added") : op === "update" ? t("memoryReview.updated") : t("memoryReview.forgot");

  if (!hasChanges) {
    return (
      <p className="small muted ac-iconline" style={{ margin: 0 }}>
        <Icon name="book" size={14} />
        <span>{label}</span>
      </p>
    );
  }

  return (
    <div>
      <button
        type="button"
        className="ac-link small muted ac-iconline"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="book" size={14} />
        <span>{label}</span>
      </button>
      {open && (
        <ul className="small muted" style={{ margin: "var(--sp-2) 0 0", paddingLeft: "var(--sp-4)" }}>
          {notice.changes.map((c) => (
            <li key={`${c.op}-${c.itemId}`}>
              <b>{opLabel(c.op)}:</b>{" "}
              {agentId ? (
                <Link
                  className="ac-link"
                  to="/org/$orgId/agents/$agentId/memory"
                  params={{ orgId: org.id, agentId }}
                  search={{ item: c.itemId }}
                  onClick={openPanel ? (e) => inPlaceClick(e, () => openPanel(agentId, "memory", c.itemId)) : undefined}
                >
                  {c.content}
                </Link>
              ) : (
                c.content
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Compact Ask-first skill suggestion card in chat (docs/adr/doug-0096-memory-reviewer.md).
 * Runs the tool-less skill writer idempotently on Save without starting a full agent turn.
 */
export function SkillSuggestionCard({
  message,
  suggestion,
  agentId,
  readOnly = false,
}: {
  message: Message;
  suggestion: SkillSuggestionMeta;
  agentId: string;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const save = useSaveSkillSuggestion(org.id, message.channelId);
  const dismiss = useDismissSkillSuggestion(org.id, message.channelId);
  const [localStatus, setLocalStatus] = useState<"pending" | "saved" | "dismissed" | null>(null);

  const status = localStatus ?? suggestion.status;
  const isUpdate = suggestion.action === "update";
  const title = isUpdate
    ? t("memoryReview.skillUpdateTitle", { name: suggestion.name })
    : t("memoryReview.skillSuggestionTitle", { name: suggestion.name });
  const busy = save.isPending || dismiss.isPending;

  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group inside a message, not a fieldset
    <div className="ac-approval ac-approval--done ac-memory-card" role="group" aria-label={title}>
      <div className="ac-approval__head ac-tailrow">
        <span className="ac-approval__who">
          <b>{title}</b>
        </span>
        {status === "saved" && (
          <Chip icon="check" className="ac-tail">
            {t("memoryReview.skillSaved")}
          </Chip>
        )}
        {status === "dismissed" && <Chip className="ac-tail">{t("memoryReview.skillDismissed")}</Chip>}
      </div>
      <p className="ac-approval__title">{suggestion.lesson}</p>
      {status === "pending" && !readOnly && (
        <div className="ac-approval__actions ac-acts">
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() =>
              save.mutate(
                { agentId, messageId: message.id },
                {
                  onSuccess: () => setLocalStatus("saved"),
                  onError: () => toast.show(t("memoryReview.skillSaveFailed"), "error"),
                },
              )
            }
          >
            {isUpdate ? t("memoryReview.skillUpdate") : t("memoryReview.skillSave")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() =>
              dismiss.mutate(
                { agentId, messageId: message.id },
                {
                  onSuccess: () => setLocalStatus("dismissed"),
                  onError: () => toast.show(t("memoryReview.failed"), "error"),
                },
              )
            }
          >
            {t("memoryReview.skillDismiss")}
          </Button>
        </div>
      )}
    </div>
  );
}
