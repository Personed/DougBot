import { useSettings, useWallet } from "@talos/client";
import { useTranslation } from "react-i18next";
import { useOrgId } from "../shared/hooks";
import { useOpenCredits, useWalletOn } from "../wallet/hooks";
import { voiceCreditsBody } from "./credits-words";

/**
 * Voice messages off only because the workspace's Doug Wallet has no credits: what to say, and `add`, the way to add
 * them, for who may and only where this phone adds credits (never the iPhone, `useOpenCredits`). Null otherwise.
 */
export function useVoiceCredits() {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const settings = useSettings(orgId).data;
  const needs = Boolean(settings?.voiceNeedsCredits && settings.voiceMessages);
  const on = useWalletOn();
  const view = useWallet(orgId, on && needs).data;
  const open = useOpenCredits();
  if (!needs) return null;
  return {
    title: t("voice.settings.noCreditsTitle"),
    body: voiceCreditsBody(t, i18n.language, view?.balance ?? null),
    add: view?.canTopUp ? open : null,
  };
}
