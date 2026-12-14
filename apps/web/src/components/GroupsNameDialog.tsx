import { useSetChatPrefs } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Dialog, DialogBody, DialogFooter, Field, Input, Locked } from "@talos/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "./org-context";

/** A groups name at most this long, as the server keeps it (`GROUPS_NAME_MAX` in the engine's chat-prefs.ts). */
const MAX = 32;

/**
 * What this person calls the sidebar's groups (the owner, 24 November 2026: "Clientes" for an agency, "Projetos" for
 * another; "Grupos" until they choose). Theirs alone, per workspace, on every device (`chatPrefs.groupsName`); an empty
 * name goes back to the app's own word.
 */
export function GroupsNameDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const save = useSetChatPrefs(org.id);
  const now = org.chatPrefs?.groupsName ?? "";
  const [name, setName] = useState(now);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setName(now);
    setError(null);
  }, [open, now]);
  const put = (groupsName: string) =>
    save.mutate({ groupsName }, { onSuccess: onClose, onError: (err) => setError(errorText(t, err)) });
  const clean = name.trim();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={t("shell.groupsName.title")}
      closeLabel={t("common.close")}
      width={440}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          put(clean);
        }}
      >
        <Locked when={save.isPending}>
          <DialogBody>
            <Field
              label={t("shell.groupsName.label")}
              id="groups-name"
              example={t("shell.groupsName.example")}
              error={error ?? undefined}
            >
              <Input
                value={name}
                maxLength={MAX}
                placeholder={t("shell.channels")}
                autoFocus
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
          </DialogBody>
        </Locked>
        <DialogFooter>
          {now && (
            <Button type="button" variant="ghost" onClick={() => put("")} disabled={save.isPending}>
              {t("shell.groupsName.restore", { name: t("shell.channels") })}
            </Button>
          )}
          <Button type="button" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending} loading={save.isPending}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
