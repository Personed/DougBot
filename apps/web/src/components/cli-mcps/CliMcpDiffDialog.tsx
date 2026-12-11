import { type CliMcpEngineId, type CliMcpWriteView, type MachineMcpsView, useSyncMachineMcp } from "@talos/client";
import {
  CLI_MCP_ENGINE_NAMES,
  CLI_MCP_FILES,
  CLI_MCP_LOGOS,
  divergencesOf,
  workspaceToggleMix,
} from "@talos/client/lib/cli-mcps";
import { errorText } from "@talos/client/lib/errors";
import {
  Alert,
  Button,
  Chip,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  FormStack,
  ProviderLogo,
  Select,
} from "@talos/ui";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { WriteResults } from "./WriteResults";

const defaultSourceEngine = (engines: readonly CliMcpEngineId[], div: ReturnType<typeof divergencesOf>[number]) =>
  engines.find((e) => !div.byEngine[e]?.disabledInFile) ?? engines[0];

/**
 * Side-by-side comparison of one `user` server whose config differs across CLIs, plus 1-click local sync.
 * Secret values (`env`, `headers`, `url_query`, masked `args`) never reach this dialog: differing values show only an
 * ephemeral equivalence label (`A`, `B`, `C`) and syncing copies values directly on the computer.
 */
