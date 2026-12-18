const en = {
  title: "Storyboard preview",
  enlarge: "Enlarge scene",
  shrink: "Shrink scene",
  review: "Review preview",
  render: "Generate preview",
  retry: "Try again",
  loading: "Loading scenes…",
  summary: (count: number, seconds: number) => `${count} scenes · ${seconds} seconds`,
  destination: "The file goes to this conversation and its Drive. It won’t be sent to WhatsApp.",
  format: "Output format",
  queued: "Waiting to generate",
  running: "Generating preview…",
  canceled: "Preview canceled",
  length: "A preview can have up to 12 scenes and last up to 60 seconds.",
  duration: "Use consecutive scene ranges with positive durations, starting at zero.",
  caption: "A caption is too long for this preview.",
  media: "This preview does not support external media.",
  changed: "The storyboard changed. Review it again before generating a preview.",
  stale: "Open the latest storyboard version to generate a preview.",
  blockedDm: "You can’t generate a new preview while messages are blocked in this conversation.",
  busy: "Too many previews are waiting. Try again shortly.",
  failed: "Couldn’t generate the preview. Try again.",
  publishFailed: "Couldn’t save the preview. Check Drive storage and try again.",
  origin: "You no longer have access to the source conversation.",
  expired: "The temporary preview expired. Generate a new one.",
  unavailable: "Preview rendering isn’t available on this server.",
};

const ptBR: typeof en = {
  title: "Prévia do roteiro",
  enlarge: "Ampliar cena",
  shrink: "Reduzir cena",
  review: "Revisar prévia",
  render: "Gerar prévia",
  retry: "Tentar de novo",
  loading: "Carregando cenas…",
  summary: (count: number, seconds: number) => `${count} cenas · ${seconds} segundos`,
  destination: "O arquivo fica nesta conversa e no Drive. Nada é enviado ao WhatsApp.",
  format: "Formato do arquivo",
  queued: "Na fila para gerar",
  running: "Gerando prévia…",
  canceled: "Prévia cancelada",
  length: "A prévia aceita até 12 cenas e dura no máximo 60 segundos.",
  duration: "Use intervalos consecutivos com duração positiva, começando do zero.",
  caption: "Uma legenda é longa demais para esta prévia.",
  media: "Esta prévia não aceita mídia externa.",
  changed: "O roteiro mudou. Revise de novo antes de gerar a prévia.",
  stale: "Abra a versão mais recente do roteiro para gerar uma prévia.",
  blockedDm: "Não é possível gerar uma nova prévia enquanto o envio de mensagens estiver bloqueado nesta conversa.",
  busy: "Há muitas prévias na fila. Tente novamente em instantes.",
  failed: "Não deu para gerar a prévia. Tente de novo.",
  publishFailed: "Não deu para salvar a prévia. Confira o espaço no Drive e tente de novo.",
  origin: "Você não tem mais acesso à conversa de origem.",
  expired: "A prévia temporária expirou. Gere uma nova.",
  unavailable: "Este servidor não pode gerar prévias.",
};

export function storyboardPreviewStrings(language: string, subject: "storyboard" | "science" = "storyboard") {
  const copy = language.split("-")[0] === "pt" ? ptBR : en;
  if (subject !== "science") return copy;
  const pt = language.split("-")[0] === "pt";
  return {
    ...copy,
    title: pt ? "Prévia da explicação" : "Explanation preview",
    changed: pt
      ? "A explicação mudou. Revise de novo antes de gerar a prévia."
      : "The explanation changed. Review it again before generating a preview.",
    stale: pt
      ? "Abra a versão mais recente da explicação para gerar uma prévia."
      : "Open the latest explanation version to generate a preview.",
  };
}
