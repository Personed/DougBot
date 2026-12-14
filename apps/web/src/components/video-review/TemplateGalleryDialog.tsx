import { useVideoTemplates, type VideoTemplateView } from "@talos/client";
import { Chip, Dialog, DialogBody, EmptyState, Spinner } from "@talos/ui";
import { ErrorState } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useReviewWords } from "./words";
import "./timeline-studio.css";

/*
 * Sony's editing styles (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md), the same list the agent shows
 * in a chat before it edits: each with its moving preview, its shape, what it suits and the techniques it uses. A
 * person picks one by asking Sony in any conversation, so the gallery only shows.
 */

function StyleCard({ style, w }: { style: VideoTemplateView; w: ReturnType<typeof useReviewWords> }) {
  const aspect =
    style.aspect ?? (style.resolution && style.resolution.width > style.resolution.height ? "16:9" : "9:16");
  const summary = style.summary ?? style.description;
  return (
    <li className="vr-style" data-aspect={aspect}>
      <span className="vr-style__preview">
        {style.previewUrl ? (
          <img src={style.previewUrl} alt={w.templates.preview(style.name)} loading="lazy" decoding="async" />
        ) : null}
        <span className="vr-style__aspect">{aspect}</span>
      </span>
      <span className="vr-style__words">
        <span className="vr-style__name">{style.name}</span>
        {summary && <span className="vr-style__summary">{summary}</span>}
        {style.bestFor && (
          <span className="vr-style__best">
            <b>{w.templates.bestFor}:</b> {style.bestFor}
          </span>
        )}
        {style.tags && style.tags.length > 0 && (
          <span className="vr-style__tags">
            {style.tags.map((tag) => (
              <Chip key={tag}>{tag}</Chip>
            ))}
          </span>
        )}
      </span>
    </li>
  );
}

export function TemplateGalleryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { org } = useOrg();
  const w = useReviewWords();
  const styles = useVideoTemplates(org.id, open);
  const list = styles.data ?? [];
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={w.templates.title}
      description={w.templates.description}
      closeLabel={w.templates.close}
      width={720}
      className="vr-styles-dialog"
    >
      <DialogBody>
        {styles.isError && <ErrorState error={styles.error} onRetry={() => void styles.refetch()} />}
        {styles.isPending && styles.fetchStatus !== "idle" && <Spinner />}
        {(styles.isSuccess || styles.fetchStatus === "idle") && !styles.isError && list.length === 0 && (
          <EmptyState size="panel" icon="video" title={w.templates.empty}>
            {w.templates.hint}
          </EmptyState>
        )}
        {list.length > 0 && (
          <>
            <ul className="vr-styles">
              {list.map((style) => (
                <StyleCard key={style.id} style={style} w={w} />
              ))}
            </ul>
            <p className="vr-styles__hint">{w.templates.hint}</p>
          </>
        )}
      </DialogBody>
    </Dialog>
  );
}
