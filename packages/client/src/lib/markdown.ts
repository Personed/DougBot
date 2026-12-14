import { withoutRelayLine } from "@talos/ui/agent-talk";
import { plainLine } from "@talos/ui/markdown";

export * from "@talos/ui/markdown";

export const previewOf = (text: string) => plainLine(withoutRelayLine(text));
