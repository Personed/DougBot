import { useBoot, usePrefetchRecent, useSendWaiting } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { type ErrorBoundaryProps, Stack } from "expo-router";
import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { CallProvider } from "@/features/call/CallProvider";
import { NoticeIsland } from "@/features/island/NoticeIsland";
import { WorkspaceSwitch } from "@/features/launch/WorkspaceSwitch";
import { ShareInbox } from "@/features/share/ShareInbox";
import { useConnection, useRememberAgentLooks } from "@/features/shared/hooks";
import { useAppIconBadge } from "@/features/shared/queries";
import { ScreenError } from "@/features/shared/ScreenError";
import { useUserEvents } from "@/features/shared/userEvents";
import { TalkInbox } from "@/features/shortcuts/useTalk";
import { useVaultEvents } from "@/features/vault/live";
import { useVoiceOutbox } from "@/features/voice/useVoiceOutbox";
import { WatchInbox } from "@/features/watch/WatchInbox";
import { useSounds } from "@/lib/sounds";
import { useOrg, useOrgGate } from "@/providers/org";
import {
  coverBarOptions,
  useFormSheetOptions,
  useGlassPushedOptions,
  usePushedOptions,
  useScrollUnderPushedOptions,
  useTheme,
  useToast,
} from "@/ui";
import { Stage } from "@/ui/Stage";

/**
 * The stage behind every pushed page (rule 9 of the redesign, docs/adr/doug-0057-redesign-vidro-celular.md): the one
 * static drawing of the tabs, under the page's own content, which paints no background of its own where it shows the
 * stage. Sheets keep their own surface, and the places that draw the stage themselves (the tabs, a conversation, an
 * agent's profile) are left as they are.
 */
/** A picture opening full screen: a short fade, so it reads as a cut softened, not a wait. */
const FADE_MS = 200;

const OWN_STAGE = new Set(["(tabs)", "chat/[channelId]", "agent/[id]"]);
function stagedLayout({
  children,
  route,
  options,
}: {
  children: ReactElement;
  route: { name: string };
  options: { presentation?: string };
}) {
  if (OWN_STAGE.has(route.name) || (options.presentation && options.presentation !== "card")) return children;
  return (
    <View style={styles.staged}>
      <Stage />
      {children}
    </View>
  );
}

/** A link straight to a pushed screen or a sheet still has the tabs under it (the back button works). */
export const unstable_settings = { anchor: "(tabs)" };

/** A screen that breaks while drawing shows what happened and a way back, instead of closing the app. */
export function ErrorBoundary(props: ErrorBoundaryProps) {
  return <ScreenError {...props} />;
}

/**
 * The signed-in app: the native tabs, and the screens pushed over them with the platform's push (the tab
 * bar hides there; the native back button and the edge swipe go back), Você and its screens among them, and "New"
 * (the "+" of the tabs). Requests and the forms "New" opens are native form sheets over whatever is on screen.
 * Header options are set here so the first frame of a push already has its bar; `PushedHeader` fills in
 * the title and actions.
 */
export default function AppLayout() {
  const { colors } = useTheme();
  const org = useOrgGate();
  // Signed in, the organization not known yet (the splash or `Entering` covers this) or none (the first run, `OnboardingFlow`, covers it):
  // the screens need one, so they mount once it's chosen, at the URL the app opened with.
  if (!org.state) return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
  return (
    // Voice calls (docs/adr/doug-0006-live-voice.md, the phone app): the call on now, its bar and the ring.
    <CallProvider>
      <AppStack />
      {/* What reaches me while the app is open, out of the camera's island (ADR 0071 §9). */}
      <NoticeIsland />
      <WorkspaceSwitch />
      {/* What other apps share through the system's share sheet opens "Compartilhar com…". */}
      <ShareInbox />
      {/* "Falar com o agente" from the Action Button, Siri, a widget or a tile. */}
      <TalkInbox />
      {/* The Apple Watch: its session, the agents and what it asks the phone. */}
      <WatchInbox />
    </CallProvider>
  );
}

