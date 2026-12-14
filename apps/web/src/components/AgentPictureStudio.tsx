import {
  type AgentPicture,
  type PhotoMood,
  type PortraitStyle,
  useAgentPictures,
  useAnimatePhoto,
  useChoosePortrait,
  useClearPhotoMoods,
  useDrawPortrait,
  useSetMoodFile,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Dialog, DialogBody, Field, overLimit, PixelSpinner, Segmented, Textarea } from "@talos/ui";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useTextLimit } from "@/hooks/useTextLimit";
import { useToast } from "@/lib/toast";

/** What a state's own file may be: a picture, and where the server makes GIFs also a GIF or a short video. */
const STILL_TYPES = "image/jpeg,image/png,image/webp";
const MOVING_TYPES = "image/gif,video/mp4,video/webm,video/quicktime";

/** The looks a portrait is drawn in; who it is comes from the agent's name and role. */
const STYLES: readonly PortraitStyle[] = ["realistic", "animated", "bot", "pixel"];

/** The states in the order the studio shows them, as the apps draw them (available, at work, asking, asleep). */
const MOODS: readonly PhotoMood[] = ["idle", "working", "waiting", "sleeping"];

/**
 * "Criar com IA" on an agent's photo (docs/adr/doug-0167-animated-agent-pictures.md): a portrait drawn from words on
 * Muse Images 1.0, picked as its photo, then the photo animated in each state, a light GIF each. Everything is paid from
 * the workspace's Doug Wallet, its price on the button that spends it.
 */
