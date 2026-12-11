import { ApiError, newClientId, useAiStatus, useApi, useAuthConfig } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { formatBytes } from "@talos/client/lib/files";
import { aiStateOf } from "@talos/client/lib/no-ai";
import { rightHandOf } from "@talos/client/lib/right-hand";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  type Expression,
  Icon,
  InfoHint,
  modKey,
  overLimit,
  PixelSpinner,
  Textarea,
} from "@talos/ui";
import { useMutation } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useTextLimit } from "@/hooks/useTextLimit";
import { deviceFacts, FILE_LIMITS, type Reported } from "@/lib/feedback";
import { useToast } from "@/lib/toast";
import { useConnectionStatus } from "@/realtime/context";
import { TeamScene } from "./TeamScene";

/** As the server takes it (`FEEDBACK_MAX`). */
const MAX = 4000;
/** Facts the app sends, one short of the server's count: it adds the person's role. */
const FACTS = 39;
const MB = 1024 * 1024;
/** How long the agent keeps taking notes after the last key, and its stars after the form is sent. */
const NOTING_MS = 900;
const STARS_MS = 1600;
const ACCEPT_PICTURES = "image/png,image/jpeg,image/gif,image/webp,image/heic";
const ACCEPT = `${ACCEPT_PICTURES},video/mp4,video/quicktime,video/webm`;

