import "i18next";
import type { Translations } from "@talos/i18n";

// The newest public checkout/pricing trees are typed at runtime by the locale tests but excluded here: i18next's
// recursive key type is already at TypeScript's instantiation limit, and every use of these fixed keys is explicit.
type TypedTranslations = Omit<Translations, "billing" | "companies"> & {
  billing: Omit<Translations["billing"], "pix">;
  companies: Omit<Translations["companies"], "landing"> & {
    landing: Omit<Translations["companies"]["landing"], "hero" | "platform" | "pricing"> & {
      hero: Omit<Translations["companies"]["landing"]["hero"], "status">;
    };
  };
};

// Makes `t("shell.approvals")` type-checked against the English source.
declare module "i18next" {
  interface CustomTypeOptions {
    resources: { translation: TypedTranslations };
    // This translation set is too large for type-level interpolation extraction; key checking stays on,
    // but i18next does not instantiate every `{{variable}}` type into each call's options.
    parseInterpolation: false;
  }
}
