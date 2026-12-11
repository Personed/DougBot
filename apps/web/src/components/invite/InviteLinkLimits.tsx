import { INVITE_LINK_MAX_USES, INVITE_LINK_TTLS, type LinkChoices } from "@talos/client/lib/invite-start";
import { Field, Select } from "@talos/ui";
import { useTranslation } from "react-i18next";

/** "Sem limite" in a select: no value of its own. */
const NO_LIMIT = "none";

/**
 * Validade and Máximo de pessoas side by side, one height and one right edge. `first`: Editar link's own option before
 * the list, the link as it is ("Até 13 de dez."); `used`: how many the link took, the maximums under it off.
 */
export function LinkLimits({
  expiresIn,
  onExpiresIn,
  maxUses,
  onMaxUses,
  first,
  used,
}: {
  expiresIn: LinkChoices["expiresIn"] | "keep";
  onExpiresIn: (ttl: LinkChoices["expiresIn"] | "keep") => void;
  maxUses: number | null;
  onMaxUses: (max: number | null) => void;
  first?: string;
  used?: number;
}) {
  const { t } = useTranslation();
  const ttls = [
    ...(first ? [{ value: "keep" as const, label: first }] : []),
    ...INVITE_LINK_TTLS.map((v) => ({ value: v, label: t(`invites.ttl.${v}`) })),
  ];
  const maxes = INVITE_LINK_MAX_USES.map((m) => ({
    value: m === null ? NO_LIMIT : String(m),
    label: m === null ? t("invites.noLimit") : t("invites.people", { count: m }),
    disabled: m !== null && used !== undefined && m < used,
  }));
  return (
    <div className="invite-pair">
      <Field label={t("invites.expiresIn")} id="invite-link-ttl">
        <Select value={expiresIn} options={ttls} onValueChange={onExpiresIn} />
      </Field>
      <Field
        label={t("invites.maxUses")}
        id="invite-link-max"
        example={used ? t("invites.usedSoFar", { count: used }) : undefined}
      >
        <Select
          value={maxUses === null ? NO_LIMIT : String(maxUses)}
          options={maxes}
          onValueChange={(v) => onMaxUses(v === NO_LIMIT ? null : Number(v))}
        />
      </Field>
    </div>
  );
}
