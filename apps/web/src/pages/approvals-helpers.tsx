import type { Agent, Approval, ConnectorDef } from "@talos/client";
import { useCatalog, useCustomServers, useDecideApproval, useDecideApprovals } from "@talos/client";
import { APPROVAL_REASON_MAX, approveAllScope } from "@talos/client/lib/approval-card";
import { useApprovalDraftsState } from "@talos/client/lib/approval-draft";
import { approvalAction, approvalRisk } from "@talos/client/lib/approval-kind";
import { CODE_APPROVAL_TOOLS } from "@talos/client/lib/approval-lead";
import {
  approvalCode,
  approvalFieldLabel,
  approvalReadsOnly,
  approvalValues,
  publicationFacts,
} from "@talos/client/lib/approval-words";
import { fromServer, itemName } from "@talos/client/lib/connected";
import { agentGrammar } from "@talos/client/lib/grammar";
import { connectorName } from "@talos/client/lib/scopes";
import { simpleScreens } from "@talos/client/lib/simple-mode";
import {
  Button,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  LimitLine,
  Locked,
  limitShown,
  modKey,
  overLimit,
  SlideToApprove,
  type SlideToApproveTone,
  Textarea,
  Tip,
} from "@talos/ui";
import type { TFunction } from "i18next";
import type { ReactElement, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { editedWords, useDraftButton } from "@/components/ApprovalDraft";
import { ConnectorIcon } from "@/components/connector-icon";
import { EmailLetter } from "@/components/EmailLetter";
import { useOrg } from "@/components/org-context";
import { prepareBurst } from "@/components/Sky";
import { useTextLimit } from "@/hooks/useTextLimit";
import { inlineWords } from "@/lib/markdown";
import { useToast } from "@/lib/toast";
import "./approvals.css";

/** "github · acme" with the brand icon, or the app's own tool. */
export type ApprovalVia = {
  kind: "mail" | "connector" | "own";
  name: string;
  account: string | null;
  def: ConnectorDef | null;
  /** A server connected by address: its own icon. */
  image?: string | null;
};

/** What an approval goes through: a mailbox, a server connected by address, a catalog connector, or the app itself. */
export function useApprovalVia(approval: Approval): ApprovalVia {
  return useApprovalVias([approval])(approval);
}

/**
 * What each request goes through, as `useApprovalVia` says it, for a list read at once (a digest's rows): the servers
 * connected by address are asked for only when one of the requests goes through one.
 */
export function useApprovalVias(list: readonly Pick<Approval, "connector">[]): (approval: Approval) => ApprovalVia {
  const { t } = useTranslation();
  const { org } = useOrg();
  const catalog = useCatalog();
  const servers = useCustomServers(
    org.id,
    list.some((a) => a.connector?.startsWith("custom:")),
  );
  return (approval) => {
    // An email goes through a mailbox, not a catalog connector ("email" has no entry): the box and its provider.
    if (approval.email)
      return { kind: "mail", name: approval.email.mailbox, account: approval.email.provider, def: null };
    if (!approval.connector) return { kind: "own", name: t("approvals.panel.builtIn"), account: null, def: null };
    // A server connected by address (`custom:{connectionId}`): its own name, and its preset's icon when it has one.
    const customId = approval.connector.startsWith("custom:") ? approval.connector.slice("custom:".length) : null;
    const server = customId ? servers.data?.find((s) => s.id === customId) : undefined;
    const custom = server ? fromServer(server, catalog.data?.connectors ?? []) : null;
    const def = custom ? custom.def : (catalog.data?.connectors.find((c) => c.id === approval.connector) ?? null);
    const name = custom
      ? itemName(t, custom)
      : customId
        ? t("approvals.panel.orgConnector")
        : connectorName(t, def ?? { id: approval.connector, label: approval.connector });
    return { kind: "connector", name, account: approval.connectorAccount ?? null, def, image: custom?.image };
  };
}

export function ViaGlyph({ via }: { via: ApprovalVia }) {
  if (via.kind === "connector") return <ConnectorIcon def={via.def} image={via.image} label={via.name} />;
  return (
    <span className="ap-conn__own" aria-hidden="true">
      <Icon name={via.kind === "mail" ? "mail" : "shield"} size={14} />
    </span>
  );
}

export function ConnectorLine({ approval }: { approval: Approval }) {
  const via = useApprovalVia(approval);
  return (
    <span className="ap-conn">
      <ViaGlyph via={via} />
      <b>{via.name}</b>
      {via.account && <span className="ap-conn__account">· {via.account}</span>}
    </span>
  );
}

/** Only the logo, its name in a tooltip and for screen readers (the approval sentence in Notificações). */
export function ConnectorMark({ approval }: { approval: Approval }) {
  const via = useApprovalVia(approval);
  const label = via.account ? `${via.name} · ${via.account}` : via.name;
  return (
    // Focusable so a keyboard reaches the name in its tip.
    <Tip
      className="ap-conn-mark"
      role="img"
      aria-label={label}
      tabIndex={0}
      tip={label}
      look="ap-conn-mark__tip"
      align="center"
      delay={0}
    >
      <ViaGlyph via={via} />
    </Tip>
  );
}

/** A value longer than this (a message, a command with its flags) takes a row of its own in the details, whole. */
const LONG_VALUE = 80;

export function ExactAction({
  approval,
  max,
  without,
  bare,
}: {
  approval: Approval;
  max?: number;
  /** A value shown on its own above (the text a request writes): left out of the rows, kept in the technical details. */
  without?: string;
  /** Without the connector line and "Só lê" (the review's facts say both). */
  bare?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const simple = simpleScreens(useOrg().org);
  if (approval.email) return <EmailLetter email={approval.email} full={!max} />;
  const full = max === undefined;
  const publication = publicationFacts(approval, i18n.language);
  const label = (key: string) => approvalFieldLabel(t, key);
  const display = (key: string, value: string) => {
    if (key === "publish_at") return publication.when || value;
    if (key === "type" && value === "image") return t("ux.approvalImage");
    if (key === "type" && value === "video") return t("ux.approvalVideo");
    return value;
  };
  const opts = { max, long: full, code: false, label, display, locale: i18n.language, ids: !simple, translate: t };
  const hashLabel = approval.tool === "activate_diagram_flow" ? t("approvals.fields.graphHash") : null;
  const omitted = without
    ? approvalValues(
        { ...approval, params: { [without]: approval.params?.[without] } },
        { ...opts, max: undefined },
      )[0]?.[0]
    : undefined;
  const values = approvalValues(approval, opts).filter(([k]) => k !== omitted);
  if (full && publication.when) values.push([t("ux.approvalOriginalTime"), publication.original]);
  const code = full ? approvalCode(approval) : [];
  const rows = CODE_APPROVAL_TOOLS.has(approval.tool)
    ? values.flatMap(([label, value]): [string, string][] =>
        label === "Language" || label === "Action"
          ? []
          : [[label === "Keys" ? t("approvals.valueKeys") : label, value]],
      )
    : values;
  return (
    <div className="ap-exact">
      {!bare && (
        <div className="ap-exact__via">
          <ConnectorLine approval={approval} />
          {approvalReadsOnly(approval) && <Chip icon="eye">{t("approvals.readsOnly")}</Chip>}
        </div>
      )}
      {rows.length > 0 &&
        (full ? (
          <dl className="ap-exact__rows">
            {rows.map(([label, value]) => (
              <div key={label} data-long={value.length > LONG_VALUE || undefined}>
                <dt>{label}</dt>
                <dd>
                  {label === hashLabel ? (
                    <abbr title={value} aria-label={value}>
                      {value.slice(0, 12)}…
                    </abbr>
                  ) : (
                    inlineWords(value)
                  )}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <div className="ap-exact__facts">
            {rows.map(([label, value]) => (
              <Chip key={label}>
                {label}: {value}
              </Chip>
            ))}
          </div>
        ))}
      {full && !simple && (
        <details className="ap-exact__tech">
          <summary>{t("approvals.technical")}</summary>
          {code.map(([label, text]) => (
            <pre key={label}>{text}</pre>
          ))}
          <pre>{`${approval.tool}\n${JSON.stringify(approval.params ?? {}, null, 2)}`}</pre>
        </details>
      )}
    </div>
  );
}

/** Approve: one click, or slide-to-confirm for high risk (let go early and nothing happens). */
export function ApproveButton({
  approval,
  block,
  tip,
  once,
  label,
  hold,
}: {
  approval: Approval;
  block?: boolean;
  tip?: string;
  /** The quiet button beside "Aprovar sempre" where that one leads: "Só desta vez". */
  once?: boolean;
  /** Its words where a card says them its own way (the conversation's "Pode postar"). */
  label?: string;
  /** Its words while it must be slid, where a card says them its own way ("Deslize para enviar"). */
  hold?: string;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const decide = useDecideApproval(org.id);
  const draft = useDraftButton(approval);
  const edited = draft.edited ? editedWords(t, approval) : null;
  const action = approvalAction(approval);
  return (
    <HoldToApprove
      label={edited?.label ?? label ?? (once ? t("approval.once") : t(`approval.approve.${action}`))}
      holdLabel={edited?.slide ?? hold ?? (action === "delete" ? t("approvals.slideDelete") : undefined)}
      tone={action === "delete" ? "danger" : "approve"}
      blocked={draft.blocked}
      quiet={once}
      high={approvalRisk(approval) === "high"}
      block={block}
      id={approval.id}
      tip={tip}
      pending={decide.isPending}
      onGo={(el) => {
        const burst = prepareBurst(el);
        return decide.mutateAsync({ id: approval.id, decision: "approve" }).then(burst);
      }}
    />
  );
}

/**
 * The approve control itself: one click, or Vidro Lima slide-to-confirm for `high` risk; `id` lets A focus it.
 * `tip`: what approving does, in its tip (the bar under a request holds only its actions).
 */
export function HoldToApprove({
  label,
  high,
  block,
  id,
  tip,
  pending,
  onGo,
  quiet,
  blocked,
  holdLabel,
  tone = "approve",
}: {
  label: string;
  blocked?: boolean;
  holdLabel?: string;
  quiet?: boolean;
  high: boolean;
  block?: boolean;
  id: string;
  tip?: string;
  pending: boolean;
  onGo: (el: HTMLElement) => void | Promise<unknown>;
  tone?: SlideToApproveTone;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const tipped = (control: ReactElement) =>
    tip ? (
      <Tip tip={tip} look="ac-hint__bubble ac-glass" align="center" button>
        {control}
      </Tip>
    ) : (
      control
    );
  if (!high)
    return tipped(
      <Button
        variant={quiet ? undefined : "primary"}
        size="sm"
        block={block}
        icon={quiet ? undefined : "check"}
        data-approve={id}
        disabled={pending || blocked}
        loading={pending}
        onClick={(e) => {
          void Promise.resolve(onGo(e.currentTarget)).catch(() => {});
        }}
      >
        {label}
      </Button>,
    );
  return tipped(
    <SlideToApprove
      key={id}
      label={holdLabel ?? t("approvals.slide")}
      pendingLabel={t("approvals.sliding")}
      ariaLabel={t("approvals.slideLabel", { action: label })}
      tone={tone}
      size="sm"
      block={block}
      disabled={blocked}
      pending={pending}
      className="ap-slide"
      data-approve={id}
      onConfirm={(el) => onGo(el)}
      onIncomplete={() => toast.show(t("approvals.slideHint"), "info")}
    />,
  );
}

/**
 * "Aprovar tudo" / "Agora não para todos" over one card's requests: exactly the ones listed now that this person
 * may decide (one joining during the click is never approved unseen). Slide-to-confirm when any of them is high risk.
 */
export function ApproveAll({
  items,
  label,
  holdLabel,
  children,
}: {
  items: Approval[];
  label?: string;
  holdLabel?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const decide = useDecideApprovals(org.id);
  const { ids } = approveAllScope(items);
  const drafts = useApprovalDraftsState(ids);
  const [confirmRefuse, setConfirmRefuse] = useState(false);
  const [reason, setReason] = useState("");
  if (ids.length < 2) return null;
  const selected = items.filter((a) => ids.includes(a.id));
  const high = selected.some((a) => approvalRisk(a) === "high");
  const allDelete = high && selected.length > 0 && selected.every((a) => approvalAction(a) === "delete");
  return (
    <>
      <HoldToApprove
        label={label ?? t("approval.all.approve")}
        holdLabel={holdLabel ?? (allDelete ? t("approvals.slideDelete") : undefined)}
        tone={allDelete ? "danger" : "approve"}
        high={high}
        id={`all-${ids[0]}`}
        pending={decide.isPending}
        blocked={drafts.blocked > 0}
        onGo={(el) => {
          const burst = prepareBurst(el);
          return decide.mutateAsync({ ids, decision: "approve" }).then(burst);
        }}
      />
      {children}
      <Button
        size="sm"
        disabled={decide.isPending}
        loading={decide.isPending && decide.variables?.decision === "refuse"}
        onClick={() => setConfirmRefuse(true)}
      >
        {t("approval.all.refuse")}
      </Button>
      <Dialog
        open={confirmRefuse}
        onOpenChange={(o) => {
          if (!o && !decide.isPending) setConfirmRefuse(false);
        }}
        title={t("approval.all.refuse")}
        closeLabel={t("common.close")}
        width={440}
      >
        <DialogBody>
          <Field label={t("approvals.refuseLabel")}>
            <Textarea
              rows={2}
              value={reason}
              maxLength={APPROVAL_REASON_MAX}
              placeholder={t("approvals.refusePlaceholder")}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button disabled={decide.isPending} onClick={() => setConfirmRefuse(false)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            loading={decide.isPending && decide.variables?.decision === "refuse"}
            onClick={() =>
              decide.mutate(
                { ids, decision: "refuse", ...(reason.trim() ? { reason: reason.trim() } : {}) },
                {
                  onSuccess: () => {
                    setConfirmRefuse(false);
                    setReason("");
                  },
                },
              )
            }
          >
            {t("approvals.refuseConfirm")}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

/** Said when this person may decide only some of a card's requests: "Aprovar tudo" covers only those. */
export function approveAllPartial(t: TFunction, items: Approval[], who: string | undefined) {
  const { ids, waiting, blocked } = approveAllScope(items);
  if (blocked === 0 || ids.length === 0) return null;
  return t("approval.all.partial", {
    mine: ids.length,
    count: waiting,
    who: who ?? t("approval.all.partialAdmin"),
  });
}

const SUGGESTIONS = ["later", "review", "tests", "smaller"] as const;

/** Refuse with a reason the agent reads (and keeps as a lesson). */
export function RefuseBox({
  approval,
  agent,
  draft,
  onDraft,
  onClearDraft,
  onCancel,
}: {
  approval: Approval;
  agent?: Agent;
  draft?: string;
  onDraft?: (value: string) => void;
  onClearDraft?: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const decide = useDecideApproval(org.id);
  const [localReason, setLocalReason] = useState(draft ?? "");
  const reason = draft ?? localReason;
  const setReason = (next: string) => {
    setLocalReason(next);
    onDraft?.(next);
  };
  const g = agentGrammar(agent?.name ?? "");
  const id = `ap-reason-${approval.id}`;
  const ref = useRef<HTMLTextAreaElement>(null);
  const limit = useTextLimit(APPROVAL_REASON_MAX);
  const tooLong = overLimit(reason, limit);
  useEffect(() => ref.current?.focus(), []);
  const send = () =>
    !tooLong &&
    decide.mutate(
      { id: approval.id, decision: "refuse", reason: reason.trim() || undefined },
      {
        onSuccess: () => {
          setLocalReason("");
          onClearDraft?.();
          toast.show(t("approvals.refused", { name: g.name }), "info");
        },
      },
    );
  return (
    <div className="ap-refuse" data-esc-own="">
      <Locked when={decide.isPending}>
        <label htmlFor={id}>{t("approvals.refuseLabel")}</label>
        <textarea
          id={id}
          ref={ref}
          rows={2}
          value={reason}
          placeholder={t("approvals.refusePlaceholder")}
          aria-invalid={tooLong || undefined}
          aria-describedby={limitShown(reason, limit) ? `${id}-limit` : undefined}
          onChange={(e) => setReason(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send();
            if (e.key === "Escape") {
              e.stopPropagation();
              onCancel();
            }
          }}
        />
        <LimitLine id={`${id}-limit`} value={reason} limit={limit} />
        <div className="ap-refuse__suggest">
          {SUGGESTIONS.map((s) => (
            <button key={s} type="button" onClick={() => setReason(t(`approvals.suggest.${s}`))}>
              {t(`approvals.suggest.${s}`)}
            </button>
          ))}
        </div>
        <div className="ap-refuse__row">
          <span className="ap-refuse__learn">{t("approvals.refuseLearn", { context: g.context, name: g.name })}</span>
          <span className="ap-refuse__acts">
            <Button variant="ghost" size="sm" onClick={onCancel}>
              {t("approvals.back")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              kbd={[modKey(), "↵"]}
              disabled={tooLong}
              loading={decide.isPending}
              onClick={send}
            >
              {t("approvals.refuseConfirm")}
            </Button>
          </span>
        </div>
      </Locked>
    </div>
  );
}
