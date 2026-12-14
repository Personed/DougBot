/** The studio cards share their action labels between the web and the phone. */
export function generativeWords(locale: string) {
  return locale.toLowerCase().startsWith("pt")
    ? {
        openDiagram: "Abrir diagrama",
        closeDiagram: "Fechar diagrama",
        diagramNode: "Nó do diagrama",
        move: "Mover nó",
        left: "Mover à esquerda",
        right: "Mover à direita",
        up: "Mover para cima",
        down: "Mover para baixo",
        loading: "Carregando…",
        handoffs: "Colaboração entre agentes",
        details: "Ver resultado",
        preview: "Gerar prévia",
        renderFailed: "Não foi possível gerar a prévia.",
        renderBusy: "Aguarde para gerar outra prévia.",
        renderLimit: "Use até 12 cenas e 60 segundos.",
        openPreview: "Abrir prévia",
        chartChanged: "O gráfico mudou. Abra a seleção de painel novamente.",
      }
    : {
        openDiagram: "Open diagram",
        closeDiagram: "Close diagram",
        diagramNode: "Diagram node",
        move: "Move node",
        left: "Move left",
        right: "Move right",
        up: "Move up",
        down: "Move down",
        loading: "Loading…",
        handoffs: "Agent collaboration",
        details: "View result",
        preview: "Create preview",
        renderFailed: "The preview could not be created.",
        renderBusy: "Wait before creating another preview.",
        renderLimit: "Use up to 12 scenes and 60 seconds.",
        openPreview: "Open preview",
        chartChanged: "The chart changed. Open the dashboard picker again.",
      };
}
