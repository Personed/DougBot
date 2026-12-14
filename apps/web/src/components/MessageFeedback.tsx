import type { ReactionCount } from "@talos/client";
import { useCorrectMessage } from "@talos/client";
import { agentGrammar } from "@talos/client/lib/grammar";
import { Button, Dialog, DialogBody, DialogFooter, Field, Locked, Textarea } from "@talos/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";
import { useOrg } from "./org-context";
import { ReactButton, reactionOf, useMessageReactions } from "./Reactions";

/**
 * The bar on an agent reply: Reagir (any emoji), `quick` ("Responder") and "…", the same three a person's message has.
 * 👍/👎 and "Corrigir resposta", which feed the agent's learning, are in "…" (`useMessageMenu` with `feedback`): one
 * way to react on the bar is enough. Shown on hover or keyboard focus, always reachable with Tab.
 */
export function MessageFeedback({
  messageId,
  agentName,
  active,
  initial,
  quick,
  more,
}: {
  messageId: string;
  agentName: string;
  /** The row was hovered or focused: load the reactions. */
  active: boolean;
  /** Reactions from the message list. */
  initial?: ReactionCount[];
  /** After Reagir (e.g. "Responder"). */
  quick?: ReactNode;
  /** The "…" menu (Ajudou, Não ajudou, Corrigir resposta, Salvar na wiki, Copiar link…). */
  more?: ReactNode;
}) {
  const { t } = useTranslation();
  const reactions = useMessageReactions(messageId, initial, { feedback: true, load: active });
  return (
    <div className="ac-msg__actions" role="toolbar" aria-label={t("channel.actions", { name: agentName })}>
      <ReactButton onPick={(emoji) => reactions.toggle(reactionOf(emoji))} />
      {quick}
      {more}
    </div>
  );
}

export function CorrectionDialog({
  open,
  onOpenChange,
  messageId,
  agentName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  messageId: string;
  agentName: string;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const correct = useCorrectMessage(org.id);
  const [text, setText] = useState("");
  const g = agentGrammar(agentName);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setText("");
      }}
      title={t("channel.correctTitle", g)}
      closeLabel={t("common.close")}
      unsaved={text.trim() !== ""}
      width={480}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          correct.mutate(
            { messageId, body: text.trim() },
            {
              onSuccess: () => {
                toast.show(t("channel.correctionSent", g));
                setText("");
                onOpenChange(false);
              },
            },
          );
        }}
      >
        <Locked when={correct.isPending}>
          <DialogBody>
            <Field
              label={t("channel.correctLabel")}
              id={`correct-${messageId}`}
              hint={{
                name: t("common.about", { label: t("channel.correctLabel") }),
                text: t("channel.correctHelp", g),
              }}
            >
              <Textarea
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={t("channel.correctPlaceholder")}
                autoFocus
              />
            </Field>
          </DialogBody>
        </Locked>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!text.trim() || correct.isPending}
            loading={correct.isPending}
          >
            {t("channel.sendCorrection")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
