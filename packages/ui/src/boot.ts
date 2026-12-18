/** Minimal boot entry for initial web chunks without importing non-boot components/avatars. */
export { BRAND_NAME, brandName, setClientProductName, subscribeBrand } from "./brand/doug";
export { installLiquidGlass } from "./brand/liquid-glass";
export {
  type AgentAppearance,
  type AgentColor,
  type AgentFullLook,
  agentGradient,
  normalizeAppearance,
} from "./components/AgentLook";
export { BootButton as Button } from "./components/BootButton";
export { BootChip as Chip } from "./components/BootChip";
export { BootEmptyState } from "./components/BootEmptyState";
export { codeAndBold } from "./components/CodeWords";
export {
  FieldContext,
  FormActions,
  FormStack,
  Input,
  type InputProps,
  Locked,
  PickerHeading,
  useFieldControl,
  useLocked,
} from "./components/FieldCore";
export { DOUG_LOGO_URL, DougLogoImage, DougMark, Logo, LogoMark, type LogoProps, LogoWord } from "./components/Logo";
export { type MessageLook, MessageLookContext } from "./components/MessageLookContext";
export type { RunWho } from "./components/RunPixels";
export {
  SKELETON_DELAY_MS,
  Skeleton,
  SkeletonCard,
  SkeletonConversation,
  SkeletonConversationRows,
  SkeletonGroup,
  SkeletonList,
  TopProgress,
  useDelayed,
} from "./components/Skeleton";
export { cx } from "./cx";
export { composes, OPEN_LAYER, trackInput, typingInField } from "./device";
export { matchesNow, TOUCH, useMatchMedia } from "./hooks/useMatchMedia";
export { useMotionCue } from "./hooks/useMotionCue";
export { BootIcon as Icon } from "./icons/BootIcon";
export { initialsOf } from "./names";
export { onSight, sight, watchSight } from "./sight";
export { switchTheme } from "./theme";
export { installTitleTips } from "./title-tips";
