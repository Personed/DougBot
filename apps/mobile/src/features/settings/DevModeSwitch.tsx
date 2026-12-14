import { useSetChatPrefs } from "@talos/client";
import { showsAdvanced } from "@talos/client/lib/simple-mode";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedList, GroupedRow, useToast } from "@/ui";
import { Gap } from "./parts";

/**
 * "Modo Dev" (rule 4 of the redesign, docs/adr/doug-0057-redesign-vidro-celular.md): doug-0045's per-person
 * `advanced` choice (`chatPrefs.advanced`, `showsAdvanced`), renamed and moved to Geral. On, "Desenvolvedor" shows in
 * the settings with the technical sections; the other members keep the simple mode. Hidden on a server that can't
 * keep the choice (no `chatPrefs`), where everything shows anyway.
 */
export function DevModeSwitch() {
  const { t } = useTranslation();
  const toast = useToast();
  const { orgId, org } = useOrg();
  const prefs = useSetChatPrefs(orgId);
  if (org?.chatPrefs === undefined) return null;
  const on = showsAdvanced(org);
  return (
    <>
      <Gap />
      <GroupedList>
        <GroupedRow
          icon="sliders"
          label={t("mobile.vidro.sheet.devMode")}
          toggle={on}
          disabled={prefs.isPending}
          onPress={() =>
            prefs.mutate(
              { advanced: !on },
              { onError: () => toast({ title: t("simpleMode.toggle.failed"), icon: "x" }) },
            )
          }
        />
      </GroupedList>
      <GroupedFooter>{t(on ? "mobile.vidro.sheet.devModeOn" : "mobile.vidro.sheet.devModeOff")}</GroupedFooter>
    </>
  );
}
