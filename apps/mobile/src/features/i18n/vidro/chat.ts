/** The redesign's words for chat (docs/adr/doug-0057-redesign-vidro-celular.md), English (the source) and Brazilian Portuguese. */
export const chatEn = {
  chat: {
    /** The header's line while an agent works and its words don't fit. */
    working: "working…",
    you: "You",
    /** The last name in a group's header line ("Rosa, Sony, Doug and you"). */
    youLower: "you",
    /** An approval card's second button: opens what it will do, where Refuse is. */
    seeFirst: "See first",
    /** An approval's one button, by what it does (the mockups' "Pode postar"); anything else says Aprovar. */
    approveAs: { publish: "Post it", send: "Send it" },
    /** An agent's options (pictures to pick from): the one it would use, checked, and what to do with it. */
    pick: {
      use: "Use #{{n}}",
      change: "Change something",
      useReply: "Go with #{{n}}.",
      saved: "Saved all {{count}} to Files",
      savedOne: "Saved to Files",
    },
    /** Where a run's plan is, after its step on the working line. */
    planStep: "{{done}} of {{total}}",
    /** The composer's empty field in a conversation: who it goes to. */
    talkTo: "Talk to {{name}}",
    /** An agent's conversation: with its article in the languages that have one ("Fale com o Doug"). */
    talkToAgent: "Talk to {{name}}",
    talkToAgent_female: "Talk to {{name}}",
    newSession: "New session",
    earlierSessions: "Earlier sessions",
    noEarlierSessions: "No earlier sessions here yet.",
    sessionsLoading: "Loading the sessions…",
    sessionsUnreadable: "Couldn't read the sessions now.",
    openFailed: "Couldn't open this conversation right now.",
    openFailedHint: "Check the connection and try again.",
    conversation: "Conversation",
    wholeConversation: "The whole conversation",
    sessionFrom: "Session of {{day}}",
    sessionFailed: "The session didn't change. Try again.",
    sessionsLocal: "For now only the screen starts over. The agent still remembers the earlier conversation.",
    /** A new session's quiet first line, for everyone in the conversation: who started it. */
    sessionStartedBy: "{{name}} started a new session",
    sessionStartedByYou: "You started a new session",
    sessionNotAllowed: "Only people who can write in this conversation can start a new session in it.",
    /** Under an earlier session in "Sessões anteriores", while its summary is written or when it couldn't be. */
    sessionSummarizing: "Writing this session's summary…",
    sessionSummaryFailed: "This session's summary couldn't be written. Its messages are all there.",
    /** The earlier session's summary, by part. */
    sessionDecided: "Decided",
    sessionStillOpen: "Still open",
    sessionFiles: "Files",
    see: "see",
    seeSteps: "See the steps",
    stepsTitle: "What it is doing",
    startedNow: "{{name}} · started now",
    startedAgo_one: "{{name}} · started {{count}} min ago",
    startedAgo_other: "{{name}} · started {{count}} min ago",
    tabNow: "Now",
    tabScreen: "Screen",
    tabFiles: "Files",
    screenText: "Watch {{name}}'s computer live while it works.",
    screenOpen: "Open the screen",
    filesText: "What gets made shows in the conversation when it is done, and stays in Files.",
    filesOpen: "Open Files",
    stop: "Stop",
    idea: "Give an idea",
    liveVoice: "Live voice",
    liveVoiceWith: "Live voice with {{name}}",
    liveSince: "Live voice · {{time}}",
    shareScreen: "Show your screen",
    minimize: "Minimize",
    voiceOffTitle: "Live voice isn't on yet",
    voiceOffOwner:
      "Turn it on in Settings › AI and plan › Voice (or Settings › General › Voice), on TALOS on your computer. Then talk to your agents out loud here.",
    voiceOffAsk: "Ask whoever runs this workspace to turn live voice on.",
    callMe: "Call me",
    callSomeone: "Call someone",
    mainChat: "Main chat",
    agentInfo: "Agent info",
  },
};

