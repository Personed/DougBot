import type { PortalMadeAs } from "@talos/client";
import { useAuthConfig, useMakePortalClient } from "@talos/client";
import { useTranslation } from "react-i18next";
import { GroupedList, GroupedRow } from "@/ui";
import { useOrgId } from "../shared/hooks";
import { PromptForm, SheetTitle } from "../shared/PromptForm";
import { errorHaptic, successHaptic } from "../shared/parts";
import { useSheet } from "../shared/SheetHost";
import { usePortalFailed } from "./hooks";
import { openClient } from "./parts";

/** The longest name a new client or project takes, as the web's dialog. */
const NAME_MAX = 60;

/**
 * "New" on the phone's Gestão (docs/adr/doug-0111-project-management-name.md), for who may give agents work: a client or
 * a project, then its name, and its board opens. The web's menu and dialog (`NewBoardButton`), in the web's words.
 */
export function NewBoardSheet() {
  const { t } = useTranslation();
  const sheet = useSheet();
  const choose = (as: PortalMadeAs) => sheet.open(<NewBoardName as={as} />);
  return (
    <>
      <SheetTitle title={t("portal.newBoard.label")} />
      <GroupedList>
        <GroupedRow icon="person" label={t("portal.newBoard.client")} chevron onPress={() => choose("client")} />
        <GroupedRow icon="grid" label={t("portal.newBoard.project")} chevron onPress={() => choose("project")} />
      </GroupedList>
    </>
  );
}

function NewBoardName({ as }: { as: PortalMadeAs }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const sheet = useSheet();
  const failed = usePortalFailed();
  const make = useMakePortalClient(orgId);
  const embedded = useAuthConfig().data?.approvalPortalEmbedded === true;
  return (
    <PromptForm
      title={t(`portal.newBoard.${as}`)}
      intro={t(
        as === "project"
          ? "portal.newBoard.projectText"
          : embedded
            ? "portal.newBoard.clientText"
            : "portal.newBoard.clientTextOutside",
      )}
      placeholder={t("portal.clientEdit.name")}
      submitLabel={t("portal.newBoard.make")}
      icon="plus"
      limit={{ max: NAME_MAX }}
      onSubmit={async (name) => {
        try {
          const made = await make.mutateAsync({ name, as });
          successHaptic();
          // Its board opens once the sheet is gone.
          sheet.close(() => openClient(made.client));
        } catch (error) {
          errorHaptic();
          failed(error);
        }
      }}
    />
  );
}
