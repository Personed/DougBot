import { useStoryboardPreview } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { generativeWords } from "@talos/i18n";
import { Alert, Button } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

export function StoryboardExports({
  orgId,
  id,
  version,
  part,
  disabled,
}: {
  orgId: string;
  id: string;
  version: number;
  part: string;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation();
  const words = generativeWords(i18n.language);
  const render = useStoryboardPreview(orgId, id);
  const error = render.error ? errorText(t, render.error, i18n.language) : null;
  return (
    <div className="spec-block__exports">
      <div className="spec-block__tl-acts">
        {(["mp4", "gif"] as const).map((format) => (
          <Button
            key={format}
            variant="ghost"
            size="sm"
            disabled={disabled || render.isPending}
            loading={render.isPending && render.variables?.format === format}
            onClick={() => render.mutate({ version, part, format, locale: i18n.language })}
          >
            {words.preview} {format.toUpperCase()}
          </Button>
        ))}
        {render.data && (
          <Link to="/org/$orgId/drive/$fileId" params={{ orgId, fileId: render.data.id }} search={{}}>
            {words.openPreview}
          </Link>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
