import type { Approval } from "@talos/client";
import { CAR_FACES } from "./faces";
import {
  CAR_APPROVAL_LINE,
  CAR_APPROVALS_EVERY_MS,
  CAR_GIVE_UP_MS,
  CAR_INTERRUPTED_MS,
  CAR_RULES,
  CAR_STATE_EVERY_MS,
  CAR_STATES,
  type CarNotice,
  type CarState,
  carAgents,
  carEnded,
  carIdle,
  carNotice,
  carRetries,
  carState,
  newApprovals,
} from "./logic";
import type { CarEvent, CarNative } from "./native";

/**
 * The conversation in the car (docs/adr/doug-0130-carplay-voice.md). No React: with the phone locked and the app closed
 * there is no screen of ours, only the car's, and this runs all the same. One conversation at a time, opened by coming
 * to the front of the car's screen, ended by leaving it.
 */

/** An agent the car may talk to, and where. */
export interface CarAgent {
  orgId: string;
  id: string;
  name: string;
}

/** The part of a call (`PhoneAgentCall`) the car uses. */
export interface CarCall {
  start(): Promise<void>;
  stop(): Promise<void>;
  subscribe(fn: () => void): () => void;
  getState(): {
    phase: string;
    error: unknown;
    micOn: boolean;
    working: boolean;
    closedBy: string | null;
    caption: { who: "agent" | "me" } | null;
    level: number;
  };
  setMic(on: boolean): void;
  tell(content: string): void;
}

export interface CarDeps {
  native: CarNative;
  /** Who can be talked to now and who answers by default. `signedOut`: nobody is signed in on this phone. */
  agents(): Promise<{ agents: CarAgent[]; chosen: CarAgent | null } | "signedOut">;
  /** Opens the agent's conversation and its call, not started yet. */
  call(agent: CarAgent, rules: string): Promise<CarCall>;
  approvals(agent: CarAgent): Promise<Pick<Approval, "id" | "agentId" | "status">[]>;
  /** A call had in the phone app is on. */
  busy(): boolean;
  t(key: string, values?: Record<string, string>): string;
  now(): number;
}

