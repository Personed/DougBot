import type { LiveRun, ManagedTask } from "@talos/client";
import { TASK_MANAGER_POLL_MS, useTaskManager, useTaskSteps } from "@talos/client";
import { todayStart } from "@talos/client/lib/task-manager";
import { formatDuration } from "@talos/client/lib/work";
import { Popover } from "@talos/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, AgentSpinner } from "@/components/AgentAvatar";
import { LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import { TaskStepsBlock } from "@/components/ToolCalls";
import { useDirectory } from "@/hooks/useDirectory";
import { StopTaskButton, TaskWaitLines, useTaskStop } from "./TaskBits";
import "./tasks.css";

/** A run the server has (one announced as a message goes out has no id of its own yet). */
const saved = (run: LiveRun) => !run.provisional && /^[0-9a-f-]{36}$/i.test(run.runId);

/**
 * "Ver" on the working line over the composer: what those runs are doing now, in a small card over the line that
 * moves nothing in the conversation (a sheet at the foot of a phone). Open, the button says "Fechar"; Esc and a click
 * outside close it, and it goes with the line once the runs end. The profile is the name's and the face's.
 */
export function RunPeek({
  runs,
  nameOf,
  stepOf,
  now,
}: {
  runs: LiveRun[];
  nameOf: (agentId: string) => string;
  /** What a run does now, in the line's own words. */
  stepOf: (run: LiveRun) => string;
  now: number;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const [open, setOpen] = useState(false);
  // It lines up with the whole line, whose edge is the composer's.
  const button = useRef<HTMLButtonElement>(null);
  const [offset, setOffset] = useState(0);
  const show = (next: boolean) => {
    const line = button.current?.closest(".vd-inl");
    if (next && button.current && line)
      setOffset(line.getBoundingClientRect().left - button.current.getBoundingClientRect().left);
    setOpen(next);
  };
  // Asked only while the card is open. Who may not see a task gets none here: its step alone, with no stop.
  const view = useTaskManager(org.id, { since: todayStart(), enabled: open, pollMs: TASK_MANAGER_POLL_MS });
  const { stop, stopping } = useTaskStop();
  return (
    <Popover
      open={open}
      onOpenChange={show}
      label={t("taskManager.agentTasks", { name: [...new Set(runs.map((r) => nameOf(r.agentId)))].join(", ") })}
      className="run-peek"
      alignOffset={offset}
      sideOffset={13}
      trigger={
        <button type="button" className="vd-inl__see" ref={button}>
          {open ? t("common.close") : t("run.strip.see")}
        </button>
      }
    >
      {runs.map((run) => {
        const task = view.data?.tasks.find((x) => x.runId === run.runId);
        return (
          <PeekTask
            key={run.runId}
            run={run}
            task={task}
            loading={view.isLoading}
            name={nameOf(run.agentId)}
            step={stepOf(run)}
            now={now}
            stopping={stopping.has(run.runId) || Boolean(run.stopping)}
            onStop={() => stop([run.runId], undefined, Boolean(task?.helpers))}
          />
        );
      })}
    </Popover>
  );
}

/** One run: who, what was asked, what it does now and for how long, the steps so far, and its stop. */
function PeekTask({
  run,
  task,
  loading,
  name,
  step,
  now,
  stopping,
  onStop,
}: {
  run: LiveRun;
  task: ManagedTask | undefined;
  loading: boolean;
  name: string;
  step: string;
  now: number;
  stopping: boolean;
  onStop: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  // Only of a task the viewer sees (the server refuses the others).
  const steps = useTaskSteps(org.id, task && saved(run) ? run.runId : null, stopping ? false : TASK_MANAGER_POLL_MS);
  const hasSteps = steps.data?.steps.some((s) => s.kind === "tool_call") ?? false;
  const since = run.workingSince ?? run.startedAt;
  const asked = task?.label?.trim();
  return (
    <section className="run-peek__task">
      <header className="run-peek__head">
        <AgentAvatar agentId={run.agentId} channelId={run.channelId} size="sm" name={name} />
        <b>{name}</b>
        {since !== undefined && <span className="run-peek__time">{formatDuration(t, Math.max(0, now - since))}</span>}
        {task?.canStop && (
          <StopTaskButton label={t("taskManager.actions.stop")} title={asked} stopping={stopping} onClick={onStop} />
        )}
      </header>
      {asked && <p className="run-peek__asked">{asked}</p>}
      <p className="run-peek__now ac-iconline" aria-live="polite">
        <AgentSpinner agentId={run.agentId} size={14} />
        <span>{stopping ? t("taskManager.state.stopping") : step}</span>
      </p>
      {task && <TaskWaitLines tasks={[task]} />}
      {loading || (steps.isLoading && task) ? (
        <LoadingList count={2} avatar={false} />
      ) : steps.data && hasSteps ? (
        <TaskStepsBlock
          steps={steps.data.steps}
          run={steps.data.run}
          working={!stopping}
          agentName={name}
          color={colorOf(dir.anyAgent(run.agentId))}
        />
      ) : null}
    </section>
  );
}

export { lineName } from "./line-name";
