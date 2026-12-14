/** The words `whatsapp_send`'s approval card keeps; an approver's edit writes them again (`approval-drafts.ts`). */
export function whatsappSendCard(input: { text?: unknown; file?: unknown }) {
  const text = typeof input.text === "string" ? input.text.trim() : "";
  const file = typeof input.file === "string" ? input.file.trim() : "";
  return {
    title: file ? "Send a file on WhatsApp" : "Send a WhatsApp message",
    detail: [file ? `File ${file}` : "", text.length > 400 ? `${text.slice(0, 400)}…` : text]
      .filter(Boolean)
      .join("\n"),
  };
}
