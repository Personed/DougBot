import type { Agent } from "@talos/client";
import { useSetXReplies, useXReplies } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Chip, Dialog, DialogBody, DialogFooter, Icon } from "@talos/ui";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ConnectedRow } from "@/components/ConnectedRow";
import { ConnectorIcon } from "@/components/connector-icon";
import { FlowTitle } from "@/components/FlowTitle";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/**
 * Replies on X that call TALOS (docs/adr/doug-0148-x-replies.md): the catalog's "Respostas no X", its two steps
 * (add TALOS to Chrome, add the X agent) and the connected row. The person replies to a post on X with @talosapp; the
 * extension sends the post to the X agent, whose answer waits in Chrome's side panel. Nothing goes up on X from here.
 */

/** TALOS's account on X, until the server says which (`X_REPLY_HANDLES`, docs/adr/doug-0148-x-replies.md). */
export const X_HANDLE = "talosapp";

/** TALOS's extension on the Chrome Web Store (docs/adr/doug-0078-browser-extension.md, addendum 2026-12-04). */
export const CHROME_EXTENSION_URL = "https://chromewebstore.google.com/detail/faacnnilogpdgohkdemnppmmbfjnfkgf";

const X_MARK = { iconUrl: "/connectors/x.svg", brandColor: null };

export function XRepliesIcon({ size = "md" }: { size?: "md" | "lg" }) {
  return <ConnectorIcon def={X_MARK} label="X" size={size} />;
}