export function AgentPictureStudio({
  agent,
  open,
  onClose,
}: {
  agent: { id: string; name: string; photo?: string | null; photoMoods?: Partial<Record<PhotoMood, string>> | null };
  open: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const studio = useAgentPictures(org.id, agent.id, open);
  const draw = useDrawPortrait(org.id, agent.id);
  const choose = useChoosePortrait(org.id, agent.id);
  const animate = useAnimatePhoto(org.id, agent.id);
  const clear = useClearPhotoMoods(org.id, agent.id);
  const upload = useSetMoodFile(org.id, agent.id);
  const picker = useRef<HTMLInputElement>(null);
  const [uploadFor, setUploadFor] = useState<PhotoMood | null>(null);
  const [style, setStyle] = useState<PortraitStyle>("animated");
  const [details, setDetails] = useState("");
  const limit = useTextLimit(500);
  const failed = (error: unknown) => toast.show(errorText(t, error, i18n.language));
  const s = studio.data;
  const moods = s?.moods ?? {};
  const pick = (mood: PhotoMood) => {
    setUploadFor(mood);
    picker.current?.click();
  };
  const missing = MOODS.filter((m) => moods[m]?.status !== "running" && !agent.photoMoods?.[m]);
  const animated = MOODS.some((m) => agent.photoMoods?.[m]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={t("photo.studio.title")}
      description={t("photo.studio.description")}
      closeLabel={t("common.close")}
      unsaved={details.trim().length > 0}
    >
      <DialogBody className="pic-studio">
        <section className="pic-studio__part" aria-labelledby="pic-studio-portrait">
          <h3 id="pic-studio-portrait" className="pic-studio__head">
            {t("photo.studio.portrait")}
          </h3>
          {s && !s.available ? (
            <p className="pic-studio__note">{t("photo.studio.off")}</p>
          ) : s?.portraitCredits === null ? (
            <p className="pic-studio__note">{t("photo.studio.noModel")}</p>
          ) : (
            <form
              className="pic-studio__ask"
              onSubmit={(e) => {
                e.preventDefault();
                draw.mutate(
                  { style, ...(details.trim() ? { details: details.trim() } : {}) },
                  { onSuccess: () => setDetails(""), onError: failed },
                );
              }}
            >
              <Field label={t("photo.studio.style")} group>
                <Segmented<PortraitStyle>
                  label={t("photo.studio.style")}
                  value={style}
                  onValueChange={setStyle}
                  options={STYLES.map((v) => ({ value: v, label: t(`photo.studio.styles.${v}`) }))}
                />
              </Field>
              <Field label={t("photo.studio.details")} example={t("photo.studio.example")}>
                <Textarea rows={2} value={details} limit={limit} onChange={(e) => setDetails(e.currentTarget.value)} />
              </Field>
              <div className="ac-acts">
                <Button
                  type="submit"
                  variant="primary"
                  icon="sparkle"
                  disabled={overLimit(details, limit) || !s}
                  loading={draw.isPending}
                >
                  {t("photo.studio.draw", { credits: s?.portraitCredits ?? "…" })}
                </Button>
              </div>
            </form>
          )}
          {(s?.portraits.length ?? 0) > 0 && (
            <ul className="pic-studio__grid">
              {s?.portraits.map((p) => (
                <li key={p.id} className="pic-studio__tile">
                  <Picture picture={p} alt={p.style ? t(`photo.studio.styles.${p.style}`) : ""} />
                  {p.status === "succeeded" && (
                    <Button
                      size="sm"
                      disabled={choose.isPending}
                      loading={choose.isPending && choose.variables === p.id}
                      onClick={() =>
                        choose.mutate(p.id, {
                          onSuccess: () => toast.show(t("photo.studio.used")),
                          onError: failed,
                        })
                      }
                    >
                      {t("photo.studio.use")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="pic-studio__part" aria-labelledby="pic-studio-moods">
          <h3 id="pic-studio-moods" className="pic-studio__head">
            {t("photo.studio.moods")}
          </h3>
          {!agent.photo ? (
            <p className="pic-studio__note">{t("photo.studio.needPhoto")}</p>
          ) : !s ? null : (
            <>
              <p className="pic-studio__note">{s.mood ? t("photo.studio.moodsHelp") : t("photo.studio.uploadHelp")}</p>
              <input
                ref={picker}
                type="file"
                hidden
                accept={s.upload.moving ? `${STILL_TYPES},${MOVING_TYPES}` : STILL_TYPES}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (!file || !uploadFor) return;
                  if (file.size > s.upload.maxBytes) return toast.show(t("photo.studio.tooBig"));
                  upload.mutate({ mood: uploadFor, file }, { onError: failed });
                }}
              />
              <ul className="pic-studio__grid">
                {MOODS.map((mood) => {
                  const made = moods[mood];
                  const shown = agent.photoMoods?.[mood];
                  const sending = upload.isPending && upload.variables?.mood === mood;
                  return (
                    <li key={mood} className="pic-studio__tile">
                      {made?.status === "running" || made?.status === "failed" || !shown ? (
                        <Picture picture={made ?? null} alt="" still={agent.photo ?? undefined} />
                      ) : (
                        <img className="pic-studio__img" src={shown} alt="" />
                      )}
                      <span className="pic-studio__label">{t(`photo.studio.mood.${mood}`)}</span>
                      {made?.status !== "running" && (
                        <div className="pic-studio__acts">
                          {s.mood && (
                            <Button
                              size="sm"
                              disabled={animate.isPending || sending}
                              onClick={() => animate.mutate([mood], { onError: failed })}
                            >
                              {shown ? t("photo.studio.redo") : t("photo.studio.make")}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            icon="upload"
                            variant={s.mood ? "ghost" : undefined}
                            loading={sending}
                            disabled={upload.isPending}
                            onClick={() => pick(mood)}
                          >
                            {t("photo.studio.upload")}
                          </Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              <div className="ac-acts">
                {s.mood && missing.length > 0 && (
                  <Button
                    variant="primary"
                    icon="sparkle"
                    loading={animate.isPending}
                    onClick={() => animate.mutate(missing, { onError: failed })}
                  >
                    {t("photo.studio.animate", { credits: s.mood.credits * missing.length })}
                  </Button>
                )}
                {animated && (
                  <Button
                    variant="ghost"
                    loading={clear.isPending}
                    onClick={() => clear.mutate(undefined, { onError: failed })}
                  >
                    {t("photo.studio.still")}
                  </Button>
                )}
              </div>
            </>
          )}
        </section>
      </DialogBody>
    </Dialog>
  );
}

/** One picture's square: the file once it's there, the photo with a spinner while it's made, a quiet plate otherwise. */
function Picture({ picture, alt, still }: { picture: AgentPicture | null; alt: string; still?: string }) {
  const { t } = useTranslation();
  if (picture?.status === "succeeded" && picture.url)
    return <img className="pic-studio__img" src={picture.url} alt={alt} />;
  return (
    <span className="pic-studio__img pic-studio__img--wait" data-failed={picture?.status === "failed" || undefined}>
      {still && <img src={still} alt="" />}
      {picture?.status === "running" ? (
        <span className="pic-studio__state">
          <PixelSpinner size={14} />
          {t("photo.studio.making")}
        </span>
      ) : picture?.status === "failed" ? (
        <span className="pic-studio__state" title={picture.error ?? undefined}>
          {t("photo.studio.failed")}
        </span>
      ) : null}
    </span>
  );
}
