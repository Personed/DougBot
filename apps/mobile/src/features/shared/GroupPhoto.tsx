import { GROUP_FACES } from "@talos/client/lib/group-faces";
import { useMemo, useState } from "react";
import { Image, StyleSheet, View } from "react-native";
import { appHeaders, lastCookie } from "@/lib/auth";
import { photoSource } from "@/lib/photo";
import { serverUrl } from "@/lib/server";
import { useTheme } from "@/ui/theme";
import { Face } from "./Face";
import { Tile } from "./parts";

/** Who a group's faces are drawn from: its agents first (the mockups' pairs), then its people. */
export type GroupFace = { type: string; id: string };

/**
 * A group's face (this fork's channel photo, `channels.icon`: `/api/app/channel-icons/…`): a circle, as on the web, on
 * the stage's color with a thin ring. Without a photo, or when it fails, two of its faces (the redesign's `.pair`,
 * docs/adr/doug-0057-redesign-vidro-celular.md; `groupFaces` picks them: two agents), else the "#" tile.
 */
export function GroupPhoto({
  icon,
  size,
  faces,
}: {
  icon?: string | null | undefined;
  size: number;
  /** Two of the group's agents (`groupFaces`) stand in for a missing photo; fewer draw the "#". */
  faces?: readonly GroupFace[] | undefined;
}) {
  const { colors } = useTheme();
  const source = useMemo(() => photoSource(icon ?? null, serverUrl(), appHeaders(lastCookie())), [icon]);
  const [failed, setFailed] = useState(false);
  // Two faces or none: one alone reads as a conversation with that one (`groupFaces`).
  if ((!source || failed) && faces && faces.length >= GROUP_FACES) return <FacePair faces={faces} size={size} />;
  if (!source || failed) return <Tile icon="hash" size={size} />;
  return (
    <View
      style={[
        styles.ring,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderColor: colors.glassEdge,
          backgroundColor: colors.sunken,
        },
      ]}
    >
      <Image
        source={source}
        onError={() => setFailed(true)}
        resizeMode="cover"
        style={{ width: size, height: size, borderRadius: size / 2 }}
        accessibilityIgnoresInvertColors
      />
    </View>
  );
}

/**
 * Two faces in one square (the mockups' `.pair`): the first at the top left, the second at the bottom right over it,
 * each two thirds of the square, ringed in the stage's color so they read apart.
 */
export function FacePair({ faces, size }: { faces: readonly GroupFace[]; size: number }) {
  const { scheme } = useTheme();
  const [first, second] = faces;
  if (!first || !second) return null;
  const each = Math.round(size * (2 / 3));
  const ring = scheme === "dark" ? "#0B0C0A" : "#F4F4F5";
  return (
    <View
      style={{ width: size, height: size }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={[styles.pairFace, { left: 0, top: 0 }]}>
        <Face who={first} size={each} />
      </View>
      <View
        style={[
          styles.pairFace,
          styles.pairRing,
          { right: 0, bottom: 0, borderColor: ring, borderRadius: Math.round(each * 0.3) + 2 },
        ]}
      >
        <Face who={second} size={each} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  pairFace: { position: "absolute" },
  pairRing: { borderWidth: 2, margin: -2 },
  ring: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
});
