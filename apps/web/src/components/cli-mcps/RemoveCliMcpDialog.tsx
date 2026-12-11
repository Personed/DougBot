import {
  type CliMcpEngineId,
  type CliMcpServerView,
  type CliMcpWriteView,
  type MachineMcpsView,
  useRemoveMachineMcp,
} from "@talos/client";
import { CLI_MCP_ENGINE_NAMES, CLI_MCP_ENGINE_ORDER } from "@talos/client/lib/cli-mcps";
import { errorText } from "@talos/client/lib/errors";
import { Alert, Button, CheckboxPill, Dialog, DialogBody, DialogFooter, Field } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { WriteResults } from "./WriteResults";

/**
 * Removing a server from the CLIs' own files on the computer: every CLI that has one of that name to remove is offered,
 * the one it was pressed on chosen. It leaves the CLI for good, not only the workspace's turns (the switch is that).
 */
export function RemoveCliMcpDialog({
  view,
  engine,
  server,
  onClose,
}: {
  view: MachineMcpsView;
  engine: CliMcpEngineId;
  server: CliMcpServerView;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const remove = useRemoveMachineMcp(org.id, view.machine.id);
  const offered = CLI_MCP_ENGINE_ORDER.filter((id) =>
    view.snapshot?.engines.some((e) => e.engine === id && e.servers.some((s) => s.name === server.name && s.removable)),
  );
  const [engines, setEngines] = useState<CliMcpEngineId[]>([engine]);
  const [result, setResult] = useState<CliMcpWriteView | null>(null);
  const submit = () =>
    remove.mutate(
      { name: server.name, engines },
      {
        onSuccess: (out) => {
          if (out.results.every((r) => r.ok)) {
            toast.show(t("cliMcps.removeDialog.ok"));
            onClose();
          } else setResult(out);
        },
      },
    );
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("cliMcps.removeDialog.title", { name: server.name })}
      description={t("cliMcps.removeDialog.description", { computer: view.machine.name })}
      closeLabel={t("common.close")}
      width={440}
    >
      <DialogBody>
        {offered.length > 1 && (
          <Field label={t("cliMcps.removeDialog.engines")} group>
            <div className="cmcp-engines-pick">
              {offered.map((id) => (
                <CheckboxPill
                  key={id}
                  id={`cmcp-rm-${id}`}
                  checked={engines.includes(id)}
                  onCheckedChange={(on) =>
                    setEngines((list) => (on === true ? [...list, id] : list.filter((e) => e !== id)))
                  }
                >
                  {CLI_MCP_ENGINE_NAMES[id]}
                </CheckboxPill>
              ))}
            </div>
          </Field>
        )}
        {result && (
          <WriteResults
            result={result}
            lead={t("cliMcps.removeDialog.someFailed")}
            ok={t("cliMcps.removeDialog.ok")}
            failed={t("cliMcps.removeDialog.failed")}
          />
        )}
        {remove.error && <Alert>{errorText(t, remove.error)}</Alert>}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{result ? t("common.close") : t("common.cancel")}</Button>
        {!result && (
          <Button
            variant="danger"
            loading={remove.isPending}
            disabled={remove.isPending || engines.length === 0}
            onClick={submit}
          >
            {remove.isPending ? t("cliMcps.removeDialog.removing") : t("common.remove")}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
