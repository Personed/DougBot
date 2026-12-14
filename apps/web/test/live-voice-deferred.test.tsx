import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

/**
 * The voice code loads seconds after the app opens (`DeferredLiveVoiceProvider`): a call pressed before the server
 * says whether live voice works here waits for that answer, and never reads the wait as "this workspace has no key".
 */
let sync: ((api: import("../src/live-voice/live-voice-context").LiveVoiceApi) => void) | null = null;
const TestLiveVoiceBridge = ({ onSync }: { onSync: typeof sync }) => {
  sync = onSync;
  return null;
};

import { act, cleanup, render } from "@testing-library/react";
import { DeferredLiveVoiceProvider } from "../src/live-voice/DeferredLiveVoiceProvider";
import { type LiveVoiceApi, useLiveVoiceActions } from "../src/live-voice/live-voice-context";

afterEach(() => {
  cleanup();
  sync = null;
});

function api(over: Partial<LiveVoiceApi>): LiveVoiceApi {
  return {
    available: false,
    known: false,
    room: null,
    roomChannel: null,
    agentCall: null,
    startRoom: () => {},
    callAgent: () => {},
    callAgentOr: () => {},
    listen: () => {},
    preview: {
      subscribe: () => () => {},
      getState: () => ({ key: null, phase: "idle", error: null }),
      fellBack: () => null,
      isOn: () => false,
      toggle: () => {},
      stop: () => {},
    },
    ...over,
  };
}

async function mounted() {
  let live: LiveVoiceApi | null = null;
  function Probe() {
    live = useLiveVoiceActions();
    return null;
  }
  render(
    <DeferredLiveVoiceProvider bridge={TestLiveVoiceBridge}>
      <Probe />
    </DeferredLiveVoiceProvider>,
  );
  for (let i = 0; i < 20 && !sync; i++) await act(() => new Promise((r) => setTimeout(r, 5)));
  if (!live || !sync) throw new Error("not mounted");
  return { live: live as LiveVoiceApi, sync: sync as (api: LiveVoiceApi) => void };
}

describe("a call pressed before live voice is known", () => {
  test("waits for the server's answer and calls when the workspace has a key", async () => {
    const { live, sync } = await mounted();
    const calls: string[] = [];
    let needsKey = 0;
    live.callAgentOr("ada", "dm-1", () => needsKey++);
    // The code is in, the answer isn't: nothing is decided yet.
    act(() => sync(api({ callAgent: (a) => calls.push(a) })));
    expect(needsKey).toBe(0);
    expect(calls).toEqual([]);
    act(() => sync(api({ known: true, available: true, callAgent: (a) => calls.push(a) })));
    expect(calls).toEqual(["ada"]);
    expect(needsKey).toBe(0);
  });

  test("says a key is needed only once the server says so", async () => {
    const { live, sync } = await mounted();
    let needsKey = 0;
    live.callAgentOr("ada", "dm-1", () => needsKey++);
    act(() => sync(api({ known: true, available: false })));
    expect(needsKey).toBe(1);
  });
});
