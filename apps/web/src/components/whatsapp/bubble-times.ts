/** The room kept between a bubble's last word and its time when they share a line. */
const TIME_GAP = 12;

/**
 * A text bubble's time goes on its last line of words where it fits ("Obrigado 17:15"), as in a chat app: it does
 * when a room as wide as the time, put right after the words, stays on their last line. Where it doesn't, the time
 * stays under the words and the bubble is as wide as its words (a room kept on a line of its own would widen the
 * bubble to its limit).
 *
 * `list` holds the bubbles: each `.wa-bubble[data-time]` with its `.wa-bubble__text`, the `.wa-bubble__room` that ends
 * it and its `.wa-bubble__meta`. Marks each one `data-time="line"` or `"under"` (whatsapp.css draws both). Every write,
 * then every read: the list is laid out twice, never once per bubble. Where nothing is laid out (a test's document)
 * every time stays under its words.
 */
export function placeTimes(list: HTMLElement) {
  const parts = [...list.querySelectorAll<HTMLElement>(".wa-bubble[data-time]")].flatMap((bubble) => {
    const text = bubble.querySelector<HTMLElement>(":scope > .wa-bubble__text");
    const meta = bubble.querySelector<HTMLElement>(":scope > .wa-bubble__meta");
    const room = text?.querySelector<HTMLElement>(":scope > .wa-bubble__room");
    return text && meta && room ? [{ bubble, text, meta, room }] : [];
  });
  for (const part of parts) part.bubble.dataset.time = "line";
  const widths = parts.map((part) => Math.ceil(part.meta.getBoundingClientRect().width));
  parts.forEach((part, i) => {
    part.room.style.width = `${(widths[i] ?? 0) + TIME_GAP}px`;
  });
  const fits = parts.map((part) => {
    const words = document.createRange();
    words.selectNodeContents(part.text);
    words.setEndBefore(part.room);
    const lines = typeof words.getClientRects === "function" ? [...words.getClientRects()] : [];
    if (lines.length === 0) return false;
    return part.room.getBoundingClientRect().top < Math.max(...lines.map((line) => line.bottom));
  });
  parts.forEach((part, i) => {
    if (!fits[i]) part.bubble.dataset.time = "under";
  });
}