export const chatPtBR = {
  chat: {
    /** The header's line while an agent works and its words don't fit. */
    working: "trabalhando…",
    you: "Você",
    /** O último nome na linha do topo de um grupo ("Rosa, Sony, Doug e você"). */
    youLower: "você",
    /** O segundo botão de um pedido de aprovação: abre o que ele vai fazer, onde fica Recusar. */
    seeFirst: "Ver antes",
    /** O botão de uma aprovação, pelo que ela faz (o "Pode postar" dos mockups); o resto diz Aprovar. */
    approveAs: { publish: "Pode postar", send: "Pode enviar" },
    /** As opções de um agente (imagens para escolher): a que ele usaria, marcada, e o que fazer com ela. */
    pick: {
      use: "Usar a {{n}}ª",
      change: "Mudar algo",
      useReply: "Pode usar a {{n}}ª.",
      saved: "Salvei as {{count}} em Arquivos",
      savedOne: "Salvei em Arquivos",
    },
    /** Onde está o plano de um trabalho, depois do passo na linha de trabalho. */
    planStep: "{{done}} de {{total}}",
    /** O campo vazio do composer numa conversa: para quem vai. */
    talkTo: "Fale com {{name}}",
    /** A conversa com um agente: com o artigo ("Fale com o Doug", "Fale com a Rosa"). */
    talkToAgent: "Fale com o\u00a0{{name}}",
    talkToAgent_female: "Fale com a\u00a0{{name}}",
    newSession: "Nova sessão",
    earlierSessions: "Sessões anteriores",
    noEarlierSessions: "Ainda não há sessões anteriores aqui.",
    sessionsLoading: "Carregando as sessões…",
    sessionsUnreadable: "Não deu para ler as sessões agora.",
    openFailed: "Não deu para abrir esta conversa agora.",
    openFailedHint: "Confira a conexão e tente de novo.",
    conversation: "Conversa",
    wholeConversation: "A conversa inteira",
    sessionFrom: "Sessão de {{day}}",
    sessionFailed: "A sessão não mudou. Tente de novo.",
    sessionsLocal: "Por enquanto só a tela recomeça. O agente ainda lembra da conversa anterior.",
    sessionStartedBy: "{{name}} começou uma nova sessão",
    sessionStartedByYou: "Você começou uma nova sessão",
    sessionNotAllowed: "Só quem pode escrever nesta conversa pode começar uma nova sessão nela.",
    sessionSummarizing: "Escrevendo o resumo desta sessão…",
    sessionSummaryFailed: "Não deu para escrever o resumo desta sessão. As mensagens estão todas lá.",
    sessionDecided: "Decidido",
    sessionStillOpen: "Em aberto",
    sessionFiles: "Arquivos",
    see: "ver",
    seeSteps: "Ver os passos",
    stepsTitle: "O que está fazendo",
    startedNow: "{{name}} · começou agora",
    startedAgo_one: "{{name}} · começou há {{count}} min",
    startedAgo_other: "{{name}} · começou há {{count}} min",
    tabNow: "Agora",
    tabScreen: "Tela",
    tabFiles: "Arquivos",
    screenText: "Veja o computador de {{name}} ao vivo enquanto trabalha.",
    screenOpen: "Abrir a tela",
    filesText: "O que fica pronto aparece na conversa quando termina, e fica em Arquivos.",
    filesOpen: "Abrir Arquivos",
    stop: "Parar",
    idea: "Dar uma ideia",
    liveVoice: "Voz ao vivo",
    liveVoiceWith: "Voz ao vivo com {{name}}",
    liveSince: "Voz ao vivo · {{time}}",
    shareScreen: "Mostrar a tela",
    minimize: "Minimizar",
    voiceOffTitle: "A voz ao vivo ainda não está ligada",
    voiceOffOwner:
      "Ligue em Configurações › IA e plano › Voz (ou Configurações › Geral › Voz), no TALOS do computador. Depois é só falar com seus agentes aqui.",
    voiceOffAsk: "Peça para quem cuida deste workspace ligar a voz ao vivo.",
    callMe: "Me ligue",
    callSomeone: "Ligar para alguém",
    mainChat: "Conversa principal",
    agentInfo: "Info do agente",
  },
};
