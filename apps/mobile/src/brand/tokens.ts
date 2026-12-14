/**
 * TALOS: os tokens da marca (`--db-*` de identidade/talos-identidade/tokens.css, IDENTIDADE.md §4–6) em TS,
 * para o app de celular. Puro (sem React Native), para os testes.
 *
 * - Escuro: o palco da identidade, valor por valor.
 * - Claro: a identidade só define a assinatura em fundo claro (`#FAFAFA` com tinta `#0A0A0A`, §3). O resto do claro
 *   sai das mesmas regras: palco claro, cartões brancos, tinta quase preta, e o verde que vira texto ou borda usa a
 *   variante escura (`verdeEscuro`), que passa AA (≥ 4,5:1) no palco claro. O verde de fundo (botão principal, o Doug)
 *   é o mesmo nos dois temas: a tinta em cima dele tem contraste de sobra.
 */
export type DbScheme = "dark" | "light";

export interface DbTokens {
  /** Palco: fundo de tudo. */
  palco: string;
  /** Vidro: painéis e janelas. */
  palco2: string;
  /** Sobre vidro: campos e mensagens. */
  palco3: string;
  /** Elevado: item ativo, a mensagem do usuário. */
  palco4: string;
  linha: string;
  linha2: string;
  linha3: string;
  texto: string;
  texto2: string;
  texto3: string;
  verde: string;
  verdeClaro: string;
  verdeFundo: string;
  verdeTinta: string;
  /** Verde a 12%: fundo do item escolhido. */
  verdeSuave: string;
  /** Verde a 35%: borda do campo ativo. */
  verdeLuz: string;
  /** O verde quando vira texto, ícone ou borda fina: no escuro o próprio; no claro a variante escura (AA). */
  verdeTexto: string;
  atencao: string;
  erro: string;
  vidro: string;
  vidroLeve: string;
  vidroBorda: string;
  vidroBrilho: string;
  /** Vidro de peça pequena (gradiente de cima para baixo). */
  vidroCartao: readonly [string, string];
}

/** O botão verde: os três tons, de cima para baixo (`--db-verde-botao`). */
export const VERDE_BOTAO = {
  colors: ["#F59E0B", "#D97706", "#B45309"] as const,
  locations: [0, 0.55, 1] as const,
};

/** Cores dos bots (§4). Turquesa e fúcsia ficam livres para os próximos. Bot novo nunca é verde. */
export const CORES_BOTS = {
  verde: "#D97706",
  rosa: "#EC4899",
  ciano: "#22D3EE",
  laranja: "#FB923C",
  violeta: "#A78BFA",
  amarelo: "#FACC15",
  azul: "#60A5FA",
  turquesa: "#2DD4BF",
  fucsia: "#E879F9",
} as const;

/** O verde escuro do claro: #B45309 no palco #FAFAFA dá 5,9:1, e no branco 6,4:1. */
export const VERDE_ESCURO = "#B45309";

export const DB_DARK: DbTokens = {
  palco: "#050505",
  palco2: "#18181B",
  palco3: "#1F1F23",
  palco4: "#27272A",
  linha: "#27272A",
  linha2: "#333338",
  linha3: "#52525B",
  texto: "#FAFAFA",
  texto2: "#A1A1AA",
  texto3: "#71717A",
  verde: "#D97706",
  verdeClaro: "#F59E0B",
  verdeFundo: "#B45309",
  verdeTinta: "#050505",
  verdeSuave: "rgba(217, 119, 6, 0.14)",
  verdeLuz: "rgba(245, 158, 11, 0.34)",
  verdeTexto: "#D97706",
  atencao: "#F5B544",
  erro: "#F2555A",
  vidro: "rgba(24, 24, 27, 0.78)",
  vidroLeve: "rgba(24, 24, 27, 0.58)",
  vidroBorda: "rgba(255, 255, 255, 0.086)",
  vidroBrilho: "rgba(255, 255, 255, 0.06)",
  vidroCartao: ["rgba(255, 255, 255, 0.043)", "rgba(255, 255, 255, 0.016)"],
};

export const DB_LIGHT: DbTokens = {
  palco: "#FAFAFA",
  palco2: "#FFFFFF",
  palco3: "#F4F4F5",
  palco4: "#E4E4E7",
  linha: "#E4E4E7",
  linha2: "#D4D4D8",
  linha3: "#A1A1AA",
  texto: "#09090B",
  texto2: "#52525B",
  // 4,6:1 no palco claro: o "discreto" ainda lê (AA para texto pequeno).
  texto3: "#71717A",
  verde: "#D97706",
  verdeClaro: "#F59E0B",
  verdeFundo: "#B45309",
  verdeTinta: "#050505",
  verdeSuave: "rgba(217, 119, 6, 0.14)",
  verdeLuz: "rgba(180, 83, 9, 0.36)",
  verdeTexto: VERDE_ESCURO,
  atencao: "#9A5B00",
  erro: "#C42B30",
  vidro: "rgba(255, 255, 255, 0.82)",
  vidroLeve: "rgba(255, 255, 255, 0.64)",
  vidroBorda: "rgba(9, 9, 11, 0.08)",
  vidroBrilho: "rgba(255, 255, 255, 0.9)",
  vidroCartao: ["rgba(255, 255, 255, 0.9)", "rgba(255, 255, 255, 0.7)"],
};

export const dbTokens = (scheme: DbScheme): DbTokens => (scheme === "dark" ? DB_DARK : DB_LIGHT);

/**
 * Raios: base 6 px; peças aninhadas sobem em degraus pequenos (8, 14 e 16) para preservar cantos concêntricos. Sem pílulas.
 * Cantos concêntricos: o raio de dentro é o de fora menos a folga (`concentrico`).
 */
export const DB_RAIO = { r1: 6, r2: 6, r3: 8, r4: 14, r5: 16 } as const;

/** Folga mínima entre a borda de um contêiner e o que está dentro: controles 12, cartões e composer 16, painéis 20–24. */
export const DB_FOLGA = { controle: 12, cartao: 16, painel: 20, painelLargo: 24 } as const;

/** O raio de uma peça junto do canto de outra: externo − folga, nunca menos que 4. */
export const concentrico = (externo: number, folga: number) => Math.max(4, externo - folga);

/** Famílias carregadas pelo expo-font (`src/providers/fonts.ts`): um nome por peso, como o React Native pede. */
export const DB_FONTES = {
  titulo800: "SpaceGrotesk_700Bold",
  titulo700: "SpaceGrotesk_600SemiBold",
  titulo500: "SpaceGrotesk_500Medium",
  texto400: "Geist_400Regular",
  texto500: "Geist_500Medium",
  texto600: "Geist_600SemiBold",
  texto700: "Geist_700Bold",
  codigo400: "JetBrainsMono_400Regular",
  codigo500: "JetBrainsMono_500Medium",
} as const;

/** A família Geist do peso pedido (o React Native não escolhe peso dentro de uma família carregada por arquivo). */
export function geistDoPeso(peso: string | number | undefined): string {
  const p = Number(peso ?? 400);
  if (p >= 700) return DB_FONTES.texto700;
  if (p >= 600) return DB_FONTES.texto600;
  if (p >= 500) return DB_FONTES.texto500;
  return DB_FONTES.texto400;
}

/** A família Space Grotesk do peso pedido (títulos e nomes: 800, 700 e 500). */
export function spaceGroteskDoPeso(peso: string | number | undefined): string {
  const p = Number(peso ?? 800);
  if (p >= 800) return DB_FONTES.titulo800;
  if (p >= 600) return DB_FONTES.titulo700;
  return DB_FONTES.titulo500;
}
