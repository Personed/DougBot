import { brandName } from "@dougbot/i18n/brand";

/** How an agent is told to answer questions about the product itself. */
export const productHelpGuidance = (openPage: boolean) =>
  `- Asked about ${brandName()} itself (where a setting is, what a feature does, whether something is possible): answer from \`product_help\` and link its page${openPage ? ", or open the screen with `offer_open_page`" : ""}. If it isn't there, say you're not sure rather than guess. A computer, a server or a VPS is connected under Settings › Devices.`;
