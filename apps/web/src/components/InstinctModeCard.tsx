import { useInstinctMode, useSetInstinctMode } from "@talos/client";
import { centsOf, reaisOf } from "@talos/client/lib/instinct";
import { can } from "@talos/client/lib/permissions";
import { Card, CardHeader, Field, InfoHint, Input, SettingNote, Switch } from "@talos/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";

/**
 * Configurações › Geral: instinct mode (docs/adr/doug-0080-instinct-mode.md), on by default. Read by who configures the
 * workspace, changed by owners and administrators.
 */
export function InstinctModeCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const view = useInstinctMode(org.id, can(org, "configure")).data;
  const set = useSetInstinctMode(org.id);
  const toast = useToast();
  const saved = view ? reaisOf(view.purchaseLimitCents) : "";
  const [limit, setLimit] = useState("");
  useEffect(() => setLimit(saved), [saved]);
  if (!view) return null;
  const failed = () => toast.show(t("instinct.failed"), "error");
  const flushLimit = () => {
    if (limit.trim() === saved) return;
    const cents = centsOf(limit);
    if (cents === undefined) {
      setLimit(saved);
      failed();
      return;
    }
    set.mutate({ purchaseLimitCents: cents }, { onError: failed });
  };
  const title = t("instinct.title");
  return (
    <Card aria-labelledby="sec-instinct">
      <CardHeader
        id="sec-instinct"
        icon="bolt"
        title={title}
        hint={{ name: t("common.about", { label: title }), text: t("instinct.help") }}
      />
      <div className="settings-rows">
        <div className="settings-row ac-actrow">
          <div className="settings-row__text ac-actrow__text">
            <span className="ac-hintline">
              <label className="settings-row__label" htmlFor="set-instinct">
                {t("instinct.switch")}
              </label>
              <InfoHint name={t("common.about", { label: t("instinct.switch") })}>{t("instinct.switchHelp")}</InfoHint>
            </span>
          </div>
          <div className="settings-row__control">
            <Switch
              id="set-instinct"
              checked={view.on}
              onCheckedChange={(on) => set.mutate({ on }, { onError: failed })}
              disabled={!view.canEdit || set.isPending}
            />
          </div>
        </div>
      </div>
      <Field
        label={t("instinct.purchaseLimit")}
        hint={{
          name: t("common.about", { label: t("instinct.purchaseLimit") }),
          text: t("instinct.purchaseLimitHelp"),
        }}
        example={t("instinct.purchaseLimitExample")}
      >
        <Input
          inputMode="decimal"
          value={limit}
          placeholder={t("instinct.purchaseLimitOff")}
          onChange={(e) => setLimit(e.target.value)}
          onBlur={flushLimit}
          readOnly={!view.canEdit}
        />
      </Field>
      {!view.canEdit && (
        <SettingNote icon="lock" quiet>
          {t("instinct.adminsOnly")}
        </SettingNote>
      )}
    </Card>
  );
}
