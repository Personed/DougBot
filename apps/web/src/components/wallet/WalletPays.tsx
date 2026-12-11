import { sayablePrice, type WalletServiceView } from "@talos/client";
import { Button, Icon, SettingNote } from "@talos/ui";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { CreditsLink } from "./wallet-links";
import "./wallet.css";

/*
 * A card with a key of one's own, where Doug Wallet answers for that service (docs/adr/doug-0135-doug-wallet.md §9):
 * its first line says the wallet pays it, with the price where there is one and the way to the wallet; the key becomes
 * the advanced way, a quiet "Usar minha própria chave" at the end of that line that opens it in place. With a key of
 * one's own set, the card says that key is what is used and nothing goes to the wallet.
 */

/**
 * "A Doug Wallet paga isto aqui: 20 créditos por minuto. Abrir a Doug Wallet · Usar minha própria chave". Without
 * `open`, no way to the wallet: the card already offers one ("Adicionar créditos").
 */
export function WalletPaysLine({
  service,
  onOwnKey,
  open = true,
}: {
  service: WalletServiceView;
  onOwnKey?: () => void;
  open?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const price = sayablePrice(service.price)
    ? t(`wallet.price.${service.price.unit}`, { credits: service.price.credits.toLocaleString(i18n.language) })
    : null;
  return (
    <p className="wallet-pays ac-iconline">
      <Icon name="wallet" size={16} />
      <span>
        {price ? t("wallet.card.paysPrice", { price }) : t("wallet.card.pays")}{" "}
        {open && <CreditsLink className="ac-link">{t("wallet.card.open")}</CreditsLink>}
        {onOwnKey && (
          <>
            {open && " · "}
            <Button variant="link" aria-expanded={false} onClick={onOwnKey}>
              {t("wallet.card.ownKey")}
            </Button>
          </>
        )}
      </span>
    </p>
  );
}

/** The wallet's line, and the key of one's own behind its "Usar minha própria chave", opened in place. */
export function WalletPaysFold({
  service,
  children,
  link,
}: {
  service: WalletServiceView;
  children?: ReactNode;
  /** Whether the line carries the way to the wallet (default). */
  link?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <WalletPaysLine service={service} open={link} onOwnKey={children && !open ? () => setOpen(true) : undefined} />
      {open && children}
    </>
  );
}

/** A key of one's own is set: it is what is used, and nothing is charged to the wallet. */
export function OwnKeyNote() {
  const { t } = useTranslation();
  return <SettingNote icon="key">{t("wallet.card.ownKeyUsed")}</SettingNote>;
}
