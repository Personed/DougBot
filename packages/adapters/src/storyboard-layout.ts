/** Text layout shared by the portrait review and FFmpeg. Browser-safe, no file or process access. */
export function storyboardCaptionLines(text: string) {
  return text
    .replaceAll("\r\n", "\n")
    .split("\n")
    .flatMap((line) => {
      const letters = [...line];
      return letters.length === 0
        ? [""]
        : Array.from({ length: Math.ceil(letters.length / 25) }, (_, i) => letters.slice(i * 25, i * 25 + 25).join(""));
    });
}
