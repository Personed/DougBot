import "i18next";
import type { en } from "@talos/i18n";

type CoreTranslation = Omit<typeof en, "blocks"> & { blocks: Omit<typeof en.blocks, "storyboard"> };

// Makes `t("shell.approvals")` type-checked against the English source. Interpolation values stay runtime-checked:
// parsing every merged translation's placeholders at type level exceeds TypeScript's instantiation depth.
declare module "i18next" {
  interface CustomTypeOptions {
    resources: { translation: CoreTranslation };
    parseInterpolation: false;
  }
}
