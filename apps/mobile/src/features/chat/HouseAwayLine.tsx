import type { Message } from "@talos/client";
import { houseAwayReplyLine } from "@talos/client/lib/house-texts";
import { useTranslation } from "react-i18next";
import { ReplyNoteLine } from "./ReplyNoteLine";

/** A reply the server marked as made without the house's material (doug-0136), on the phone. The web's `HouseAwayLine`. */
export function HouseAwayLine({ message }: { message: Message }) {
  const { t } = useTranslation();
  const line = message.author.type === "agent" ? houseAwayReplyLine(t, message.meta) : null;
  return line ? <ReplyNoteLine icon="info" line={line} /> : null;
}