export function CliMcpDiffDialog({
  view,
  initialName,
  onClose,
}: {
  view: MachineMcpsView;
  initialName: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const sync = useSyncMachineMcp(org.id, view.machine.id);
  const list = divergencesOf(view);
  const [selectedName, setSelectedName] = useState(initialName);
  const current = list.find((d) => d.name === selectedName) ?? list[0];
  const [fromEngine, setFromEngine] = useState<CliMcpEngineId | undefined>(() =>
    current ? defaultSourceEngine(current.engines, current) : undefined,
  );
  const [result, setResult] = useState<CliMcpWriteView | null>(null);

  useEffect(() => {
    if (!current) return;
    if (current.name !== selectedName) setSelectedName(current.name);
    if (!fromEngine || !current.engines.includes(fromEngine)) {
      setFromEngine(defaultSourceEngine(current.engines, current));
    }
  }, [current, fromEngine, selectedName]);

  if (!current && !result) return null;

  const listFormatter = new Intl.ListFormat(i18n.language, { style: "short", type: "conjunction" });
  const joinEngines = (ids: readonly CliMcpEngineId[]) =>
    listFormatter.format(ids.map((id) => CLI_MCP_ENGINE_NAMES[id]));

  const allEnvKeys = current ? [...new Set(current.engines.flatMap((e) => current.byEngine[e]?.envKeys ?? []))] : [];
  const allHeaderKeys = current
    ? [...new Set(current.engines.flatMap((e) => current.byEngine[e]?.headerKeys ?? []))]
    : [];
  const mix = current ? workspaceToggleMix(view, current.name, current.engines) : null;
  const source = fromEngine ?? current?.engines[0];
  const targets = current && source ? current.engines.filter((e) => e !== source) : [];

  const submit = () => {
    if (!current || !source || targets.length === 0) return;
    sync.mutate(
      { name: current.name, fromEngine: source, toEngines: targets },
      {
        onSuccess: (out) => {
          if (out.results.every((r) => r.ok)) {
            toast.show(t("cliMcps.diff.done"));
            const left = (out.snapshot?.divergences ?? []).filter((d) => d.name !== current.name);
            if (left.length === 0) {
              onClose();
            } else {
              const next = left[0];
              setResult(null);
              if (next) {
                setSelectedName(next.name);
                setFromEngine(defaultSourceEngine(next.engines, next));
              }
            }
          } else {
            setResult(out);
          }
        },
      },
    );
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("cliMcps.diff.title", { name: current?.name ?? selectedName })}
      description={t("cliMcps.diff.description", { computer: view.machine.name })}
      closeLabel={t("common.close")}
      width={600}
    >
      <DialogBody>
        <FormStack>
          {list.length > 1 && current && (
            <Field label={t("cliMcps.diff.serverPick")}>
              <Select
                size="sm"
                aria-label={t("cliMcps.diff.serverPick")}
                value={current.name}
                onValueChange={(nextName) => {
                  const found = list.find((d) => d.name === nextName);
                  setResult(null);
                  setSelectedName(nextName);
                  if (found) setFromEngine(defaultSourceEngine(found.engines, found));
                }}
                options={list.map((d) => ({ value: d.name, label: d.name }))}
              />
            </Field>
          )}
          {current && (
            <div className="cmcp-diff">
              <div className="cmcp-diff__fields">
                {current.fields.map((field) => (
                  <Chip key={field} tone="waiting" icon="alert">
                    {t(`cliMcps.diff.fields.${field}`)}
                  </Chip>
                ))}
              </div>
              <ul className="cmcp-diff__cards">
                {current.engines.map((engine) => {
                  const summary = current.byEngine[engine];
                  if (!summary) return null;
                  const configPath =
                    view.snapshot?.engines.find((e) => e.engine === engine)?.configPath ?? CLI_MCP_FILES[engine].user;
                  const missingEnv = allEnvKeys.filter((k) => !summary.envKeys.includes(k));
                  const missingHeaders = allHeaderKeys.filter((k) => !summary.headerKeys.includes(k));
                  const groups = Object.entries(summary.valueGroup ?? {});
                  return (
                    <li key={engine} className="cmcp-diff__card">
                      <div className="cmcp-diff__head">
                        <ProviderLogo id={CLI_MCP_LOGOS[engine]} size="chip" />
                        <b>{CLI_MCP_ENGINE_NAMES[engine]}</b>
                        <code className="ac-inlinecode">{configPath}</code>
                        {summary.disabledInFile && (
                          <Chip icon="pause" tone="neutral">
                            {t("cliMcps.status.disabled")}
                          </Chip>
                        )}
                      </div>
                      {summary.target && <code className="cmcp-row__target">{summary.target}</code>}
                      {missingEnv.length > 0 && (
                        <p className="cmcp-diff__meta">
                          {t("cliMcps.diff.missingEnv", { keys: missingEnv.join(", ") })}
                        </p>
                      )}
                      {missingHeaders.length > 0 && (
                        <p className="cmcp-diff__meta">
                          {t("cliMcps.diff.missingHeaders", { keys: missingHeaders.join(", ") })}
                        </p>
                      )}
                      {groups.length > 0 && (
                        <div className="cmcp-diff__fields">
                          {groups.map(([key, group]) => {
                            const text = key.startsWith("env:")
                              ? t("cliMcps.diff.valueGroup", { name: key.slice(4), group })
                              : key.startsWith("header:")
                                ? t("cliMcps.diff.valueGroup", { name: key.slice(7), group })
                                : key === "args"
                                  ? t("cliMcps.diff.argsGroup", { group })
                                  : t("cliMcps.diff.queryGroup", { group });
                            return (
                              <Chip key={key} tone="neutral">
                                {text}
                              </Chip>
                            );
                          })}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {mix && (
                <p className="small muted">
                  {t("cliMcps.diff.turnMixed", { on: joinEngines(mix.on), off: joinEngines(mix.off) })}
                </p>
              )}
            </div>
          )}
          {!result && current && view.can.write && view.state === "ready" && source && (
            <>
              <Field label={t("cliMcps.diff.copyFrom")}>
                <Select
                  size="sm"
                  aria-label={t("cliMcps.diff.copyFrom")}
                  value={source}
                  onValueChange={(v) => setFromEngine(v as CliMcpEngineId)}
                  options={current.engines.map((e) => ({ value: e, label: CLI_MCP_ENGINE_NAMES[e] }))}
                />
              </Field>
              <p className="small muted">{t("cliMcps.diff.localOnly", { computer: view.machine.name })}</p>
            </>
          )}
          {result && (
            <WriteResults
              result={result}
              lead={t("cliMcps.diff.someFailed")}
              ok={t("cliMcps.diff.ok")}
              failed={t("cliMcps.diff.failed")}
            />
          )}
          {sync.error && <Alert>{errorText(t, sync.error)}</Alert>}
        </FormStack>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{result ? t("common.close") : t("common.cancel")}</Button>
        {!result && current && view.can.write && view.state === "ready" && (
          <Button
            variant="primary"
            loading={sync.isPending}
            disabled={sync.isPending || targets.length === 0}
            onClick={submit}
          >
            {sync.isPending ? t("cliMcps.diff.syncing") : t("cliMcps.diff.sync")}
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}
