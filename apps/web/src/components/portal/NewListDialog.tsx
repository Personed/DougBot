import { type PortalListKind, usePortalLists } from "@talos/client";
import { portalErrorText } from "@talos/client/lib/portal";
import { weekNotKept } from "@talos/client/lib/portal-week";
import { Button, Dialog, DialogBody, DialogFooter, Field, Input } from "@talos/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/**
 * "New list" from the page's head: a name, and the list is made at the head of the client's schedule (or of its
 * materials, `kind`), before every other (the team moves it from there); its cards are added in the list itself.
 * `onMade` once it exists.
 */
export function NewListDialog({
  open,
  client,
  kind = "plan",
  onClose,
  onMade,
}: {
  open: boolean;
  client: string;
  kind?: PortalListKind;
  onClose: () => void;
  onMade: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const lists = usePortalLists(org.id, client);
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  // A schedule list's own week (docs/adr/doug-0057-redesign-vidro-celular.md, addendum 2026-11-22), set or not.
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const span = from && to ? (Date.parse(to) - Date.parse(from)) / 86_400_000 : 0;
  const badWeek = Boolean((from || to) && (!from || !to || span < 0 || span > 6));
  const week = from && to && !badWeek ? { from, to } : null;
  const close = () => {
    if (lists.createFirst.isPending) return;
    setName("");
    setFrom("");
    setTo("");
    onClose();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && close()}
      title={t("portal.plan.newList")}
      description={t(kind === "materials" ? "portal.materials.newListHint" : "portal.plan.newListHint")}
      closeLabel={t("common.close")}
      width={440}
      initialFocus={nameRef}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim() || badWeek) return;
          const asked = kind === "plan" ? week : null;
          lists.createFirst.mutate(
            { name: name.trim(), kind, ...(asked ? { week: asked } : {}) },
            {
              onSuccess: (list) => {
                // Made, but an older outside portal kept no week: said as the list's menu says it.
                if (weekNotKept(asked, list)) toast.show(t("portal.plan.weekUnsupported"), "warning");
                setName("");
                setFrom("");
                setTo("");
                onMade();
              },
              onError: (error) => toast.show(portalErrorText(t, error, i18n.language), "error"),
            },
          );
        }}
      >
        <DialogBody>
          <Field label={t("portal.plan.listName")}>
            <Input ref={nameRef} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          {kind === "plan" && (
            <>
              <p className="vd-muted">{t("portal.plan.weekHint")}</p>
              <Field label={t("portal.plan.weekFrom")}>
                <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </Field>
              <Field label={t("portal.plan.weekTo")} error={badWeek ? t("portal.plan.weekInvalid") : undefined}>
                <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
              </Field>
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button disabled={lists.createFirst.isPending} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={lists.createFirst.isPending}
            disabled={!name.trim() || badWeek}
          >
            {t("portal.plan.newList")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