/** TALOS's mark, a dotted line, X's: what the two steps join. */
function Joined({ step }: { step: 0 | 1 }) {
  const { t } = useTranslation();
  return (
    <div className="xr-join" aria-hidden="true">
      <div className="xr-join__marks">
        <img className="xr-join__doug" src="/favicon.svg" alt="" />
        <span className="xr-join__dots" />
        <XRepliesIcon size="lg" />
      </div>
      <ol className="xr-join__steps" aria-label={t("connectFlow.steps")}>
        {([0, 1] as const).map((i) => (
          <li key={i} data-done={i < step || undefined} data-on={i === step || undefined}>
            {i < step ? <Icon name="check" size={14} /> : i + 1}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The two steps, or what is set up: the agent, "Abrir conversa" and "Desligar". */
export function XRepliesFlow({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const view = useXReplies(org.id, open);
  const set = useSetXReplies(org.id);
  const toast = useToast();
  const navigate = useNavigate();
  const [step, setStep] = useState<0 | 1>(0);
  if (!open) return null;
  const close = () => {
    setStep(0);
    onClose();
  };
  const agent = view.data?.agent ?? null;
  const handle = view.data?.handles[0] ?? X_HANDLE;
  const openChat = (agentId: string) => {
    close();
    void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId } });
  };
  const add = () =>
    set.mutate(true, {
      onSuccess: (next) => {
        toast.show(t("connectors.xReplies.added", { handle }), "success");
        if (next.agent) openChat(next.agent.id);
      },
      onError: (e) => toast.show(errorText(t, e, i18n.language), "error"),
    });

  if (agent) {
    return (
      <Dialog
        open
        onOpenChange={(o) => !o && close()}
        title={<FlowTitle tile={<XRepliesIcon size="lg" />}>{t("connectors.xReplies.name")}</FlowTitle>}
        closeLabel={t("common.close")}
        width={520}
        className="cflow"
      >
        <DialogBody className="cflow__body">
          <p className="xr-lead">{t("connectors.xReplies.description", { handle })}</p>
          <div className="xr-agent ac-mediarow">
            <span className="ac-mediarow__face">
              <AgentAvatar agentId={agent.id} name={agent.name} size="sm" />
            </span>
            <span className="ac-mediarow__head">
              <b>{agent.name}</b>
            </span>
            <span className="ac-mediarow__end">
              <Chip icon="check" tone="done">
                {t("connectors.detail.connected")}
              </Chip>
            </span>
            <span className="ac-mediarow__body small muted">{t("connectors.xReplies.agentLine", { handle })}</span>
          </div>
          <ExtensionSteps handle={handle} />
        </DialogBody>
        <DialogFooter>
          {view.data?.canSetUp && (
            <Button variant="ghost" loading={set.isPending} onClick={() => set.mutate(false)}>
              {t("connectors.xReplies.turnOff")}
            </Button>
          )}
          <Button variant="primary" onClick={() => openChat(agent.id)}>
            {t("connectors.xReplies.openChat")}
          </Button>
        </DialogFooter>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      title={t(step === 0 ? "connectors.xReplies.step1Title" : "connectors.xReplies.step2Title")}
      description={t(step === 0 ? "connectors.xReplies.step1Lead" : "connectors.xReplies.step2Lead", { handle })}
      closeLabel={t("common.close")}
      width={480}
      className="cflow xr"
    >
      {step === 0 ? (
        <>
          <DialogBody className="cflow__body">
            <Joined step={0} />
            <ExtensionSteps handle={handle} />
          </DialogBody>
          <DialogFooter>
            <Button icon="external" onClick={() => window.open(CHROME_EXTENSION_URL, "_blank", "noopener,noreferrer")}>
              {t("connectors.xReplies.getExtension")}
            </Button>
            <Button variant="primary" onClick={() => setStep(1)}>
              {t("connectors.xReplies.next")}
            </Button>
          </DialogFooter>
        </>
      ) : (
        <>
          <DialogBody className="cflow__body">
            <Joined step={1} />
            <div className="xr-agent ac-mediarow">
              <span className="ac-mediarow__face xr-agent__face" aria-hidden="true">
                <img src="/favicon.svg" alt="" />
              </span>
              <span className="ac-mediarow__head">
                <b>X</b>
              </span>
              <span className="ac-mediarow__body small muted">{t("connectors.xReplies.agentLine", { handle })}</span>
            </div>
            <ul className="xr-checks">
              {(["1", "2", "3"] as const).map((n) => (
                <li key={n} className="ac-iconline">
                  <Icon name="check" size={14} />
                  <span>{t(`connectors.xReplies.check.${n}`, { handle })}</span>
                </li>
              ))}
            </ul>
            {view.data && !view.data.canSetUp && <p className="small muted">{t("connectors.xReplies.cantSetUp")}</p>}
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setStep(0)}>
              {t("common.back")}
            </Button>
            <Button variant="primary" disabled={!view.data?.canSetUp} loading={set.isPending} onClick={add}>
              {set.isPending ? t("connectors.xReplies.adding") : t("connectors.xReplies.add")}
            </Button>
          </DialogFooter>
        </>
      )}
    </Dialog>
  );
}

/** Step 1's three lines: the store's page, "Usar no Chrome", the panel signed in to this server. */
function ExtensionSteps({ handle }: { handle: string }) {
  const { t } = useTranslation();
  return (
    <ol className="xr-steps">
      {(["1", "2", "3"] as const).map((n) => (
        <li key={n}>
          <span className="xr-steps__n" aria-hidden="true" />
          <span>{t(`connectors.xReplies.step1.${n}`, { handle })}</span>
        </li>
      ))}
    </ol>
  );
}

/** The connected row in Configurações › Conectores: the agent that answers, "Abrir conversa", "Desligar". */
export function XRepliesRow({ agents, onOpen }: { agents: Agent[]; onOpen: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const view = useXReplies(org.id);
  const navigate = useNavigate();
  const agent = view.data?.agent;
  if (!agent) return null;
  const handle = view.data?.handles[0] ?? X_HANDLE;
  const name = t("connectors.xReplies.name");
  const using = agents.filter((a) => a.id === agent.id);
  return (
    <ConnectedRow
      icon={<XRepliesIcon />}
      name={name}
      chips={
        <Chip icon="check" tone="done">
          {t("mail.status.active")}
        </Chip>
      }
      using={using}
      total={agents.length}
      details={[t("connectors.xReplies.rowDetail", { handle, agent: agent.name })]}
      actions={
        <>
          <Button
            variant="link"
            onClick={() =>
              void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: agent.id } })
            }
          >
            {t("connectors.xReplies.openChat")}
          </Button>
          <Button variant="link" aria-label={t("connectors.disconnectName", { name })} onClick={onOpen}>
            {t("connectors.xReplies.manage")}
          </Button>
        </>
      }
    />
  );
}
