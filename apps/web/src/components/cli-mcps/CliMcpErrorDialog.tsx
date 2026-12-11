import type { CliMcpEngineId, CliMcpServerView } from "@talos/client";
import { CLI_MCP_ENGINE_NAMES } from "@talos/client/lib/cli-mcps";
import { Button, Dialog, DialogBody, DialogFooter } from "@talos/ui";
import { useTranslation } from "react-i18next";

/**
 * "Ver o erro": what the CLI said when the server didn't connect, as the computer sent it (without a secret: the
 * computer takes tokens and addresses' secrets out first, docs/adr/doug-0152-cli-mcps.md), and a check again.
 */
export function CliMcpErrorDialog({
  computer,
  engine,
  server,
  checking,
  onCheck,
  onClose,
}: {
  computer: string;
  engine: CliMcpEngineId;
  server: CliMcpServerView;
  checking: boolean;
  onCheck: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("cliMcps.errorDialog.title", { name: server.name })}
      description={t("cliMcps.errorDialog.description", { engine: CLI_MCP_ENGINE_NAMES[engine], computer })}
      closeLabel={t("common.close")}
      width={440}
    >
      <DialogBody>
        {server.error ? (
          <pre className="cmcp-error">{server.error}</pre>
        ) : (
          <p className="small muted">{t("cliMcps.errorDialog.none")}</p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.close")}</Button>
        <Button
          variant="primary"
          icon="refresh"
          loading={checking}
          disabled={checking}
          onClick={() => {
            onCheck();
            onClose();
          }}
        >
          {t("cliMcps.check")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
