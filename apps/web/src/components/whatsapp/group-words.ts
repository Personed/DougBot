import { useTranslation } from "react-i18next";

/**
 * Words of a WhatsApp group's autopilot (docs/adr/doug-0161-whatsapp-group-autopilot.md), in Portuguese and English
 * like the feature's other words (`words.ts`).
 */
const en = {
  open: "Autopilot",
  title: "Autopilot in this group",
  state: {
    default: "Default",
    off: "Off",
    suggest: "Suggests",
    reply_only: "Replies",
    autopilot: "Autopilot",
  },
  mode: "What the agent does here",
  modeHint:
    "Default follows the number: the agent answers when called, without tools. Autopilot works with the agent's tools in a private channel of the workspace, where its approvals are asked.",
  modes: {
    off: "Nothing: stays out of this group",
    suggest: "Suggests a reply for a person to send",
    reply_only: "Replies by itself, without tools",
    autopilot: "Autopilot: works with its tools",
  },
  agent: "Who answers",
  agentNumber: "The number's agent",
  trigger: "When it answers",
  triggers: {
    mention: "Only when called (@ or its name)",
    session: "When called, then for 30 quiet minutes",
    always: "Every message (it may stay quiet)",
  },
  senders: "Whose messages count",
  sendersHint:
    "Only the team: a sender counts only when their own WhatsApp conversation is linked to them as a member. With anyone else, the agent can't read what is internal or change anything without an approval in the app.",
  senderPolicies: {
    team_only: "Only the team's members",
    allowlist: "Members and the numbers below",
    anyone: "Anyone in the group",
  },
  allowlist: "Allowed numbers",
  allowlistExample: "One per line, with the country code: +55 11 99999-0001",
  instructions: "Instructions for this group",
  instructionsExample: "Ex.: answer only about orders; tag the sales team on prices.",
  quiet: "Quiet after a person writes (minutes)",
  quietExample: "Empty: the number's own",
  channel: "Its work and approvals are in the channel",
  approvals: "Approvals and passwords are never given in the group: only in the app.",
  mixedWarning:
    "People outside the workspace will reach the agent: it reads only what is public and asks before any change.",
  readOnly: "Only someone who manages connectors changes this.",
  save: "Save",
  saved: "Autopilot saved",
  cancel: "Cancel",
  close: "Close",
  badNumber: "A number isn't valid",
};

export type GroupWords = typeof en;

const ptBR: GroupWords = {
  open: "Piloto automático",
  title: "Piloto automático neste grupo",
  state: {
    default: "Padrão",
    off: "Desligado",
    suggest: "Sugere",
    reply_only: "Responde",
    autopilot: "Piloto automático",
  },
  mode: "O que o agente faz aqui",
  modeHint:
    "Padrão segue o número: o agente responde quando chamado, sem ferramentas. O piloto automático trabalha com as ferramentas do agente num canal privado do workspace, onde as aprovações são pedidas.",
  modes: {
    off: "Nada: fica fora deste grupo",
    suggest: "Sugere uma resposta para alguém enviar",
    reply_only: "Responde sozinho, sem ferramentas",
    autopilot: "Piloto automático: trabalha com as ferramentas",
  },
  agent: "Quem responde",
  agentNumber: "O agente do número",
  trigger: "Quando responde",
  triggers: {
    mention: "Só quando chamado (@ ou o nome)",
    session: "Quando chamado, e por 30 minutos de conversa",
    always: "Toda mensagem (pode ficar quieto)",
  },
  senders: "De quem as mensagens valem",
  sendersHint:
    "Só a equipe: alguém vale só quando a conversa do WhatsApp dessa pessoa está ligada a ela como membro. Com outras pessoas, o agente não lê o que é interno nem muda nada sem uma aprovação no app.",
  senderPolicies: {
    team_only: "Só os membros da equipe",
    allowlist: "Membros e os números abaixo",
    anyone: "Qualquer pessoa do grupo",
  },
  allowlist: "Números permitidos",
  allowlistExample: "Um por linha, com o código do país: +55 11 99999-0001",
  instructions: "Instruções para este grupo",
  instructionsExample: "Ex.: responda só sobre pedidos; chame o comercial em preços.",
  quiet: "Silêncio depois que alguém escreve (minutos)",
  quietExample: "Vazio: o do número",
  channel: "O trabalho e as aprovações ficam no canal",
  approvals: "Aprovações e senhas nunca são dadas no grupo: só no app.",
  mixedWarning:
    "Pessoas de fora do workspace vão falar com o agente: ele lê só o que é público e pede antes de qualquer mudança.",
  readOnly: "Só quem gerencia conectores muda isto.",
  save: "Salvar",
  saved: "Piloto automático salvo",
  cancel: "Cancelar",
  close: "Fechar",
  badNumber: "Um número não é válido",
};

/** The words in the person's language: Portuguese for `pt-*`, English for every other. */
export function useGroupWords(): GroupWords {
  const { i18n } = useTranslation();
  return i18n.language?.toLowerCase().startsWith("pt") ? ptBR : en;
}
