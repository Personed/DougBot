import type { CliMcpServerView } from "@talos/client";
import { Button, Dialog, DialogBody, DialogFooter, SwapLabel } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * "Entrar" on a server that asks for a sign-in: the sign-in opens a browser on the computer itself, so the dialog gives
 * the CLI's own command to run there (`claude mcp login`, `codex mcp login`, `opencode mcp auth`) and nothing else.
 */
export function CliMcpAuthDialog({
  computer,
  server,
  onClose,
}: {
  computer: string;
  server: CliMcpServerView;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const command = server.authCommand ?? "";
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("cliMcps.authDialog.title", { name: server.name })}
      description={t("cliMcps.authDialog.description", { computer })}
      closeLabel={t("common.close")}
      width={440}
    >
      <DialogBody>
        <pre className="cmcp-command">{command}</pre>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.close")}</Button>
        <Button
          variant="primary"
          onClick={() =>
            void navigator.clipboard?.writeText(command).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          <SwapLabel showAlt={copied} label={t("common.copy")} alt={t("common.copied")} icon="copy" altIcon="check" />
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
