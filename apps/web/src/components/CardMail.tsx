import { type CardMailRow, cardMailKey } from "@talos/client/lib/action-cards";
import { Button, Icon } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { copyText } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";

/**
 * Under an applied card, each address whose email didn't go (or never will, on a server that sends none): said in its
 * words, with Copy link for whoever may invite, so the card never reads as sent what wasn't.
 */
export function CardMail({ rows }: { rows: CardMailRow[] }) {
  const { t } = useTranslation();
  const toast = useToast();
  return (
    <ul className="rq-unsent">
      {rows.map((row) => (
        <li key={row.email} className="rq-unsent__row ac-actline">
          <span className="rq-unsent__words ac-iconline" data-tone={row.state === "failed" ? "bad" : undefined}>
            <Icon name={row.state === "sending" ? "clock" : "alert"} size={14} />
            <span>{t(cardMailKey(row.state), { email: row.email })}</span>
          </span>
          {row.url && (
            <Button
              size="sm"
              icon="copy"
              onClick={() => void copyText(row.url ?? "", () => toast.show(t("common.copied")))}
            >
              {t("members.copyLink")}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
