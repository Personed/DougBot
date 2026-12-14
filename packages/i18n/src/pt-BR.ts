import type { LocaleStrings } from "./plurals";
import { ptBRBoot } from "./pt-BR-boot";
import { ptBRRest } from "./pt-BR-rest";
import { mergeLocaleTrees } from "./tree";

/**
 * Português do Brasil. English (`en.ts`) is the source: `test/locales.test.ts` checks this file holds every key,
 * plural form and placeholder of it. The comments here are notes for translators.
 * Rules (docs/design/design-system/README.md): short sentences, active voice,
 * no exclamation marks, buttons start with a verb, "agentes" in lower case.
 */
export const ptBR = mergeLocaleTrees(ptBRBoot, ptBRRest) satisfies LocaleStrings;
