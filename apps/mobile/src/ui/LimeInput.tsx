import type { Ref } from "react";
import { TextInput, type TextInputInstance, type TextInputProps } from "react-native";
import { useTheme } from "./theme";

/** The brand's caret: the lime on the night, a deeper green on the light stage (5.6:1 on stage, 6.5:1 on white). */
export const CARET = { dark: "#F59E0B", light: "#92400e" } as const;

/**
 * A text input with the brand's caret and selection (the redesign's fields, docs/adr/doug-0057-redesign-vidro-celular.md:
 * never the system's white or blue caret). Everything else is the platform's `TextInput`; a caller's own colors win.
 */
export function LimeInput({ ref, ...props }: TextInputProps & { ref?: Ref<TextInputInstance | null> }) {
  const { scheme } = useTheme();
  return (
    <TextInput
      ref={ref}
      keyboardAppearance={scheme}
      selectionColor={CARET[scheme]}
      cursorColor={CARET[scheme]}
      {...props}
    />
  );
}
