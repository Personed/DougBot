import type { TFunction } from "i18next";
import type { AppNotification } from "../api/types";
import { aiGovernanceNotice } from "./notifications";

/**
 * An `ai_governance` notice's headline in the reader's language (docs/adr/doug-0152-auditable-ai-governance.md, part
 * 2): "Ana ainda não tem avaliação de impacto", "Agentes sem avaliação de impacto: 12", a review opened. The same in
 * every app. Null for any other notice.
 */
export function aiGovernanceLine(t: TFunction, n: Pick<AppNotification, "kind" | "latest" | "source">): string | null {
  const notice = aiGovernanceNotice(n);
  if (!notice) return null;
  // `aiGov` is a loose tree to the type checker (packages/i18n/src/ai-gov.ts): the key is checked by the locales' test.
  const say = t as unknown as (key: string, values: Record<string, unknown>) => string;
  return say(notice.key, notice.values);
}
