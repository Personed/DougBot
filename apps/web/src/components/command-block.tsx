import { Button } from "@talos/ui/boot";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/lib/toast";

/** Copies text and says so in a toast (`done`; null: nothing to say), or that it couldn't. */
function useCopy() {
  const { t } = useTranslation();
  const toast = useToast();
  return async (text: string, done: string | null) => {
    try {
      await navigator.clipboard?.writeText(text);
      if (done) toast.show(done);
      return true;
    } catch {
      toast.show(t("common.unknownError"), "error");
      return false;
    }
  };
}

/**
 * A terminal command (or anything to paste) in a code block, with Copiar; `copied`: what the toast says, `onCopied`:
 * after it reached the clipboard. `labelled`: the screen's main thing (a one-line install): Copy in words, which
 * says Copied for a moment instead of a toast, and a long line wraps instead of scrolling.
 */
export function CommandBlock({
  command,
  copied,
  copyLabel,
  onCopied,
  labelled = false,
}: {
  command: string;
  copied?: string;
  copyLabel?: string;
  onCopied?: () => void;
  labelled?: boolean;
}) {
  const { t } = useTranslation();
  const copy = useCopy();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 2000);
    return () => clearTimeout(timer);
  }, [done]);
  const label = copyLabel ?? t("common.copy");
  return (
    <div className={labelled ? "machine-command dv-cmd" : "machine-command"}>
      <pre className="machine-command__code">
        <code>{command}</code>
      </pre>
      {labelled ? (
        <Button
          size="sm"
          variant="ghost"
          icon={done ? "check" : "copy"}
          className="machine-command__copy dv-cmd__copy"
          data-copied={done || undefined}
          aria-live="polite"
          onClick={() =>
            void copy(command, null).then((ok) => {
              if (!ok) return;
              setDone(true);
              onCopied?.();
            })
          }
        >
          {done ? t("common.copied") : label}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          icon="copy"
          className="machine-command__copy"
          aria-label={label}
          title={label}
          onClick={() =>
            void copy(command, copied ?? t("machines.commandCopied")).then((ok) => {
              if (ok) onCopied?.();
            })
          }
        />
      )}
    </div>
  );
}
