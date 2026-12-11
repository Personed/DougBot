import type { Message } from "@talos/client";
import { houseAwayReplyLine } from "@talos/client/lib/house-texts";
import { useTranslation } from "react-i18next";
import { ReplyNoteLine } from "./ReplyNoteLine";

/**
 * A reply made while this server didn't have the house's texts (doug-0136, addendum 2026-12-05): the server marks the
 * first one in a conversation, and the line under it says so whatever the agent wrote.
 */
export function HouseAwayLine({ message }: { message: Message }) {
  const { t } = useTranslation();
  const line = message.author.type === "agent" ? houseAwayReplyLine(t, message.meta) : null;
  return line ? <ReplyNoteLine icon="info" line={line} className="house-away-line" /> : null;
}
