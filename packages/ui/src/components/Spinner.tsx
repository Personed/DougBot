import { PixelSpinner } from "./PixelSpinner";

/**
 * Inline spinner (buttons, long actions): the Doug's outline (PixelSpinner), neutral. Decorative:
 * the control says what's happening. Under 16 it is the 14px orbit.
 */
export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return <PixelSpinner size={size >= 32 ? 32 : size >= 24 ? 24 : size >= 16 ? 16 : 14} className={className} />;
}
