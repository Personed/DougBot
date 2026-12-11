import type { VaultItem } from "@talos/client";
import * as Clipboard from "expo-clipboard";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { Text as RNText, StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { DB_FONTES } from "@/brand/tokens";
import { readValueSync, STORED, writeValueSync } from "@/lib/storage";
import { useTheme } from "@/ui/theme";
import { CLIPBOARD_CLEAR_MS, itemTile, parseFavorites, stillOurs, toggleFavorite } from "./logic";

/*
 * Senhas drawn the way the password managers people know draw it, on the redesign's stage (docs/adr/doug-0057-redesign-vidro-celular.md:
 * the night's near-black or the light stage, the brand's lime for what is a link, rule 7: no blue): the round vault
 * switcher and the search in clear glass on the light stage (rule 10: no gray wells), colored category tiles, the item
 * in a sheet with its fields in one card. And what goes with it: a copy that leaves the clipboard on its own, and the
 * items starred on this phone.
 */

export function useVaultLook() {
  const { scheme } = useTheme();
  return scheme === "dark" ? DARK : LIGHT;
}

const DARK = {
  bg: "#0B0C0B",
  pill: "rgba(255, 255, 255, 0.07)",
  /** The pill's and the search's rim: none on the night (its faint plate is enough). */
  pillRim: "transparent",
  pillInk: "#B4B8B0",
  ink: "#FAFAFA",
  sub: "#A3A79F",
  card: "#151614",
  sep: "#252723",
  sheet: "#171816",
  field: "#20221F",
  fieldSep: "#2C2E2A",
  label: "#F59E0B",
  link: "#D97706",
  chip: "#20221F",
  face: "#3A3D37",
};
const LIGHT: typeof DARK = {
  bg: "#F4F4F5",
  // Clear glass: white with a bright rim, never a gray well.
  pill: "rgba(255, 255, 255, 0.62)",
  pillRim: "rgba(255, 255, 255, 0.95)",
  pillInk: "#4A4D47",
  ink: "#111311",
  sub: "#5A5E57",
  card: "#FFFFFF",
  sep: "#E2E5DF",
  sheet: "#F4F4F5",
  field: "#FFFFFF",
  fieldSep: "#E2E5DF",
  label: "#92400e",
  link: "#92400e",
  chip: "#FFFFFF",
  face: "#D6DAD2",
};

export const vaultText = {
  regular: DB_FONTES.texto400,
  medium: DB_FONTES.texto500,
  semibold: DB_FONTES.texto600,
  bold: DB_FONTES.texto700,
} as const;

/** The star of Favoritos (filled when the item is one). */
export function StarGlyph({ color, size = 17, filled = false }: { color: string; size?: number; filled?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
      <Path
        d="m12 3.8 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z"
        stroke={color}
        strokeWidth={1.6}
        strokeLinejoin="round"
        fill={filled ? color : "none"}
      />
    </Svg>
  );
}

/** An item's tile: two letters of its site on its color, rounded like an app icon. */
export function ItemTile({ item, size }: { item: Pick<VaultItem, "title" | "website">; size: number }) {
  const tile = itemTile(item);
  return (
    <View
      style={[
        styles.tile,
        { width: size, height: size, borderRadius: Math.round(size * 0.27), backgroundColor: tile.color },
      ]}
    >
      <RNText maxFontSizeMultiplier={1} style={[styles.tileText, { fontSize: Math.round(size * 0.36) }]}>
        {tile.letters}
      </RNText>
    </View>
  );
}

// ── Copy, then take it back ─────────────────────────────────────────────────────────────────────────────────

let clearing: ReturnType<typeof setTimeout> | null = null;

/**
 * Puts a field on the clipboard (marked sensitive where the system has the flag: Android keeps it out of its preview)
 * and, a minute later, takes it back if it is still what the app copied. False when the system refused.
 */
export async function copyForAMinute(text: string): Promise<boolean> {
  const ok = await Clipboard.setStringAsync(text, { android: { isSensitive: true } }).then(
    (r) => r !== false,
    () => false,
  );
  if (!ok) return false;
  if (clearing) clearTimeout(clearing);
  clearing = setTimeout(() => {
    clearing = null;
    Clipboard.getStringAsync()
      .then((now) => (stillOurs(now, text) ? Clipboard.setStringAsync("") : undefined))
      .catch(() => {});
  }, CLIPBOARD_CLEAR_MS);
  return true;
}

// ── Favorites on this phone ─────────────────────────────────────────────────────────────────────────────────

const listeners = new Set<() => void>();
let raw: string | null | undefined;
const read = () => {
  if (raw === undefined) raw = readValueSync(STORED.vaultFavorites);
  return raw;
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** The items this person starred in this workspace, on this phone, and the star's toggle. */
export function useVaultFavorites(orgId: string) {
  const current = useSyncExternalStore(subscribe, read, read);
  const ids = useMemo(() => new Set(parseFavorites(current, orgId)), [current, orgId]);
  const toggle = useCallback(
    (itemId: string) => {
      raw = toggleFavorite(read(), orgId, itemId);
      writeValueSync(STORED.vaultFavorites, raw);
      for (const fn of listeners) fn();
    },
    [orgId],
  );
  return { ids, toggle };
}

const styles = StyleSheet.create({
  tile: { alignItems: "center", justifyContent: "center" },
  tileText: { fontFamily: vaultText.bold, color: "#FFFFFF" },
});
