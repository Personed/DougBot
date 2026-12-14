import { startMeetingEgress } from "./proxy";

const bridgeKey = process.env.MEETING_BRIDGE_KEY?.trim();
if (!bridgeKey || bridgeKey.length < 16) {
  console.error("meeting-egress: MEETING_BRIDGE_KEY (>= 16 chars) is required");
  process.exit(1);
}

const allowedPorts = new Set(
  (process.env.MEETING_EGRESS_PORTS || "80,443")
    .split(",")
    .map((p) => Number(p.trim()))
    .filter((p) => Number.isInteger(p) && p > 0 && p <= 65535),
);

const srv = await startMeetingEgress({
  bridgeKey,
  meetingBotUrl: process.env.MEETING_BOT_URL || "http://meeting-bot:8092",
  controlHost: process.env.CONTROL_HOST || "0.0.0.0",
  controlPort: Number(process.env.CONTROL_PORT || 8090),
  proxyHost: process.env.PROXY_HOST || "0.0.0.0",
  proxyPort: Number(process.env.PROXY_PORT || 8091),
  allowedPorts: allowedPorts.size > 0 ? allowedPorts : new Set([80, 443]),
});

console.log(`meeting-egress listening: control=:${srv.controlPort} proxy=:${srv.proxyPort}`);
process.on("SIGTERM", async () => {
  await srv.close();
  process.exit(0);
});
