import { Geist_400Regular } from "@expo-google-fonts/geist/400Regular";
import { Geist_500Medium } from "@expo-google-fonts/geist/500Medium";
import { Geist_600SemiBold } from "@expo-google-fonts/geist/600SemiBold";
import { Geist_700Bold } from "@expo-google-fonts/geist/700Bold";
import { JetBrainsMono_400Regular } from "@expo-google-fonts/jetbrains-mono/400Regular";
import { JetBrainsMono_500Medium } from "@expo-google-fonts/jetbrains-mono/500Medium";
import { SpaceGrotesk_500Medium } from "@expo-google-fonts/space-grotesk/500Medium";
import { SpaceGrotesk_600SemiBold } from "@expo-google-fonts/space-grotesk/600SemiBold";
import { SpaceGrotesk_700Bold } from "@expo-google-fonts/space-grotesk/700Bold";
import { useFonts } from "expo-font";
import { DB_FONTES } from "@/brand/tokens";

/**
 * TALOS's three families (IDENTIDADE.md §5), embedded from @expo-google-fonts (static files, one per weight: React
 * Native has no variable axes and picks no weight inside a family): Space Grotesk 700/500 for titles, the name TALOS
 * and the bots' names; Geist 400/500/600 (700 for the odd bold) for the interface and the conversation; JetBrains Mono
 * for values and code. The family names are `DB_FONTES`. SIL Open Font License.
 */
export function useAppFonts(): boolean {
  const [loaded, error] = useFonts({
    [DB_FONTES.titulo800]: SpaceGrotesk_700Bold,
    [DB_FONTES.titulo700]: SpaceGrotesk_600SemiBold,
    [DB_FONTES.titulo500]: SpaceGrotesk_500Medium,
    [DB_FONTES.texto400]: Geist_400Regular,
    [DB_FONTES.texto500]: Geist_500Medium,
    [DB_FONTES.texto600]: Geist_600SemiBold,
    [DB_FONTES.texto700]: Geist_700Bold,
    [DB_FONTES.codigo400]: JetBrainsMono_400Regular,
    [DB_FONTES.codigo500]: JetBrainsMono_500Medium,
  });
  // A font that fails to load falls back to the system font: never block the app on it.
  return loaded || Boolean(error);
}
