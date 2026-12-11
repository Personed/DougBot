/**
 * Sends of one key (a number, a conversation) leave one at a time, in order, with a pause between them: a burst at
 * machine speed is what gets a number blocked by WhatsApp. Keys do not wait for each other, and a send that fails
 * fails alone. In memory, for one process.
 */

/** Keys with something on its way at once; one more waits for a key to finish, its own order kept. */
const MAX_KEYS = 500;

function defaultGapMs(): number {
  return process.env.NODE_ENV === "test" ? 0 : 1000 + Math.random() * 800;
}

export interface WhatsAppSendQueue {
  /** Resolves or rejects as `task` does, once its turn comes. `gapMs`: the pause after it. */
  enqueue<T>(key: string, task: () => Promise<T>, gapMs?: () => number): Promise<T>;
  /** Keys with something on its way, its pause included. */
  readonly size: number;
}

export function createWhatsAppSendQueue(gapMs: () => number = defaultGapMs): WhatsAppSendQueue {
  /** Each key's last turn: settles, never rejects, after that send and its pause. */
  const lanes = new Map<string, Promise<void>>();
  let waiting: { key: string; turn: () => Promise<void> }[] = [];

  function append(key: string, turn: () => Promise<void>): void {
    const lane = (lanes.get(key) ?? Promise.resolve()).then(turn).then(() => {
      // A later turn took the lane over: it is the one that closes it.
      if (lanes.get(key) !== lane) return;
      lanes.delete(key);
      const held = waiting;
      waiting = [];
      for (const one of held) admit(one.key, one.turn);
    });
    lanes.set(key, lane);
  }

  function admit(key: string, turn: () => Promise<void>): void {
    if (lanes.has(key) || lanes.size < MAX_KEYS) append(key, turn);
    else waiting.push({ key, turn });
  }

  return {
    enqueue<T>(key: string, task: () => Promise<T>, gap: () => number = gapMs): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        admit(key, async () => {
          try {
            resolve(await task());
          } catch (error) {
            reject(error);
          }
          let pause = 0;
          try {
            pause = gap();
          } catch {
            // No pause told: the next send must still leave.
          }
          if (pause > 0) await new Promise<void>((done) => setTimeout(done, pause));
        });
      });
    },
    get size() {
      return lanes.size;
    },
  };
}

const shared = createWhatsAppSendQueue();

/** A send through this process's own queue. */
export function enqueueWhatsAppSend<T>(key: string, task: () => Promise<T>, gapMs?: () => number): Promise<T> {
  return shared.enqueue(key, task, gapMs);
}
