import { useAuthConfig } from "@talos/client/boot";
import { createHumanCheck, type HumanAction, type HumanCheck } from "@talos/client/lib/human-check";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { browserCheck } from "./turnstile";

export { TURNSTILE_SCRIPT } from "./turnstile";

/**
 * The bot check of a public form (ADR 0075), when the server has a site key: Cloudflare Turnstile, Managed and
 * shown only when Cloudflare doubts someone (`interaction-only`). `slot` goes where its checkbox would show,
 * between the form's fields and its button. `check` is null without a site key or an `action`, and then nothing
 * loads from Cloudflare.
 */
export function useHumanCheck(action: HumanAction | null): { check: HumanCheck | null; slot: ReactNode } {
  const siteKey = useAuthConfig().data?.turnstileSiteKey ?? null;
  const { i18n } = useTranslation();
  const on = siteKey !== null && action !== null;
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const check = useMemo(() => (on ? browserCheck() : null), [on]);
  useEffect(() => {
    if (check && slot && siteKey && action) return check.mount(slot, siteKey, action, i18n.language);
  }, [check, slot, siteKey, action, i18n.language]);
  // Idle, Turnstile's widget is hidden: the slot makes no box, so the form's spacing stays as it is.
  return { check, slot: on ? <div ref={setSlot} className="human-check" style={{ display: "contents" }} /> : null };
}
