import { AiLimitNotices } from "@/components/AiLimitNotices";
import { JevCourtesyBanner } from "@/components/ai/JevCourtesyBanner";
import { Arrival } from "@/components/arrival/Arrival";
import { FeedbackHost } from "@/components/arrival/FeedbackDialog";
import { HouseTextsNotice } from "@/components/HouseTexts";
import { MacAppOutdatedBanner } from "@/components/MacAppOutdated";
import { OutageNotices } from "@/components/MachineOutages";
import { NoticeIsland } from "@/components/NoticeIsland";
import { PushOpens } from "@/components/NotificationOpen";
import { useOrg } from "@/components/org-context";
import { ServerOutdatedBanner } from "@/components/ServerOutdated";
import { HoldBanner, UpdatingBanner } from "@/components/Standing";
import { ComputerSetupNotice } from "@/components/WorkspaceComputer";
import { useFollowPickedAgent } from "@/hooks/useFollowPickedAgent";

/** Secondary workspace status banners mounted lazily after first paint. */
export function ShellTopBanners() {
  return (
    <>
      <UpdatingBanner />
      <ServerOutdatedBanner />
      <MacAppOutdatedBanner />
      <JevCourtesyBanner />
      <HoldBanner />
      <ComputerSetupNotice />
      <HouseTextsNotice />
      <OutageNotices />
      <AiLimitNotices />
    </>
  );
}

/** Non-critical push/notice/arrival/feedback hosts mounted inside `DetailsHost` after first paint. */
export function ShellWorkOverlays({ focused }: { focused: boolean }) {
  const { org } = useOrg();
  // An agent picked as the app icon follows its name and look in its workspace (ADR 0179).
  useFollowPickedAgent(org.id);
  return (
    <>
      <PushOpens />
      {/* What reaches me while I'm here, at the top of the work area (ADR 0071 §9). */}
      {!focused && <NoticeIsland />}
      <Arrival />
      <FeedbackHost />
    </>
  );
}