class CarTimeout extends Error {
  override name = "CarTimeout";
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    work,
    new Promise<never>((_, fail) => {
      timer = setTimeout(() => fail(new CarTimeout()), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export class CarController {
  /** Each conversation's number: an answer that arrives for an older one does nothing. */
  private turn = 0;
  private call: CarCall | null = null;
  private off: (() => void) | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private interrupted: ReturnType<typeof setTimeout> | null = null;
  private micBefore = true;
  /** The car's own choice, kept until it is unplugged. */
  private picked: CarAgent | null = null;
  private current: CarAgent | null = null;
  private known: CarAgent[] = [];
  private front = false;
  private shown: CarState | null = null;
  private wanted: CarState | null = null;
  private shownAt = 0;
  private stateTimer: ReturnType<typeof setTimeout> | null = null;
  private lastVoiceAt = 0;

  constructor(private readonly o: CarDeps) {}

  async start() {
    this.o.native.onEvent((e) => this.event(e));
    const status = await this.o.native.status();
    // The car opened the app while it was starting.
    if (status.active && !this.front) this.event({ type: "active" });
  }

  event(e: CarEvent) {
    switch (e.type) {
      case "active":
        if (this.front) return;
        this.front = true;
        void this.begin();
        return;
      case "background":
        // Another app on the car's screen: the microphone never stays open behind it.
        this.front = false;
        this.finish();
        return;
      case "disconnect":
        this.front = false;
        this.finish();
        this.picked = null;
        return;
      case "talk":
        void this.begin();
        return;
      case "end":
        this.finish();
        void this.notice("ended");
        return;
      case "mute":
        if (this.call && !this.interrupted) this.call.setMic(!this.call.getState().micOn);
        return;
      case "agents":
        void this.list();
        return;
      case "agentsClosed":
        // Back from the list with nobody chosen: nothing starts by itself, and the voice screen under it says so.
        void this.notice("ended");
        return;
      case "agent": {
        const agent = this.known.find((a) => a.id === e.id);
        if (agent) this.picked = agent;
        void this.begin();
        return;
      }
      case "interrupted":
        this.interrupt();
        return;
      case "resumed":
        this.resume(e.resume);
    }
  }

  /** Straight to the voice: the voice screen first, then the microphone. */
  async begin() {
    if (!this.front) return;
    this.finish();
    const turn = this.turn;
    const mine = () => turn === this.turn && this.front;
    this.shown = "connecting";
    this.wanted = "connecting";
    this.shownAt = this.o.now();
    try {
      await this.voiceScreen();
      if (!mine()) return;
      if (this.o.busy()) return void (await this.notice("busy", mine));
      const status = await this.o.native.status();
      if (!mine()) return;
      // Never asked for in the car: the question would show on the phone.
      if (status.mic !== "granted") return void (await this.notice("noMic", mine));
      const found = await within(this.o.agents(), CAR_GIVE_UP_MS);
      if (!mine()) return;
      if (found === "signedOut") return void (await this.notice("signedOut", mine));
      this.known = found.agents;
      const picked = this.picked && found.agents.find((a) => a.id === this.picked?.id);
      const agent = picked ?? found.chosen ?? found.agents[0] ?? null;
      if (!agent) return void (await this.notice("noAgent", mine));
      if (agent.id !== this.current?.id) {
        this.current = agent;
        await this.voiceScreen();
        if (!mine()) return;
      }
      const call = await within(this.o.call(agent, CAR_RULES), CAR_GIVE_UP_MS);
      if (!mine()) return;
      this.follow(call, agent, turn);
      await call.start();
    } catch (error) {
      if (mine()) await this.notice(carNotice(error), mine);
    }
  }

  private follow(call: CarCall, agent: CarAgent, turn: number) {
    this.call = call;
    const since = this.o.now();
    // The requests that were there before: not this conversation's. Until they are known, none is told.
    const told = new Set<string>();
    let ready = false;
    let lookedAt = 0;
    let looking = false;
    const look = () => {
      looking = true;
      lookedAt = this.o.now();
      this.o
        .approvals(agent)
        .then((list) => {
          const fresh = newApprovals(list, agent.id, told);
          for (const a of fresh) told.add(a.id);
          if (ready && fresh.length && this.call === call) call.tell(CAR_APPROVAL_LINE);
          ready = true;
        })
        .catch(() => {})
        .finally(() => {
          looking = false;
        });
    };
    look();
    this.lastVoiceAt = since;
    const read = () => {
      if (this.call !== call) return;
      const s = call.getState();
      if (s.phase === "failed") {
        this.finish();
        void this.notice(carNotice(s.error));
        return;
      }
      if (s.phase === "ended") {
        this.finish();
        void this.notice(carEnded(s.closedBy));
        return;
      }
      if (s.caption) this.lastVoiceAt = this.o.now();
      this.setState(this.interrupted ? "muted" : carState(s));
    };
    this.off = call.subscribe(read);
    this.tick = setInterval(() => {
      if (this.call !== call || turn !== this.turn) return;
      const s = call.getState();
      const now = this.o.now();
      if (s.phase === "connecting" && now - since > CAR_GIVE_UP_MS) {
        this.finish();
        void this.notice("offline");
        return;
      }
      if (s.phase === "live" && carIdle(this.lastVoiceAt, s.working, now)) {
        this.finish();
        void this.notice("ended");
        return;
      }
      if ((ready && !s.working) || looking || now - lookedAt < CAR_APPROVALS_EVERY_MS) return;
      look();
    }, 1000);
    read();
  }

  /** Ends the conversation: the microphone and the car's audio are given back at once. */
  private finish() {
    this.turn += 1;
    const call = this.call;
    this.call = null;
    this.off?.();
    this.off = null;
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
    if (this.interrupted) clearTimeout(this.interrupted);
    this.interrupted = null;
    if (this.stateTimer) clearTimeout(this.stateTimer);
    this.stateTimer = null;
    if (call) void call.stop();
  }

  /** A phone call or Siri took the audio: silent until it gives it back, and over if it takes long. */
  private interrupt() {
    const call = this.call;
    if (!call || this.interrupted) return;
    this.micBefore = call.getState().micOn;
    call.setMic(false);
    this.interrupted = setTimeout(() => {
      this.finish();
      void this.notice("paused");
    }, CAR_INTERRUPTED_MS);
    this.setState("muted");
  }

  private resume(resume: boolean) {
    const call = this.call;
    if (!call || !this.interrupted) return;
    clearTimeout(this.interrupted);
    this.interrupted = null;
    if (!resume) {
      this.finish();
      void this.notice("paused");
      return;
    }
    this.lastVoiceAt = this.o.now();
    call.setMic(this.micBefore);
  }

  private async list() {
    // No voice screen under the list: no microphone either.
    this.finish();
    const turn = this.turn;
    const mine = () => turn === this.turn && this.front;
    try {
      if (!this.known.length) {
        const found = await within(this.o.agents(), CAR_GIVE_UP_MS);
        if (!mine()) return;
        if (found === "signedOut") return void (await this.notice("signedOut", mine));
        this.known = found.agents;
      }
      if (!this.known.length) return void (await this.notice("noAgent", mine));
      const { maxItems } = await this.o.native.status();
      if (!mine()) return;
      await this.o.native.showAgents({
        title: this.o.t("agents"),
        items: carAgents(this.known, this.current?.id ?? null, maxItems).map((a) => ({
          id: a.id,
          name: a.name,
          detail: a.id === this.current?.id ? this.o.t("current") : "",
          current: a.id === this.current?.id,
        })),
      });
    } catch (error) {
      if (mine()) await this.notice(carNotice(error), mine);
    }
  }

  private voiceScreen() {
    const { t } = this.o;
    const name = this.current?.name ?? "TALOS";
    return this.o.native.showVoice({
      // The name once, as it calls; after that the state alone, read at a glance.
      states: CAR_STATES.map((id) => ({
        id,
        titles: id === "connecting" ? [t("calling", { name }), t(`state.${id}`)] : [t(`state.${id}`)],
        seconds: CAR_FACES[id].seconds,
      })),
      state: "connecting",
      labels: { mute: t("mute"), unmute: t("unmute"), end: t("end"), agents: t("agents") },
    });
  }

  private async notice(notice: CarNotice, mine: () => boolean = () => this.front) {
    if (!mine()) return;
    const { t } = this.o;
    await this.o.native.showNotice({
      titles: [t(`notice.${notice}`)],
      ...(carRetries(notice) ? { talk: t("talk") } : {}),
      ...(notice !== "signedOut" && notice !== "noMic" ? { agents: t("agents") } : {}),
    });
  }

  /** The last state wins, never faster than the template takes them. */
  private setState(state: CarState) {
    this.wanted = state;
    if (state === this.shown || this.stateTimer) return;
    const wait = Math.max(0, this.shownAt + CAR_STATE_EVERY_MS - this.o.now());
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      if (!this.call || !this.wanted || this.wanted === this.shown) return;
      this.shown = this.wanted;
      this.shownAt = this.o.now();
      this.o.native.setState(this.shown);
    }, wait);
  }
}