function AppStack() {
  const { colors } = useTheme();
  useUserEvents();
  // The Vault's screens follow changes made anywhere (ADR 0144).
  useVaultEvents();
  useVoiceOutbox();
  useAppIconBadge();
  // The app's sounds (ADR 0070): the player and its audio session.
  useSounds();
  useRememberAgentLooks();
  const { orgId } = useOrg();
  // Seed all shared first-screen caches in one boot call before child tabs trigger individual requests (ADR 0268).
  useBoot(orgId);
  // The unread and latest conversations load while the app is idle: opening them is instant.
  usePrefetchRecent(orgId);
  // What I sent while the connection was down goes out once it's back, whatever screen is open.
  const { t, i18n } = useTranslation();
  const toast = useToast();
  useSendWaiting(orgId, useConnection(), (error) => toast({ title: errorText(t, error, i18n.language), icon: "x" }));
  const pushed = usePushedOptions();
  const scrollUnder = useScrollUnderPushedOptions();
  const glassPushed = useGlassPushedOptions();
  // A request reads as grouped facts (its white groups on the sheet's gray), as the system's own sheets do.
  const approvalSheet = useFormSheetOptions([0.64, 1]);
  const formSheet = useFormSheetOptions([1]);
  const channelSheet = useFormSheetOptions([0.45, 1]);
  const switchSheet = useFormSheetOptions([0.8, 1]);
  const setupSheet = useFormSheetOptions([0.7, 1]);
  const requestsSheet = useFormSheetOptions([0.7, 1]);
  const pushSheet = useFormSheetOptions("fitToContents");
  // The workspaces as a sheet (ADR 0154, the mockup's `wssheet`): as tall as its rows (the mock's sheet hugs them), the
  // list scrolling inside past a cap for many.
  const workspacesSheet = useFormSheetOptions("fitToContents");
  // Settings from the person's face (the redesign's rule 4, the mockup's `conta`): tall enough to show Aparência and
  // Sair without scrolling, with full height for Desenvolvedor and small screens.
  const settingsSheet = useFormSheetOptions([0.76, 1]);
  // The usage ring's glance (the owner's pass of 4 December 2026): half the screen, all of it pulled up.
  const usageSheet = useFormSheetOptions([0.6, 1]);
  // Asking Doug for a phone call (the owner's addition to the redesign): its fields, the keyboard over them.
  const phoneCallSheet = useFormSheetOptions([0.8, 1]);
  const wikiSheet = useFormSheetOptions([0.55, 1]);
  // "New" over the tabs as the system's new message: two thirds at rest, the whole screen once the keyboard is up.
  const newSheet = useFormSheetOptions([0.66, 1]);
  const shareSheet = useFormSheetOptions([0.72, 1]);
  const callSheet = useFormSheetOptions([0.8, 1]);
  return (
    <Stack
      screenLayout={stagedLayout}
      screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg }, gestureEnabled: true }}
    >
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="chat/[channelId]" options={{ ...pushed, ...glassPushed }} />
      <Stack.Screen name="unread-topics/[channelId]" options={{ ...pushed, ...scrollUnder }} />
      {/* Two agents' conversation, read only, over the one it was asked from (the web's dialog). */}
      <Stack.Screen name="consultation/[id]" options={formSheet} />
      <Stack.Screen name="block/[id]" options={pushed} />
      <Stack.Screen name="conversations/[kind]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="channel-category" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="channel-category-new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="conversation-category" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="sector-new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="sector/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="channel-categories" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="channel-category-edit" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="mission/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent/[id]" options={{ ...pushed, ...coverBarOptions }} />
      <Stack.Screen name="account-delete" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="ai-accounts" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="backup-accounts" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="key-for-all/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="usage" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="wallet" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-usage/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-ai/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-model/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-advanced/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-fallback/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-settings/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-look/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-permissions/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-skills/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-instructions/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-proposal/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-editors/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-mail/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-mail-message/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-step/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="new" options={newSheet} />
      <Stack.Screen name="share-to" options={shareSheet} />
      <Stack.Screen name="issues/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="issues/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="issues/new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="drive/index" options={{ ...pushed, headerShown: false }} />
      <Stack.Screen name="memory/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="memory/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="notes" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="wiki/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="wiki/[slug]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="wiki-history" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="wiki-map" options={pushed} />
      <Stack.Screen name="wiki-move" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="wiki-audience" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="who-sees" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="wiki-trash" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="archived-channels" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="wiki-agents" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="wiki-write" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="routines/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="routines/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="routines/new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="routines/zone" options={{ ...pushed, ...scrollUnder }} />
      {/* Dashboards (ADR 0135): every screen pushed with back, never a sheet; the list opens from the home. */}
      <Stack.Screen name="dashboards" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="board/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="board-new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="board-share/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="board-organize/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="board-edit/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="board-edit-roles" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="widget/[id]" options={{ ...pushed, ...scrollUnder }} />
      {/* Video review (docs/adr/doug-0007-video-review.md): the list from the home, a video from it or a chat's card. */}
      <Stack.Screen name="review/index" options={{ ...pushed, ...scrollUnder }} />
      {/* Out of the tab bar since it became the web sidebar's five (Início's tools open them). */}
      <Stack.Screen name="agents" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="threads" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="missions" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="calendar" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="search" options={{ ...pushed, ...scrollUnder }} />
      {/* What waits on the person, from the top bar's bell (out of the tab bar since 4 December 2026). */}
      <Stack.Screen name="activity" options={{ ...pushed, ...scrollUnder }} />
      {/* WhatsApp (docs/adr/doug-0001-whatsapp-numbers.md): the numbers from Início, a number's conversations, one. */}
      <Stack.Screen name="whatsapp/index" options={{ ...pushed, ...scrollUnder }} />
      {/* A number's list and a conversation draw WhatsApp's own bars, the app's round back in them. */}
      <Stack.Screen name="whatsapp/[account]" options={{ ...pushed, headerShown: false }} />
      <Stack.Screen name="whatsapp/chat" options={{ ...pushed, headerShown: false }} />
      <Stack.Screen name="whatsapp/new" options={formSheet} />
      {/* A WhatsApp photo full screen, as the app's own pictures open. */}
      <Stack.Screen
        name="whatsapp/photo"
        options={{
          presentation: "transparentModal",
          animation: "fade",
          animationDuration: FADE_MS,
          contentStyle: { backgroundColor: "transparent" },
        }}
      />
      {/* A conversation's photos and videos full screen, swiped through (docs/adr/doug-0034-whatsapp-files.md). */}
      <Stack.Screen
        name="whatsapp/media"
        options={{
          presentation: "transparentModal",
          animation: "fade",
          animationDuration: FADE_MS,
          contentStyle: { backgroundColor: "transparent" },
        }}
      />
      {/* A number's settings and its AI (docs/adr/doug-0004-whatsapp-bridge.md, addendum 2026-11-17). */}
      <Stack.Screen name="whatsapp/settings" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="whatsapp/ai" options={{ ...pushed, ...scrollUnder }} />
      {/* Mídia (docs/adr/doug-0011): the gallery from Início, a new generation, one generation. */}
      <Stack.Screen name="media/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="media/new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="media/[id]" options={{ ...pushed, ...scrollUnder }} />
      {/* Quadros (docs/adr/doug-0050-boards.md): the list, a new board, one board and one card, all pushed. */}
      <Stack.Screen name="kanban/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="kanban/new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="kanban/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="kanban/card/[id]" options={{ ...pushed, ...scrollUnder }} />
      {/* The approval portal (ADR 9001): a client from the Portal tab, a card, a post. */}
      <Stack.Screen name="portal/client/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="portal/card/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="portal/post/[id]" options={{ ...pushed, ...scrollUnder }} />
      {/* Mandar para revisão (docs/adr/doug-0015-team-work-review.md): pushed like every new-thing form. */}
      <Stack.Screen name="review/send" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="review/[id]" options={{ ...pushed, ...scrollUnder }} />
      {/* The piece in the editor: its own gestures, so no swipe back over it (docs/adr/doug-0010-design-review.md). */}
      <Stack.Screen name="review/edit/[id]" options={{ ...pushed, gestureEnabled: false }} />
      <Stack.Screen name="widget-new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-pick" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="widget-pin" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="team" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="proposals" options={{ ...pushed, ...scrollUnder }} />
      {/* The Marketplace (docs/adr/doug-0114-marketplace-bots-skills.md): pushed from Ferramentas, sheets inside it. */}
      <Stack.Screen name="marketplace" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="task-manager/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="task-manager/[runId]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="agent-tasks/[agentId]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="connectors/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="connectors/tools" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="connectors/[id]" options={{ ...pushed, ...coverBarOptions }} />
      <Stack.Screen
        name="connectors/oauth"
        options={{ animation: "none", contentStyle: { backgroundColor: colors.bg } }}
      />
      <Stack.Screen name="approval/[id]" options={approvalSheet} />
      <Stack.Screen name="approval-details/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="approval-text/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="join-requests" options={requestsSheet} />
      <Stack.Screen name="switch-computer/[machineId]" options={switchSheet} />
      <Stack.Screen name="agent-switch/[id]" options={switchSheet} />
      {/* An agent's information, pulled from past the end of its conversation (`EndPull.tsx`). */}
      <Stack.Screen name="agent-info/[id]" options={switchSheet} />
      <Stack.Screen name="computer-setup" options={setupSheet} />
      {/* Connect an AI: pushed screens, one question each, on the grouped gray (its bar counts the steps). */}
      <Stack.Screen
        name="connect-ai"
        options={{ ...pushed, ...scrollUnder, contentStyle: { backgroundColor: colors.grouped } }}
      />
      {/* Você: a pushed page with a clear bar over its sky; its screens pushed over it on the grouped gray. */}
      <Stack.Screen name="me/index" options={{ ...pushed, ...coverBarOptions }} />
      <Stack.Screen name="me/account" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/status" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/zone" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/email" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/password" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/workspaces" options={{ ...pushed, ...scrollUnder }} />
      {/* The same list as a sheet, from a long press on the workspace's mark in the bar (ADR 0154). */}
      <Stack.Screen name="workspaces-sheet" options={workspacesSheet} />
      <Stack.Screen name="settings-sheet" options={settingsSheet} />
      <Stack.Screen name="usage-sheet" options={usageSheet} />
      <Stack.Screen name="phone-call" options={phoneCallSheet} />
      {/* Another workspace (ADR 0154): on a server of one's own a new one there first, then TALOS or the team's
          own server; a short sheet fitted to its rows. */}
      <Stack.Screen name="me/add-workspace" options={pushSheet} />
      {/* On the sign-in's ruler: its own sky and back circle, no bar. */}
      <Stack.Screen name="me/team-server" options={{ headerShown: false }} />
      <Stack.Screen name="me/scan" options={{ headerShown: false }} />
      <Stack.Screen name="me/members" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="invite-people" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="invite-pick" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="invite-link" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="invite-edit" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="suggest-person" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/notifications" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/approvals" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/start" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/activity" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/agent-style" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/chat-look" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/sounds" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/shortcuts" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/watch" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/appearance" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/app-icon" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/language" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/support" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="me/about" options={{ ...pushed, ...scrollUnder }} />
      {/* The workspace's settings: its page under the sky (from Você), then each section on the grouped gray. */}
      <Stack.Screen name="settings/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/general" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/advanced" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/mode" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/delete" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/reset" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/right-hand" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/zone" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/telemetry" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/access" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/invites" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/[roleId]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/permissions" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/who" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/channels" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/channel" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/agents" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/agent" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/people" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/add" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/look" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/rename" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/roles/person" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/skills/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/skills/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/skills/new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/skills/edit" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/devices/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/devices/[machineId]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/devices/phone/[phoneId]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/devices/audience" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/devices/android-setup" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/devices/iphone-setup" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/devices/connect" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/computers/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/computers/[machineId]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/computers/rename" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/computers/folder" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/computers/agent" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/audit/index" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/audit/[id]" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/governance" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/apps" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/apps-connect" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/apps-token" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/integrations" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/media" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/voice" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/storage" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/import" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/vault" options={{ ...pushed, headerShown: false }} />
      <Stack.Screen name="settings/vault-sheet" options={pushSheet} />
      <Stack.Screen name="settings/vault-item" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/vault-new" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/vault-env" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/vault-import" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/vault-access" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/vault-connect" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="settings/vault-connection" options={{ ...pushed, ...scrollUnder }} />
      <Stack.Screen name="push-ask" options={pushSheet} />
      <Stack.Screen name="wiki-new" options={wikiSheet} />
      <Stack.Screen name="new-channel" options={channelSheet} />
      <Stack.Screen name="new-chat" options={formSheet} />
      <Stack.Screen name="file-share" options={requestsSheet} />
      <Stack.Screen name="code" options={formSheet} />
      <Stack.Screen name="chart" options={formSheet} />
      {/* A message's table in full screen: its header row stands below an opaque bar as the rows scroll under it. */}
      <Stack.Screen name="table" options={pushed} />
      <Stack.Screen
        name="images"
        options={{
          presentation: "transparentModal",
          animation: "fade",
          animationDuration: FADE_MS,
          contentStyle: { backgroundColor: "transparent" },
        }}
      />
      {/* A bare link to a browser request: finds its conversation and replaces itself with it. */}
      <Stack.Screen name="handoff/[id]" options={{ animation: "none", contentStyle: { backgroundColor: colors.bg } }} />
      <Stack.Screen name="talk" options={{ animation: "none", contentStyle: { backgroundColor: colors.bg } }} />
      <Stack.Screen name="link" options={{ animation: "none", contentStyle: { backgroundColor: colors.bg } }} />
      <Stack.Screen
        name="file/[id]"
        options={{ presentation: "fullScreenModal", contentStyle: { backgroundColor: colors.bg } }}
      />
      {/* A reply's map, expanded (docs/adr/doug-0054-rich-answers.md): full screen, so a finger moves the map and
          never the sheet. */}
      <Stack.Screen
        name="answer-map"
        options={{ presentation: "fullScreenModal", contentStyle: { backgroundColor: colors.bg } }}
      />
      {/* Live files (ADR 0196, a document: ADR 0200): pushed with the opaque bar, the grid, slides, plane or page and
          their tools laid out below it. */}
      <Stack.Screen name="spreadsheet/[id]" options={pushed} />
      <Stack.Screen name="slides/[id]" options={pushed} />
      <Stack.Screen name="canvas/[id]" options={pushed} />
      <Stack.Screen name="document/[id]" options={pushed} />
      <Stack.Screen name="slide-text/[id]" options={pushed} />
      <Stack.Screen name="slide-layout/[id]" options={pushed} />
      <Stack.Screen name="here/[id]" options={{ ...pushed, ...scrollUnder }} />
      {/* Presenting: no bar, black around the slides, faded in; the edge swipe is the pager's (× leaves). */}
      <Stack.Screen
        name="slides-show/[id]"
        options={{ animation: "fade", gestureEnabled: false, contentStyle: { backgroundColor: "#000000" } }}
      />
      <Stack.Screen
        name="computer/[agentId]"
        options={{ presentation: "fullScreenModal", contentStyle: { backgroundColor: colors.bg } }}
      />
      {/* A voice call, its start and calling someone in (docs/adr/doug-0006-live-voice.md, the phone app). */}
      <Stack.Screen
        name="call"
        options={{
          presentation: "fullScreenModal",
          gestureEnabled: false,
          contentStyle: { backgroundColor: colors.bg },
        }}
      />
      <Stack.Screen name="call-start" options={callSheet} />
      <Stack.Screen name="call-invite" options={callSheet} />
      <Stack.Screen name="call-invite-agent" options={callSheet} />
      <Stack.Screen
        name="browser-profile/[profileId]"
        options={{ presentation: "fullScreenModal", contentStyle: { backgroundColor: colors.bg } }}
      />
    </Stack>
  );
}

const styles = StyleSheet.create({
  staged: { flex: 1 },
});
