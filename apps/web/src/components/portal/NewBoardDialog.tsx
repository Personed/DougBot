import { type PortalMadeAs, useAuthConfig, useMakePortalClient } from "@talos/client";
import { portalErrorText } from "@talos/client/lib/portal";
import { Button, type ButtonProps, Dialog, DialogBody, DialogFooter, Field, Input, Menu, MenuItem } from "@talos/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { usePortalSearch } from "@/components/portal/search";
import { useToast } from "@/lib/toast";

/**
 * "New", on the page's head and in its empty state, in simple mode and with every option alike: a client or a project,
 * named in the dialog below, and its schedule opens. For who may give agents work (`assign_work`).
 */
export function NewBoardButton({
  variant,
  compact,
}: {
  variant?: ButtonProps["variant"];
  /** Its icon alone beside the title on a phone, as the full page's head (portal.css). */
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const { go } = usePortalSearch();
  const [as, setAs] = useState<PortalMadeAs | null>(null);
  return (
    <>
      <Menu
        align="end"
        label={t("portal.newBoard.label")}
        trigger={
          <Button icon="plus" variant={variant} className="portal-new-btn" aria-label={t("portal.newBoard.label")}>
            <span className={compact ? "portal-act__words" : undefined}>{t("portal.newBoard.button")}</span>
          </Button>
        }
      >
        <MenuItem icon="person" onSelect={() => setAs("client")}>
          {t("portal.newBoard.client")}
        </MenuItem>
        <MenuItem icon="layers" onSelect={() => setAs("project")}>
          {t("portal.newBoard.project")}
        </MenuItem>
      </Menu>
      {as && (
        <NewBoardDialog
          as={as}
          onClose={() => setAs(null)}
          onMade={(made) => {
            setAs(null);
            go({ client: made, tab: "plan" });
          }}
        />
      )}
    </>
  );
}

/**
 * "New client" and "New project" (docs/adr/doug-0111-project-management-name.md): a name, and its board opens. Where
 * the portal is an outside one, the client's own access is made there, and the dialog says so.
 */
function NewBoardDialog({
  as,
  onClose,
  onMade,
}: {
  as: PortalMadeAs;
  onClose: () => void;
  onMade: (client: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const make = useMakePortalClient(org.id);
  const embedded = useAuthConfig().data?.approvalPortalEmbedded === true;
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const close = () => {
    if (!make.isPending) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      title={t(`portal.newBoard.${as}`)}
      description={t(
        as === "project"
          ? "portal.newBoard.projectText"
          : embedded
            ? "portal.newBoard.clientText"
            : "portal.newBoard.clientTextOutside",
      )}
      closeLabel={t("common.close")}
      width={440}
      initialFocus={field}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          make.mutate(
            { name: name.trim(), as },
            {
              onSuccess: (made) => onMade(made.client),
              onError: (error) => toast.show(portalErrorText(t, error, i18n.language), "error"),
            },
          );
        }}
      >
        <DialogBody>
          <Field label={t("portal.clientEdit.name")}>
            <Input ref={field} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </Field>
        </DialogBody>
        <DialogFooter>
          <Button disabled={make.isPending} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={make.isPending} disabled={!name.trim()}>
            {t("portal.newBoard.make")}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
