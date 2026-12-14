import { Button, codeAndBold, Icon } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { updateCard, useUpdateCard } from "@/lib/release-notes";

/** Notes the card shows before "Mostrar todas". */
export const UPDATE_NOTES_SHOWN = 3;

/**
 * The server this tab talks to was updated (Cloud's deploy or a self-hosted server's updater): what the new version
 * brings and a reload, at the corner where toasts land. "Depois" puts it away; the next page change loads the new
 * version anyway (main.tsx).
 */
export function UpdateCard({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const { t } = useTranslation();
  const update = useUpdateCard();
  const [all, setAll] = useState(false);
  if (!update) return null;
  const notes = all ? update.notes : update.notes.slice(0, UPDATE_NOTES_SHOWN);
  const more = update.notes.length > UPDATE_NOTES_SHOWN;
  return (
    <section className="ac-toast ac-update" role="status" aria-labelledby="ac-update-title">
      <Icon name="sparkle" />
      <div className="ac-update__body">
        <div className="ac-update__head">
          <b className="ac-toast__title" id="ac-update-title">
            {t("common.updateTitle")}
          </b>
          <small className="ac-update__meta">{[update.version, update.commit].filter(Boolean).join(" · ")}</small>
        </div>
        {update.notes.length > 0 && (
          <div className="ac-update__news">
            <span className="ac-eyebrow">{t("common.updateNews")}</span>
            <ul className="ac-update__notes" data-all={all || undefined} data-fade={(!all && more) || undefined}>
              {notes.map((note) => (
                <li key={note.sha}>{codeAndBold(note.text)}</li>
              ))}
            </ul>
            {more && (
              <button type="button" className="ac-update__more" aria-expanded={all} onClick={() => setAll(!all)}>
                {all ? t("common.updateShowLess") : t("common.updateShowAll", { count: update.notes.length })}
                <Icon name={all ? "chevronUp" : "chevronDown"} size={16} />
              </button>
            )}
          </div>
        )}
        <div className="ac-acts">
          <Button size="sm" variant="primary" onClick={reload}>
            {t("common.reload")}
          </Button>
          <Button size="sm" onClick={() => updateCard.dismiss()}>
            {t("common.updateLater")}
          </Button>
        </div>
      </div>
    </section>
  );
}