/** An envelope of white glass with a soft ink line, whatever the theme: it stands on the team's stage. */
function Envelope({ sent }: { sent: boolean }) {
  return (
    <svg className="arrival-envelope" data-sent={sent ? "" : undefined} viewBox="0 0 44 32" aria-hidden="true">
      <rect
        x="1"
        y="1"
        width="42"
        height="30"
        rx="6"
        fill="#fff"
        stroke="#151514"
        strokeOpacity="0.85"
        strokeWidth="2"
      />
      <path
        d="M4 5l18 14 18-14"
        fill="none"
        stroke="#151514"
        strokeOpacity="0.85"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A file on the form: `id` once the server has it. */
interface Added {
  key: number;
  name: string;
  size: number;
  kind: "image" | "video";
  /** A picture's own bytes, shown small. */
  preview: string | null;
  id: string | null;
}

/**
 * The feedback form (ADR 0160): what the person writes goes by email to whoever runs this server, with what they
 * chose to show (the thing they right-clicked, pictures, a video) and what the app knows of where they are. The
 * right hand stands on the sky with an envelope: it takes notes while the person types, and the envelope flies once
 * it is sent. It only illustrates: no agent reads or sends anything.
 */
export function FeedbackModal({ reported, onClose }: { reported: Reported | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const toast = useToast();
  const dir = useDirectory(org.id);
  const status = useAiStatus(org.id);
  const connection = useConnectionStatus();
  const config = useAuthConfig().data;
  // Read by the TALOS team: on its own servers, and from one whose operator gave no address (pictures only).
  const relay = config?.feedbackRelay === true;
  const team = config?.cloud === true || relay;
  const where = useRouterState({ select: (s) => s.location.pathname });
  const route = useRouterState({ select: (s) => s.matches.at(-1)?.routeId ?? "" });
  const params = useRouterState({ select: (s) => JSON.stringify(s.matches.at(-1)?.params ?? {}) });
  const lead = rightHandOf(dir.agents) ?? dir.agents[0];
  const [text, setText] = useState("");
  const textLimit = useTextLimit(MAX);
  const [sent, setSent] = useState(false);
  const [noting, setNoting] = useState(false);
  const [face, setFace] = useState<Expression>();
  // The thing reported, until the form is sent; its words, until the person takes them out.
  const [about, setAbout] = useState(reported);
  const [quoting, setQuoting] = useState(Boolean(reported?.about.text));
  const [files, setFiles] = useState<Added[]>([]);
  // Doug: device details are opt-in, so nothing about the browser leaves the page unless the person ticks this.
  const [withDevice, setWithDevice] = useState(false);
  const keys = useRef(0);
  // One id per message: sent again after a failure, the server sends it once.
  const id = useRef(newClientId());
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!noting) return;
    const timer = setTimeout(() => setNoting(false), NOTING_MS);
    return () => clearTimeout(timer);
  }, [noting]);
  useEffect(() => {
    if (!sent) return;
    setFace("star");
    const timer = setTimeout(() => setFace("happy"), STARS_MS);
    return () => clearTimeout(timer);
  }, [sent]);
  // Closed without sending: what was uploaded goes now, not in an hour.
  const held = useRef<Added[]>([]);
  held.current = sent ? [] : files;
  useEffect(
    () => () => {
      for (const f of held.current) {
        if (f.preview) URL.revokeObjectURL(f.preview);
        if (f.id) void api.system.dropFeedbackFile(f.id).catch(() => {});
      }
    },
    [api],
  );

  const refuse = (key: "type" | "large" | "many", file?: File, mb = 0) => {
    const said = {
      type: relay ? "feedback.photoType" : "feedback.fileType",
      large: "feedback.fileTooLarge",
      many: relay ? "feedback.photosTooMany" : "feedback.fileTooMany",
    } as const;
    toast.show(t(said[key], { name: file?.name ?? "", mb, images: FILE_LIMITS.images }), "error");
  };
  const add = (list: File[]) => {
    let images = files.filter((f) => f.kind === "image").length;
    let videos = files.filter((f) => f.kind === "video").length;
    for (const file of list) {
      const kind = file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : null;
      if (!kind || (relay && kind === "video")) {
        refuse("type");
        continue;
      }
      const mb = kind === "image" ? FILE_LIMITS.imageMb : FILE_LIMITS.videoMb;
      if (file.size > mb * MB) {
        refuse("large", file, mb);
        continue;
      }
      if (kind === "image" ? images >= FILE_LIMITS.images : videos >= FILE_LIMITS.videos) {
        refuse("many");
        break;
      }
      if (kind === "image") images++;
      else videos++;
      const key = ++keys.current;
      const preview = kind === "image" && file.type !== "image/heic" ? URL.createObjectURL(file) : null;
      setFiles((all) => [...all, { key, name: file.name, size: file.size, kind, preview, id: null }]);
      api.system.uploadFeedbackFile(file).then(
        (stored) => setFiles((all) => all.map((f) => (f.key === key ? { ...f, id: stored.id, name: stored.name } : f))),
        (error: unknown) => {
          setFiles((all) => all.filter((f) => f.key !== key));
          if (preview) URL.revokeObjectURL(preview);
          const code = error instanceof ApiError ? error.code : "";
          if (code === "feedback.file_type") refuse("type");
          else if (code === "feedback.file_too_large") refuse("large", file, mb);
          else toast.show(errorText(t, error), "error");
        },
      );
    }
  };
  const remove = (file: Added) => {
    setFiles((all) => all.filter((f) => f.key !== file.key));
    if (file.preview) URL.revokeObjectURL(file.preview);
    if (file.id) void api.system.dropFeedbackFile(file.id).catch(() => {});
  };

  /** What the app knows of where the person is, for whoever reads the email. */
  const facts = (): [string, string][] => {
    const at = JSON.parse(params) as Record<string, string>;
    const agent = at.agentId ? dir.agentById.get(at.agentId) : undefined;
    const rest = Object.entries(at).filter(([k]) => k !== "orgId" && k !== "agentId");
    const list: [string, string][] = [
      ["Route", route],
      ["Workspace mode", org.mode ?? "team"],
      ["Language", i18n.language],
      ["Connection", connection],
      ...(agent
        ? ([
            [
              "Agent",
              `${agent.name} (@${agent.handle}), model ${agent.model}, ${aiStateOf(status.data, agent.id) ?? "state unknown"}`,
            ],
          ] as [string, string][])
        : []),
      ...(at.agentId ? ([["Agent id", at.agentId]] as [string, string][]) : []),
      ...rest.map(([k, v]): [string, string] => [`Param ${k}`.slice(0, 40), String(v)]),
      ...(about?.facts ?? []),
      // Doug: only when the person asked for them.
      ...(withDevice ? deviceFacts() : []),
    ];
    return list.filter(([, v]) => v !== "").slice(0, FACTS);
  };

  const send = useMutation({
    meta: { silent: true },
    mutationFn: () =>
      api.system.sendFeedback({
        id: id.current,
        text: text.trim(),
        orgId: org.id,
        where,
        app: "web",
        ...(about ? { about: { ...about.about, text: quoting ? about.about.text : undefined } } : {}),
        facts: facts(),
        files: files.flatMap((f) => (f.id ? [f.id] : [])),
      }),
    onError: (error) => toast.show(errorText(t, error), "error"),
    onSuccess: () => {
      id.current = newClientId();
      for (const f of files) if (f.preview) URL.revokeObjectURL(f.preview);
      setSent(true);
    },
  });
  const uploading = files.some((f) => f.id === null);
  const ready = text.trim() !== "" && !overLimit(text, textLimit) && !send.isPending && !uploading;
  const title = sent ? t("feedback.thanks") : t("feedback.ask");
  const quote = quoting ? (about?.about.text ?? "") : "";
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={title}
      closeLabel={t("common.close")}
      width={480}
      bare
      initialFocus={box}
      // What was typed or added stays until it is sent or given up with a button.
      unsaved={!sent && (text.trim() !== "" || files.length > 0)}
      className="arrival arrival-feedback"
    >
      <div className="arrival-hero">
        <TeamScene
          agents={lead ? [lead] : []}
          lead={lead?.id}
          writing={noting && !sent}
          expression={sent ? face : undefined}
        >
          <Envelope sent={sent} />
        </TeamScene>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="close"
          className="arrival-hero__close"
          aria-label={t("common.close")}
          onClick={onClose}
        />
      </div>
      <div className="arrival-lede" aria-live="polite">
        <p className="arrival-lede__title" aria-hidden="true">
          {title}
        </p>
        <p className="arrival-lede__text">
          {sent
            ? t("feedback.reply", { email: me.user.email })
            : t(team ? "feedback.goesCloud" : "feedback.goesServer")}
        </p>
      </div>
      {sent ? (
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => {
              setText("");
              setFiles([]);
              setAbout(null);
              setQuoting(false);
              setSent(false);
            }}
          >
            {t("feedback.another")}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) send.mutate();
          }}
        >
          <DialogBody>
            {about && (
              <div className="arrival-about">
                <span className="arrival-about__title">
                  {about.message && about.about.label
                    ? t("feedback.aboutMessage", { name: about.about.label })
                    : about.about.label
                      ? t("feedback.aboutItem", { name: about.about.label })
                      : t("feedback.aboutThis")}
                </span>
                {quote && <blockquote className="arrival-about__text">{quote}</blockquote>}
                {quote && (
                  <button type="button" className="arrival-about__drop" onClick={() => setQuoting(false)}>
                    {t("feedback.aboutDrop")}
                  </button>
                )}
              </div>
            )}
            <Textarea
              ref={box}
              className="arrival-feedback__text"
              rows={about ? 4 : 5}
              limit={textLimit}
              value={text}
              aria-label={t("feedback.ask")}
              placeholder={t("feedback.placeholder")}
              onChange={(e) => {
                setText(e.target.value);
                setNoting(true);
              }}
              // A screenshot on the clipboard is added as a file.
              onPaste={(e) => {
                const pasted = [...e.clipboardData.files];
                if (pasted.length === 0) return;
                e.preventDefault();
                add(pasted);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && ready) {
                  e.preventDefault();
                  send.mutate();
                }
              }}
            />
            {files.length > 0 && (
              <ul className="arrival-files">
                {files.map((f) => (
                  <li key={f.key}>
                    {f.preview ? (
                      <img className="arrival-files__thumb" src={f.preview} alt="" />
                    ) : (
                      <span className="arrival-files__thumb" aria-hidden="true">
                        <Icon name={f.kind === "video" ? "play" : "image"} />
                      </span>
                    )}
                    <span className="arrival-files__name">{f.name}</span>
                    <span className="arrival-files__size">
                      {f.id === null ? (
                        <PixelSpinner size={14} label={t("feedback.uploading", { name: f.name })} />
                      ) : (
                        formatBytes(i18n.language, f.size)
                      )}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon="close"
                      aria-label={t("feedback.removeFile", { name: f.name })}
                      onClick={() => remove(f)}
                    />
                  </li>
                ))}
              </ul>
            )}
            {/* Doug: opt-in device details, with what goes behind the ⓘ. */}
            <div className="row" style={{ alignItems: "center", gap: 8 }}>
              <Checkbox
                id="feedback-device"
                checked={withDevice}
                onCheckedChange={setWithDevice}
                aria-describedby="feedback-device-hint"
              />
              <span className="ac-hintline">
                <label htmlFor="feedback-device">{t("feedback.device")}</label>
                <InfoHint id="feedback-device-hint" name={t("common.about", { label: t("feedback.device") })}>
                  {t("feedback.deviceHint")}
                </InfoHint>
              </span>
            </div>
            <div className="arrival-feedback__attach">
              <input
                ref={picker}
                type="file"
                hidden
                multiple
                accept={relay ? ACCEPT_PICTURES : ACCEPT}
                onChange={(e) => {
                  add([...(e.target.files ?? [])]);
                  e.target.value = "";
                }}
              />
              <Button type="button" variant="ghost" size="sm" icon="attach" onClick={() => picker.current?.click()}>
                {t(relay ? "feedback.attachPhoto" : "feedback.attach")}
              </Button>
              <span className="arrival-feedback__limits">
                {relay
                  ? t("feedback.photosHint", { images: FILE_LIMITS.images, imageMb: FILE_LIMITS.imageMb })
                  : t("feedback.filesHint", {
                      images: FILE_LIMITS.images,
                      imageMb: FILE_LIMITS.imageMb,
                      videoMb: FILE_LIMITS.videoMb,
                      days: FILE_LIMITS.days,
                    })}
              </span>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              icon="send"
              kbd={[modKey(), "↵"]}
              disabled={!ready}
              loading={send.isPending}
            >
              {t("feedback.send")}
            </Button>
          </DialogFooter>
        </form>
      )}
    </Dialog>
  );
}
