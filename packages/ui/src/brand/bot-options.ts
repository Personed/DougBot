import type { TALOSForma, TALOSOpcoes } from "./talos-avatar.js";
import type { FormaDoKit, OpcoesDoAvatar } from "./talos-avatares.js";

/**
 * A free agent's form (picked from its trade in `brand/talos-time.ts`) as the kit's figure of the same trade, the
 * one the team's bot of that trade has. `squircle` (no trade found) stays as it is.
 */
export const FIGURA_DA_FORMA: Record<TALOSForma, FormaDoKit> = {
  petala: "flor",
  monitor: "monitor-mesa",
  quadrado: "megafone",
  torre: "torre-xadrez",
  moeda: "saco",
  hexagono: "chip",
  squircle: "squircle",
};

/**
 * Who is drawn, in the kit's words. Every key is always there: `atualizar` merges, so a key left out would keep the
 * value of the bot drawn before.
 *
 * This conversion is pure data on purpose: a still portrait may load the canvas kit later, but the first paint never
 * loads it only to translate the agent's shape.
 */
export function opcoesDoBot(bot: TALOSOpcoes, classico = false): OpcoesDoAvatar {
  if (bot.bot) {
    return { bot: bot.bot, classico, forma: undefined, cor: undefined, olho: undefined, acessorio: undefined };
  }
  const forma = bot.forma ?? "squircle";
  // A free figure (`botDoAgente` for an agent the six trades don't name) is the kit's own; the classic drawing keeps
  // the drawer's form.
  const figura = classico ? forma : (bot.figura ?? FIGURA_DA_FORMA[forma]);
  return {
    bot: undefined,
    classico: false,
    forma: figura,
    cor: bot.cor,
    olho: bot.olhos,
    // The headset is SONY's own detail: a free agent's monitor comes without it, as in the SVG drawer.
    acessorio: figura === "monitor-mesa" ? null : bot.acessorio,
  };
}
