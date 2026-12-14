import { type StatusInput, useSetMyStatus } from "@talos/client";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/** Saves how you appear or your line, shown at once, then says so: the line saved, or how you appear now. */
export function useSaveStatus() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const toast = useToast();
  const setStatus = useSetMyStatus(org.id, me.user.id);
  return (input: StatusInput) =>
    setStatus.mutate(input, {
      onSuccess: (person) =>
        toast.show(
          person.status
            ? t("presence.saved")
            : t("presence.appearsAs", { presence: t(`presence.lower.${person.presence}`) }),
        ),
    });
}
