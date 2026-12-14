import type { ArtifactRef, Message } from "@talos/client";
import { useArtifact } from "@talos/client";
import { filesShown } from "@talos/client/lib/artifacts";
import { offersOptions, pickOf, savedFilesOf } from "@talos/client/lib/file-pick";
import { generationLookOf } from "@talos/client/lib/generation-look";
import { Button, Icon } from "@talos/ui";
import { createContext, lazy, Suspense, useContext } from "react";
import { useTranslation } from "react-i18next";
import { ImageSet, useMaybeArtifactViewer } from "@/components/artifacts/ArtifactViewer";
import { GenCard } from "@/components/artifacts/GenCard";
import { IMAGE_EXPECTED_MS } from "@/components/artifacts/ImageMaking";
import { useChannelActions } from "@/components/channel-actions";
import { useOrg } from "@/components/org-context";

const LazyArtifactCard = lazy(() =>
  import("@/components/artifacts/ArtifactCard").then((m) => ({ default: m.ArtifactCard })),
);

/** The conversation's open offer (`openPickOf`): the only message whose options show "Usar a 1ª" and "Mudar algo". */
export const OpenPickContext = createContext<string | null>(null);

/**
 * A message's files (docs/adr/doug-0055-redesign-vidro.md, as the mock's covers): past 5, "+ N files" opens the
 * viewer on the rest; with several agent options, the one the agent would use (`meta.pick`, else the first) has the
 * lime rim and a check; on the open offer, "Usar a 1ª" answers with that choice and "Mudar algo" puts the message in
 * the box as the one being answered; under them, what its proof says was saved ("Salvei as 3 em Arquivos").
 */
export function PickedFiles({ message, refs }: { message: Message; refs: ArtifactRef[] }) {
  const { t } = useTranslation();
  const actions = useChannelActions();
  const viewer = useMaybeArtifactViewer();
  const { org } = useOrg();
  const open = useContext(OpenPickContext) === message.id;
  // Options only when the agent marked the one it would use: several files alone are a delivery, shown as files.
  const options = message.author.type === "agent" && refs.length >= 2 && offersOptions(message.meta);
  const marked = pickOf(message.meta);
  const chosen = options ? (refs.find((r) => r.id === marked) ?? refs[0]) : undefined;
  const n = chosen ? refs.indexOf(chosen) + 1 : 1;
  const saved = message.author.type === "agent" ? savedFilesOf(message.meta) : 0;
  const shown = options ? refs : refs.slice(0, filesShown(refs.length));
  const hidden = refs.length - shown.length;
  const openRest = () => {
    const first = refs.slice(shown.length).find((r) => !r.deleted);
    const set = refs.flatMap((r) => (r.deleted ? [] : [{ id: r.id, version: r.version }]));
    if (first) viewer?.open(first.id, first.version, set);
  };
  const lone = refs.length === 1 && refs[0] && !refs[0].deleted ? refs[0] : null;
  // A lone generated picture or video is in its frame, with its model, its price and "Usar na Mídia" (ADR doug-0011).
  // What the reply's link says first: the frame from the first paint, never a plain card swapped for it.
  const carried = lone ? generationLookOf(lone) : null;
  const read = useArtifact(org.id, lone && !carried ? lone.id : null, lone?.version).data?.generation;
  const made = carried ?? read;
  return (
    <>
      {lone && made ? (
        <div className="artifact-cards">
          <GenCard
            slides={[
              {
                key: lone.id,
                kind: made.kind,
                state: "done",
                since: Date.parse(made.createdAt),
                expectedMs: IMAGE_EXPECTED_MS,
                artifactId: lone.id,
                version: lone.version ?? 1,
                facts: made,
              },
            ]}
          />
        </div>
      ) : (
        <ImageSet refs={refs}>
          <div className="artifact-cards" data-options={options || undefined}>
            {shown.map((r) =>
              !options ? (
                <Suspense key={`${r.id}@${r.version}`} fallback={null}>
                  <LazyArtifactCard artifact={r} />
                </Suspense>
              ) : (
                <div key={`${r.id}@${r.version}`} className="pick-file" data-picked={r === chosen || undefined}>
                  <Suspense fallback={null}>
                    <LazyArtifactCard artifact={r} />
                  </Suspense>
                  {r === chosen && (
                    <span className="pick-file__check" role="img" aria-label={t("places.pick.use", { n })}>
                      <Icon name="check" size={14} />
                    </span>
                  )}
                </div>
              ),
            )}
            {hidden > 0 && (
              <button type="button" className="artifact-tile artifact-tile--more" onClick={openRest}>
                {t("artifacts.moreFiles", { count: hidden })}
              </button>
            )}
          </div>
        </ImageSet>
      )}
      {options && open && actions && (
        <div className="pick-acts">
          <Button
            variant="primary"
            size="sm"
            className="pick-acts__use"
            onClick={() => actions.resend(t("places.pick.useReply", { n }))}
          >
            {t("places.pick.use", { n })}
          </Button>
          {actions.reply && (
            <Button size="sm" className="pick-acts__change" onClick={() => actions.reply?.(message)}>
              {t("places.pick.change")}
            </Button>
          )}
        </div>
      )}
      {saved > 0 && (
        <p className="pick-saved">
          <Icon name="check" size={14} />
          {saved === 1 ? t("places.pick.savedOne") : t("places.pick.saved", { count: saved })}
        </p>
      )}
    </>
  );
}
