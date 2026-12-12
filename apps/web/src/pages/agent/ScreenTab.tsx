import { keys } from "@talos/client";
import { agentGrammar } from "@talos/client/lib/grammar";
import { Card, EmptyState, Icon } from "@talos/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { ErrorState, LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { CardHead, useAgentEdit } from "./context";
import "./screen-tab.css";

const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.ceil(bytes / 1024))} KB`;

/**
 * Tela: what the agent's own computer is doing now — its newest screenshot or shell output, whether it is asleep,
 * and the files in its isolated workspace. This is not the Drive: it is the machine folder the workspace tools use.
 */
export function ScreenTab() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { agent } = useAgentEdit();
  const api = useApi();
  const g = agentGrammar(agent.name);
  const [selected, setSelected] = useState<string | null>(null);
  const workspace = useQuery({
    queryKey: keys.agentWorkspace(org.id, agent.id),
    queryFn: () => api.sandbox.workspace(org.id, agent.id),
    refetchInterval: 15_000,
  });
  const view = workspace.data;
  const shownPath = selected ?? view?.latestScreenshot ?? null;
  const file = useQuery({
    queryKey: [...keys.agentWorkspace(org.id, agent.id), "file", shownPath],
    queryFn: () => api.sandbox.workspaceFile(org.id, agent.id, shownPath as string),
    enabled: Boolean(shownPath),
    staleTime: 10_000,
  });
  const latest = view?.terminal[0] ?? null;
  const image = file.data?.contentType.startsWith("image/") === true ? file.data : null;
  const text = file.data && !file.data.contentType.startsWith("image/") ? file.data : null;

  return (
    <div className="agp-screen">
      <Card as="section" className="agp-card agp-screen__stage" aria-labelledby="agent-screen">
        <h2 id="agent-screen" className="ac-visually-hidden">
          {t("agentPage.screen.title", g)}
        </h2>
        {workspace.isLoading ? (
          <LoadingLine width={260} />
        ) : workspace.isError && !view ? (
          <ErrorState error={workspace.error} onRetry={() => void workspace.refetch()} />
        ) : !view || view.state === "no_computer" ? (
          <EmptyState size="panel" icon="computer" title={t("agentPage.screen.noComputer", g)}>
            {t("agentPage.screen.noComputerText", g)}
          </EmptyState>
        ) : (
          <>
            {view.state === "sleeping" && (
              <div className="agp-screen__sleep ac-iconline" role="status">
                <Icon name="pause" size={16} />
                <span>
                  <b>{t("agentPage.screen.sleeping", g)}</b>
                  {t("agentPage.screen.sleepingText", g)}
                </span>
              </div>
            )}
            {image ? (
              <figure className="agp-screen__shot">
                <img
                  src={`data:${image.contentType};base64,${image.content}`}
                  alt={t("agentPage.screen.shotAlt", { ...g, path: image.path })}
                />
                <figcaption>
                  <span>{image.path}</span>
                  <span className="muted small">{sizeText(image.size)}</span>
                </figcaption>
              </figure>
            ) : shownPath ? (
              file.isError ? (
                <ErrorState error={file.error} onRetry={() => void file.refetch()} />
              ) : file.isLoading ? (
                <LoadingLine width={180} />
              ) : null
            ) : latest ? (
              <div className="agp-screen__terminal">
                <div className="agp-screen__termhead">
                  <b>{latest.title}</b>
                  <span className="muted small">{latest.status}</span>
                </div>
                {latest.command && <code className="agp-screen__command">$ {latest.command}</code>}
                <pre>{latest.lines.length > 0 ? latest.lines.join("\n") : t("agentPage.screen.noOutput")}</pre>
              </div>
            ) : (
              <EmptyState size="inline" icon="computer">
                {t("agentPage.screen.empty", g)}
              </EmptyState>
            )}
            {text && (
              <details className="agp-screen__fileview" open>
                <summary>{text.path}</summary>
                <pre>{text.content}</pre>
                {text.truncated && <p className="small muted">{t("agentPage.screen.truncated")}</p>}
              </details>
            )}
          </>
        )}
      </Card>

      <Card as="section" className="agp-card agp-screen__files" aria-labelledby="agent-workspace-files">
        <CardHead
          id="agent-workspace-files"
          icon="folder"
          title={t("agentPage.screen.files")}
          subtitle={t("agentPage.screen.filesText", g)}
        />
        {!view || view.files.length === 0 ? (
          <EmptyState size="inline" icon="folder">
            {view?.filesError === "unreachable"
              ? t("agentPage.screen.filesUnreachable")
              : t("agentPage.screen.noFiles")}
          </EmptyState>
        ) : (
          <ul className="agp-screen__list">
            {view.files.map((item) => (
              <li key={item.path}>
                <button
                  type="button"
                  disabled={item.isDir}
                  className={item.path === shownPath ? "ac-iconline is-current" : "ac-iconline"}
                  onClick={() => setSelected(item.path)}
                >
                  <Icon name={item.isDir ? "folder" : "file"} size={14} />
                  <span>{item.path}</span>
                  {!item.isDir && <small>{sizeText(item.size)}</small>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
