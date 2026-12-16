const columns = 25;

/** Shared by the vertical preview and FFmpeg. Prefer spaces without increasing a caption's
 * original row count. A long word or a full template can still use all 25 code points per row. */
export function storyboardCaptionLines(text: string) {
  return text
    .replaceAll("\r\n", "\n")
    .split("\n")
    .flatMap((line) => {
      const letters = [...line];
      const rows = Math.ceil(letters.length / columns);
      const lines: string[] = [];
      let start = 0;
      for (let left = rows - 1; left > 0; left--) {
        const end = start + columns;
        // Count the separating space in the preceding row. Keep explicit breaks and blank lines.
        const space = letters.slice(start, end).lastIndexOf(" ");
        const split = start + space + 1;
        if (space > 0 && letters[end] !== " " && letters.length - split <= left * columns) {
          lines.push(letters.slice(start, split - 1).join(""));
          start = split;
        } else {
          lines.push(letters.slice(start, end).join(""));
          start = end;
        }
      }
      lines.push(letters.slice(start).join(""));
      return lines;
    });
}
