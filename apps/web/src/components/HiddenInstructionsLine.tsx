import type { Message } from "@talos/client";
import { hiddenInstructionsLine } from "@talos/client/lib/hidden-instructions";
import { useTranslation } from "react-i18next";
import { ReplyNoteLine } from "./ReplyNoteLine";

/**
 * Pages that hid instructions for AI agents (ADR 0117, addendum): under the reply of a run that read one, a quiet line
 * naming the sites and saying their instructions were ignored. Nothing on any other message.
 */
export function HiddenInstructionsLine({ message }: { message: Message }) {
  const { t } = useTranslation();
  const line = message.author.type === "agent" ? hiddenInstructionsLine(t, message.meta) : null;
  return line ? <ReplyNoteLine icon="shield" line={line} className="hidden-line" /> : null;
}
