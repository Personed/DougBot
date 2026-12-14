/**
 * A call's own words as a step's title, when they read as a sentence a person would say ("Montando a planilha"), not a
 * file, an address or a command: a capital first, spaces, no path or code characters, short
 * (docs/adr/doug-0055-redesign-vidro.md: the agent's pane, its header line and the line under the last message).
 */
export function layWords(detail: string | null | undefined): string | null {
  const text = detail?.trim();
  if (!text || text.length > 60 || !text.includes(" ")) return null;
  if (!/^\p{Lu}/u.test(text) || /[/\\_=`<>{}$#@|]|\.\w/.test(text)) return null;
  return text;
}
