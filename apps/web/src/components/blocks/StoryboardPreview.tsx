import {
  newClientId,
  type StoryboardApi,
  type StoryboardFormat,
  type StoryboardJob,
  type StoryboardReview,
} from "@talos/client";
import { errorCode } from "@talos/client/lib/errors";
import { Button, Dialog, DialogBody, DialogFooter, Segmented } from "@talos/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { ArtifactCard } from "../artifacts/ArtifactCard";
import { storyboardPreviewStrings } from "./storyboard-preview-strings";

const pending = (job: StoryboardJob | null | undefined) => job?.status === "queued" || job?.status === "running";

type Source = { orgId: string; id: string; version: number; part: string; subject?: "storyboard" | "science" };

export function StoryboardPreview(source: Source) {
  const api = useApi().storyboard;
  return api ? <Preview {...source} api={api} /> : null;
}

function Preview({ orgId, id, version, part, subject = "storyboard", api }: Source & { api: StoryboardApi }) {
  const { t, i18n } = useTranslation();
  const copy = storyboardPreviewStrings(i18n.language, subject);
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
        return copy.length;
      case "storyboard.duration":
        return copy.duration;
      case "storyboard.caption":
        return copy.caption;
      case "storyboard.unsupported_media":
        return copy.media;
      case "storyboard.changed":
        return copy.changed;
      case "storyboard.busy":
        return copy.busy;
      case "storyboard.publish_failed":
        return copy.publishFailed;
      case "storyboard.origin_unavailable":
        return copy.origin;
      case "storyboard.expired":
        return copy.expired;
      case "storyboard.unavailable":
        return copy.unavailable;
      default:
        return copy.failed;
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
  const blockedMessage = blocked ? copy.blockedDm : null;
  return (
    <section className="sb-preview" aria-label={copy.title}>
      <div className="ac-acts">
        {available && !blocked && !stale && !pending(job) && (
          <Button
            size="sm"
            onClick={() => {
              setOpen(true);
              load();
            }}
          >
            {copy.review}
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
              {copy.retry}
            </Button>
          )}
      </div>
      <span className="small muted" role="status">
        {state === "queued" && copy.queued}
        {state === "running" && copy.running}
        {state === "canceled" && copy.canceled}
        {state === "failed" && !blocked && message(job?.error)}
        {available && (blockedMessage ?? (stale && copy.stale))}
        {!available && !state && copy.unavailable}
        {change.isError && changeError !== "block.dm" && message(changeError)}
      </span>
      {job?.artifactId && (
        <div className="artifact-cards">
          <ArtifactCard artifact={{ id: job.artifactId, version: 1 }} />
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen} title={copy.title} closeLabel={t("common.close")}>
        <DialogBody>
          {review.isPending && <p role="status">{copy.loading}</p>}
          {(blocked || stale || review.isError || request.isError) && (
            <p role="alert">{blockedMessage ?? (stale ? copy.stale : message(error))}</p>
          )}
          {!blocked && !stale && confirmation && (
            <>
              <p>{copy.summary(confirmation.composition.scenes.length, confirmation.composition.seconds)}</p>
              <p>{copy.destination}</p>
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
                label={copy.format}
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
              <Button onClick={load}>{copy.review}</Button>
            ) : (
              confirmation && (
                <Button variant="primary" loading={request.isPending} onClick={() => request.mutate(confirmation)}>
                  {copy.render}
                </Button>
              )
            ))}
        </DialogFooter>
      </Dialog>
    </section>
  );
}
