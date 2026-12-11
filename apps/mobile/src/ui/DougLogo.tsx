import { memo, useId, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { SvgXml } from "react-native-svg";
import { iconSvg } from "@/brand/doug-icons.js";

/**
 * TALOS's official logo, also Doug's own face everywhere (rule 6 of the redesign): the lime piece with the Doug
 * peeking from the corner, drawn once by the identity's code.
 */
export const DOUG_LOGO_XML = iconSvg({ ground: "day", color: "green", face: "normal", pose: "peek" });

/**
 * An SVG's ids made its own (`fp` → `fp-r3`, and every `url(#…)`/`href="#…"` with them): a page that draws the logo
 * several times (a browser) resolves each gradient and clip to the first copy's otherwise, and later copies lose them.
 */
export function scopeSvgIds(xml: string, scope: string): string {
  const ids = [...xml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1] ?? "");
  let out = xml;
  for (const id of ids) {
    const own = `${id}-${scope}`;
    out = out
      .split(`id="${id}"`)
      .join(`id="${own}"`)
      .split(`url(#${id})`)
      .join(`url(#${own})`)
      .split(`href="#${id}"`)
      .join(`href="#${own}"`);
  }
  return out;
}

/** The logo at `size`, its corner as the app icon's (24% of the side). */
export const DougLogo = memo(function DougLogo({ size }: { size: number }) {
  const scope = useId().replace(/[^a-zA-Z0-9]/g, "");
  const xml = useMemo(() => scopeSvgIds(DOUG_LOGO_XML, scope), [scope]);
  return (
    <View
      style={[styles.box, { width: size, height: size, borderRadius: Math.round(size * 0.28) }]}
      accessibilityElementsHidden
      importantForAccessibility="no"
    >
      <SvgXml xml={xml} width={size} height={size} />
    </View>
  );
});

const styles = StyleSheet.create({ box: { overflow: "hidden" } });
