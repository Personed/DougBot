/** Keyboard operation of a live block slider. React Native reports Android DPAD arrows with their W3C codes. */
export type SliderKeyAction = "increment" | "decrement" | "first" | "last";

export function sliderKeyAction(code: string): SliderKeyAction | null {
  switch (code) {
    case "ArrowRight":
    case "ArrowUp":
      return "increment";
    case "ArrowLeft":
    case "ArrowDown":
      return "decrement";
    case "Home":
      return "first";
    case "End":
      return "last";
    default:
      return null;
  }
}

export function sliderValueForKey(
  action: SliderKeyAction,
  value: number,
  min: number,
  max: number,
  step: number,
): number {
  const next = action === "first" ? min : action === "last" ? max : value + (action === "increment" ? step : -step);
  return Number(Math.min(max, Math.max(min, next)).toFixed(10));
}
