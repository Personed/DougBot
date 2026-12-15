import {
  newClientId,
  type StoryboardApi,
  type StoryboardFormat,
  type StoryboardJob,
  type StoryboardReview,
} from "@talos/client";
import { errorCode } from "@talos/client/lib/errors";
import type { en } from "@talos/i18n";
import { Button, Dialog, DialogBody, DialogFooter, Segmented } from "@talos/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { ArtifactCard } from "../artifacts/ArtifactCard";

const pending = (job: StoryboardJob | null | undefined) => job?.status === "queued" || job?.status === "running";

type PreviewKey = `blocks.storyboard.${keyof typeof en.blocks.storyboard}` | "common.cancel" | "common.close";
type PreviewTranslate = (key: PreviewKey, values?: { count: number; seconds: number }) => string;

type Source = { orgId: string; id: string; version: number; part: string };

export function StoryboardPreview(source: Source) {
  const api = useApi().storyboard;
  return api ? <Preview {...source} api={api} /> : null;
}

function Preview({ orgId, id, version, part, api }: Source & { api: StoryboardApi }) {
  const t = useTranslation().t as unknown as PreviewTranslate;
  const cache = useQueryClient();
  const key = ["storyboard", orgId, id, version, part];
  const selection = { version, part };
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<StoryboardFormat>("mp4");
  const [confirmation, setConfirmation] = useState<(StoryboardReview & { clientRequestId: string }) | null>(null);
  const refreshOnConflict = (error: unknown) => {
    const code = errorCode(error);
    if (code === "block.dm") {
      cache.setQueryData<Awaited<ReturnType<StoryboardApi["get"]>>>(key, (data) => data && { ...data, blocked: true });
    }
    if (code === "storyboard.changed" || code === "block.dm") void cache.invalidateQueries({ queryKey: key });
  };
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.get(orgId, id, selection),
    refetchInterval: (q) => (pending(q.state.data?.job) ? 2000 : false),
  });
  const review = useMutation({
    mutationFn: () => api.review(orgId, id, selection),
    onSuccess: (result) => setConfirmation({ ...result, clientRequestId: newClientId() }),
    onError: refreshOnConflict,
  });
  const save = (job: StoryboardJob) => {
    cache.setQueryData(key, { ...status.data, job });
    void cache.invalidateQueries({ queryKey: key });
  };
  const request = useMutation({
    mutationFn: ({ clientRequestId, digest, rev }: StoryboardReview & { clientRequestId: string }) =>
      api.request(orgId, id, { ...selection, clientRequestId, digest, rev, format }),
    onSuccess: (job) => {
      save(job);
      setOpen(false);
    },
    onError: refreshOnConflict,
  });
  const change = useMutation({
    mutationFn: ({ job, action }: { job: StoryboardJob; action: "cancel" | "retry" }) =>
      api.change(orgId, id, job.id, action),
    onSuccess: save,
    onError: refreshOnConflict,
  });
  const job = status.data?.job;
  const message = (code?: string | null) => {
    switch (code) {
      case "storyboard.length":
        return t("blocks.storyboard.length");
      case "storyboard.duration":
        return t("blocks.storyboard.duration");
      case "storyboard.caption":
        return t("blocks.storyboard.caption");
      case "storyboard.unsupported_media":
        return t("blocks.storyboard.media");
      case "storyboard.changed":
        return t("blocks.storyboard.changed");
      case "storyboard.busy":
        return t("blocks.storyboard.busy");
      case "storyboard.publish_failed":
        return t("blocks.storyboard.publishFailed");
      case "storyboard.origin_unavailable":
        return t("blocks.storyboard.origin");
      case "storyboard.expired":
        return t("blocks.storyboard.expired");
      case "storyboard.unavailable":
        return t("blocks.storyboard.unavailable");
      default:
        return t("blocks.storyboard.failed");
    }
  };
  function load() {
    setConfirmation(null);
    request.reset();
    review.mutate();
  }
  if (!status.data) return null;
  const { available, stale } = status.data;
  const state = job?.status;
  const error = errorCode(request.error ?? review.error);
  const changeError = errorCode(change.error);
  const blocked = status.data.blocked;
  const blockedMessage = blocked ? t("blocks.storyboard.blockedDm") : null;
  return (
    <section className="sb-preview" aria-label={t("blocks.storyboard.title")}>
      <div className="ac-acts">
        {available && !blocked && !stale && !pending(job) && (
          <Button
            size="sm"
            onClick={() => {
              setOpen(true);
              load();
            }}
          >
            {t("blocks.storyboard.review")}
          </Button>
        )}
        {job && pending(job) && (
          <Button size="sm" disabled={change.isPending} onClick={() => change.mutate({ job, action: "cancel" })}>
            {t("common.cancel")}
          </Button>
        )}
        {available &&
          !blocked &&
          job?.status === "failed" &&
          job.error !== "storyboard.expired" &&
          job.error !== "storyboard.origin_unavailable" && (
            <Button size="sm" disabled={change.isPending} onClick={() => change.mutate({ job, action: "retry" })}>
              {t("blocks.storyboard.retry")}
            </Button>
          )}
      </div>
      <span className="small muted" role="status">
        {state === "queued" && t("blocks.storyboard.queued")}
        {state === "running" && t("blocks.storyboard.running")}
        {state === "canceled" && t("blocks.storyboard.canceled")}
        {state === "failed" && !blocked && message(job?.error)}
        {available && (blockedMessage ?? (stale && t("blocks.storyboard.stale")))}
        {!available && !state && t("blocks.storyboard.unavailable")}
        {change.isError && changeError !== "block.dm" && message(changeError)}
      </span>
      {job?.artifactId && <ArtifactCard artifact={{ id: job.artifactId, version: 1 }} />}
      <Dialog open={open} onOpenChange={setOpen} title={t("blocks.storyboard.title")} closeLabel={t("common.close")}>
        <DialogBody>
          {review.isPending && <p role="status">{t("blocks.storyboard.loading")}</p>}
          {(blocked || stale || review.isError || request.isError) && (
            <p role="alert">{blockedMessage ?? (stale ? t("blocks.storyboard.stale") : message(error))}</p>
          )}
          {!blocked && !stale && confirmation && (
            <>
              <p>
                {t("blocks.storyboard.summary", {
                  count: confirmation.composition.scenes.length,
                  seconds: confirmation.composition.seconds,
                })}
              </p>
              <p>{t("blocks.storyboard.destination")}</p>
              <ol className="sb-preview__scenes">
                {confirmation.composition.scenes.map((scene) => (
                  <li key={scene.position}>
                    <strong>
                      {scene.title ? `${scene.title} · ` : ""}
                      {scene.seconds}s
                    </strong>
                    <div>{scene.caption}</div>
                  </li>
                ))}
              </ol>
              <Segmented
                label={t("blocks.storyboard.format")}
                options={[
                  { value: "mp4", label: "MP4" },
                  { value: "gif", label: "GIF" },
                ]}
                value={format}
                onValueChange={(value) => {
                  if (request.isPending || (value !== "mp4" && value !== "gif")) return;
                  setConfirmation({ ...confirmation, clientRequestId: newClientId() });
                  request.reset();
                  setFormat(value);
                }}
              />
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button onClick={() => setOpen(false)}>{t("common.close")}</Button>
          {!stale &&
            !blocked &&
            (error === "storyboard.changed" ? (
              <Button onClick={load}>{t("blocks.storyboard.review")}</Button>
            ) : (
              confirmation && (
                <Button variant="primary" loading={request.isPending} onClick={() => request.mutate(confirmation)}>
                  {t("blocks.storyboard.render")}
                </Button>
              )
            ))}
        </DialogFooter>
      </Dialog>
    </section>
  );
}
