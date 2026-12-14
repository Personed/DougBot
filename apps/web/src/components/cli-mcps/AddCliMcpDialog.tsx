import {
  type CliMcpEngineId,
  type CliMcpTransportId,
  type CliMcpWriteView,
  type MachineMcpsView,
  useAddMachineMcp,
} from "@talos/client";
import {
  type AddMcpField,
  type AddMcpForm,
  CLI_MCP_ENGINE_NAMES,
  CLI_MCP_ENGINE_ORDER,
  takenNames,
  validateAddMcpForm,
} from "@talos/client/lib/cli-mcps";
import { errorText } from "@talos/client/lib/errors";
import {
  Alert,
  Button,
  CheckboxPill,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  FormStack,
  Input,
  Segmented,
  Textarea,
} from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { WriteResults } from "./WriteResults";

/** What the command field shows as its example (a command, the same in every language). */
const COMMAND_EXAMPLE = "npx -y @modelcontextprotocol/server-github";

/**
 * "Adicionar MCP": one form for every CLI installed on the computer (all chosen by default), written into each one's
 * own file there. The values of the variables and headers go to the computer and never come back.
 */
export function AddCliMcpDialog({ view, onClose }: { view: MachineMcpsView; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const add = useAddMachineMcp(org.id, view.machine.id);
  const installed = CLI_MCP_ENGINE_ORDER.filter((id) =>
    view.snapshot?.engines.some((e) => e.engine === id && e.installed),
  );
  const [form, setForm] = useState<AddMcpForm>({
    name: "",
    engines: installed,
    transport: "stdio",
    commandLine: "",
    url: "",
    env: "",
    headers: "",
  });
  const [tried, setTried] = useState(false);
  const [result, setResult] = useState<CliMcpWriteView | null>(null);
  const checked = validateAddMcpForm(form, takenNames(view, form.engines));
  const shown = (field: AddMcpField) => {
    const key = tried ? checked.errors[field] : undefined;
    return key ? t(`cliMcps.form.${key}`) : undefined;
  };
  const set = <K extends keyof AddMcpForm>(key: K, value: AddMcpForm[K]) => setForm((f) => ({ ...f, [key]: value }));
  const toggleEngine = (id: CliMcpEngineId, on: boolean) =>
    set("engines", on ? [...form.engines, id] : form.engines.filter((e) => e !== id));
  const touched = Boolean(form.name || form.commandLine || form.url || form.env || form.headers);
  const submit = () => {
    setTried(true);
    if (!checked.input) return;
    add.mutate(checked.input, {
      onSuccess: (out) => {
        if (out.results.every((r) => r.ok)) {
          toast.show(t("cliMcps.addDialog.done"));
          onClose();
        } else setResult(out);
      },
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("cliMcps.addDialog.title")}
      description={t("cliMcps.addDialog.description", { name: view.machine.name })}
      closeLabel={t("common.close")}
      width={600}
      unsaved={touched && !result}
    >
      <DialogBody>
        <FormStack>
          <Field label={t("cliMcps.addDialog.name")} example={t("cliMcps.addDialog.nameExample")} error={shown("name")}>
            <Input
              value={form.name}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => set("name", e.target.value)}
            />
          </Field>
          <Field label={t("cliMcps.addDialog.type")}>
            <Segmented<CliMcpTransportId>
              block
              label={t("cliMcps.addDialog.type")}
              value={form.transport}
              onValueChange={(v) => set("transport", v)}
              options={[
                { value: "stdio", label: t("cliMcps.addDialog.stdio") },
                { value: "http", label: "HTTP" },
                { value: "sse", label: "SSE" },
              ]}
            />
          </Field>
          {form.transport === "stdio" ? (
            <>
              <Field
                label={t("cliMcps.addDialog.command")}
                example={t("cliMcps.addDialog.commandExample", { command: COMMAND_EXAMPLE })}
                error={shown("command")}
              >
                <Input
                  className="cmcp-mono"
                  value={form.commandLine}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => set("commandLine", e.target.value)}
                />
              </Field>
              <Field
                label={t("cliMcps.addDialog.env")}
                example={t("cliMcps.addDialog.envExample")}
                error={shown("env")}
              >
                <Textarea
                  className="cmcp-mono"
                  rows={3}
                  value={form.env}
                  spellCheck={false}
                  onChange={(e) => set("env", e.target.value)}
                />
              </Field>
            </>
          ) : (
            <>
              <Field
                label={t("cliMcps.addDialog.url")}
                example={t("cliMcps.addDialog.urlExample")}
                error={shown("url")}
              >
                <Input
                  className="cmcp-mono"
                  type="url"
                  inputMode="url"
                  value={form.url}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => set("url", e.target.value)}
                />
              </Field>
              <Field
                label={t("cliMcps.addDialog.headers")}
                example={t("cliMcps.addDialog.headersExample")}
                error={shown("headers")}
              >
                <Textarea
                  className="cmcp-mono"
                  rows={3}
                  value={form.headers}
                  spellCheck={false}
                  onChange={(e) => set("headers", e.target.value)}
                />
              </Field>
            </>
          )}
          <Field label={t("cliMcps.addDialog.engines")} error={shown("engines")} group>
            <div className="cmcp-engines-pick">
              {installed.map((id) => (
                <CheckboxPill
                  key={id}
                  id={`cmcp-add-${id}`}
                  checked={form.engines.includes(id)}
                  onCheckedChange={(on) => toggleEngine(id, on === true)}
                >
                  {CLI_MCP_ENGINE_NAMES[id]}
                </CheckboxPill>
              ))}
            </div>
          </Field>
          <p className="small muted">{t("cliMcps.addDialog.secrets")}</p>
          {result && (
            <WriteResults
              result={result}
              lead={t("cliMcps.addDialog.someFailed")}
              ok={t("cliMcps.addDialog.ok")}
              failed={t("cliMcps.addDialog.failed")}
            />
          )}
          {add.error && <Alert>{errorText(t, add.error)}</Alert>}
        </FormStack>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{result ? t("common.close") : t("common.cancel")}</Button>
        {!result && (
          <Button variant="primary" loading={add.isPending} disabled={add.isPending} onClick={submit}>
            {add.isPending ? t("cliMcps.addDialog.adding") : t("cliMcps.addDialog.submit")}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
