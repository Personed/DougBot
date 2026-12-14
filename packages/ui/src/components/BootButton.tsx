import { lazy, Suspense } from "react";
import { BootIcon } from "../icons/BootIcon";
import { type ButtonProps, type ButtonVariant, createButton } from "./ButtonCore";

export type { ButtonProps, ButtonVariant };

const LazySpinner = lazy(() => import("./Spinner").then((m) => ({ default: m.Spinner })));

function BootSpinner(props: { size?: number; className?: string }) {
  return (
    <Suspense fallback={null}>
      <LazySpinner {...props} />
    </Suspense>
  );
}

/** Boot-safe Button using `BootIcon` and lazy `Spinner` so entry bundles avoid pulling the full icon atlas or PixelSpinner. */
export const BootButton = createButton(BootIcon, BootSpinner);
