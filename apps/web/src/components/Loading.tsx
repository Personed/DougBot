import { errorCode, errorText, isGone, knownErrorText } from "@talos/client/lib/errors";
import { BootEmptyState, Button } from "@talos/ui/boot";
import { useTranslation } from "react-i18next";

export { LoadingPage } from "./LoadingPage";
export {
  LoadingCards,
  LoadingConversation,
  LoadingLine,
  LoadingList,
  RefetchBar,
  refreshShows,
  STEP_EVERY_MS,
  stepAt,
  useStepText,
} from "./LoadingPrimitives";

/**
 * A friendly line and one action: "Tentar de novo", unless what it loads is gone or its workspace is being deleted,
 * which no try changes.
 */
export function ErrorState({ error, onRetry }: { error?: unknown; onRetry?: () => void }) {
  const { t, i18n } = useTranslation();
  const gone = isGone(error);
  const final = gone || errorCode(error) === "org.deleting";
  // A query's `error` is null when it holds none: nothing to read, so the load just failed.
  const message =
    error == null
      ? t("common.loadFailed")
      : gone
        ? (knownErrorText(t, error, i18n.language) ?? t("common.gone"))
        : errorText(t, error, i18n.language);
  return (
    <BootEmptyState
      icon="alert"
      actions={
        onRetry && !final ? (
          <Button size="sm" onClick={onRetry}>
            {t("common.retry")}
          </Button>
        ) : undefined
      }
    >
      {message}
    </BootEmptyState>
  );
}
