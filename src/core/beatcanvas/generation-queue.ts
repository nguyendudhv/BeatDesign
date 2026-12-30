import { createSubmitGate } from './group-generation';

/** How many jobs Genway lets one account run at once, images and videos together. */
export const MAX_PARALLEL_GENERATIONS = 20;

/** Pauses after a refusal, for jobs that take slots and that this tab cannot see. */
const REFUSAL_RETRY_DELAYS_MS = [15_000, 30_000, 60_000];

/** Why a node has not been sent yet. */
export type QueuedGenerationState = 'reference' | 'slot';

export type GenerationQueueItem = {
  cardId: string;
  /** How long its job takes compared with others. Long work starts first. */
  weight: number;
  /** Asked right before the job is sent; false drops the node. */
  canStart: () => boolean;
  /**
   * Sends the job and follows it to its end. `changed` means that the node is
   * not what was asked for any more, `refused` that the provider had no free
   * slot, and `cancelled` that the user gave up on a job the provider did not
   * take. Nothing was created for any of the three.
   */
  start: (hooks: {
    onSubmitted: () => void;
  }) => Promise<
    'succeeded' | 'failed' | 'changed' | 'refused' | 'cancelled'
  >;
};

export type GenerationQueueResult =
  | { outcome: 'succeeded' | 'failed' }
  /** Nothing was sent for the node. */
  | {
      outcome: 'dropped';
      reason: 'reference' | 'changed' | 'removed' | 'stopped';
    };

export type QueueReference = {
  cardId: string;
  url: string | null;
  isRunning: boolean;
};

type Entry = GenerationQueueItem & {
  /** Place in the order the nodes were asked for. */
  order: number;
  /** Picked to be sent, or already running. */
  isActive: boolean;
  isStarted: boolean;
  /**
   * The results that referenced nodes had while they were still generating. A
   * node waits for a new one, so the same result afterwards will not do.
   */
  awaited: Map<string, string | null>;
  result: Promise<GenerationQueueResult>;
  resolve: (result: GenerationQueueResult) => void;
};

const isSameStates = (
  left: ReadonlyMap<string, QueuedGenerationState>,
  right: ReadonlyMap<string, QueuedGenerationState>
) =>
  left.size === right.size &&
  [...left].every(([cardId, state]) => right.get(cardId) === state);

/**
 * The nodes of one Canvas that are waiting to be sent. A node is sent as soon as
 * the nodes it uses have their results and fewer than `limit` jobs are running,
 * with at most `maxSending` submits under way. A sent job is an ordinary
 * generation from then on. The Canvas tab runs one for single nodes, and the
 * server runs one for group and chain runs.
 */
export function createGenerationQueue({
  listReferences,
  isRunning,
  countRunning,
  onChange,
  limit = MAX_PARALLEL_GENERATIONS,
  maxSending = 1,
  gate = createSubmitGate(),
  setTimer = (callback, ms) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  },
}: {
  /** The generation nodes a node takes its input from. */
  listReferences: (cardId: string) => QueueReference[];
  /** True from the moment `start` is called until the job has ended. */
  isRunning: (cardId: string) => boolean;
  /** Jobs this tab is following, those sent from here included. */
  countRunning: () => number;
  /** Receives the nodes that are not sent yet. */
  onChange?: (waiting: ReadonlyMap<string, QueuedGenerationState>) => void;
  limit?: number;
  maxSending?: number;
  gate?: ReturnType<typeof createSubmitGate>;
  setTimer?: (callback: () => void, ms: number) => () => void;
}) {
  // Insertion order decides between nodes of the same priority.
  const entries = new Map<string, Entry>();
  let published: ReadonlyMap<string, QueuedGenerationState> = new Map();
  let lastOrder = 0;
  let sending = 0;
  let isStopped = false;
  let isScheduled = false;
  let refusals = 0;
  let pause: { running: number; cancel: () => void } | null = null;

  const publish = (states: ReadonlyMap<string, QueuedGenerationState>) => {
    if (isSameStates(published, states)) return;
    published = states;
    onChange?.(states);
  };

  const endPause = () => {
    pause?.cancel();
    pause = null;
  };

  const settle = (entry: Entry, result: GenerationQueueResult) => {
    if (entries.get(entry.cardId) === entry) entries.delete(entry.cardId);
    entry.resolve(result);
  };

  /**
   * A picked job keeps its slot until it is settled, even while it is not
   * followed for a moment. `except` is the one asking for a slot.
   */
  const countOccupied = (except?: Entry) => {
    let unfollowed = 0;
    for (const entry of entries.values()) {
      if (entry !== except && entry.isActive && !isRunning(entry.cardId)) {
        unfollowed += 1;
      }
    }
    return countRunning() + unfollowed;
  };

  /** Whether a node takes input from another, directly or through the queue. */
  const usesNode = (cardId: string, targetId: string) => {
    const pending = [cardId];
    const visited = new Set(pending);
    for (const id of pending) {
      for (const reference of listReferences(id)) {
        if (reference.cardId === targetId) return true;
        if (!entries.has(reference.cardId) || visited.has(reference.cardId)) {
          continue;
        }
        visited.add(reference.cardId);
        pending.push(reference.cardId);
      }
    }
    return false;
  };

  const inspect = (entry: Entry): 'ready' | 'waiting' | 'impossible' => {
    let isWaiting = false;
    for (const reference of listReferences(entry.cardId)) {
      const queued = entries.get(reference.cardId);
      if (queued?.isStarted && !reference.isRunning) {
        // Its job has just ended. What it has now may be the new result already,
        // so it is not remembered as the one to be replaced.
        isWaiting = true;
        continue;
      }
      // Nodes that use each other cannot all wait: the one asked for first goes
      // with the result that is there.
      if (
        queued &&
        !queued.isActive &&
        !reference.isRunning &&
        reference.url &&
        entry.order < queued.order &&
        usesNode(reference.cardId, entry.cardId)
      ) {
        continue;
      }
      if (reference.isRunning || queued) {
        if (!entry.awaited.has(reference.cardId)) {
          entry.awaited.set(reference.cardId, reference.url);
        }
        isWaiting = true;
      } else if (
        !reference.url ||
        (entry.awaited.has(reference.cardId) &&
          entry.awaited.get(reference.cardId) === reference.url)
      ) {
        return 'impossible';
      }
    }
    return isWaiting ? 'waiting' : 'ready';
  };

  /**
   * The longest chain of work that starts with a node: its own, then that of the
   * waiting nodes that use it. Sending the longest one first ends the queue
   * sooner.
   */
  const pickNext = (ready: Entry[]) => {
    const dependents = new Map<string, Entry[]>();
    for (const entry of entries.values()) {
      if (entry.isActive) continue;
      for (const { cardId } of listReferences(entry.cardId)) {
        dependents.set(cardId, [...(dependents.get(cardId) ?? []), entry]);
      }
    }
    const lengths = new Map<string, number>();
    const lengthOf = (entry: Entry): number => {
      const known = lengths.get(entry.cardId);
      if (known !== undefined) return known;
      // Set before the recursion, so nodes that use each other cannot loop.
      lengths.set(entry.cardId, entry.weight);
      const length =
        entry.weight +
        Math.max(0, ...(dependents.get(entry.cardId) ?? []).map(lengthOf));
      lengths.set(entry.cardId, length);
      return length;
    };
    return ready.reduce((best, entry) =>
      lengthOf(entry) > lengthOf(best) ? entry : best
    );
  };

  const dispatch = () => {
    if (isStopped) return;
    // A dropped node can take the ones that use it with it.
    for (let isDropping = true; isDropping; ) {
      isDropping = false;
      for (const entry of entries.values()) {
        if (entry.isActive || inspect(entry) !== 'impossible') continue;
        settle(entry, { outcome: 'dropped', reason: 'reference' });
        isDropping = true;
      }
    }

    const states = new Map<string, QueuedGenerationState>();
    const ready: Entry[] = [];
    for (const entry of entries.values()) {
      if (entry.isStarted) continue;
      if (entry.isActive) {
        states.set(entry.cardId, 'slot');
        continue;
      }
      const isReady = inspect(entry) === 'ready';
      if (isReady) ready.push(entry);
      states.set(entry.cardId, isReady ? 'slot' : 'reference');
    }

    // A job that ended since the refusal left a slot behind.
    if (pause && countOccupied() < pause.running) endPause();
    let candidates = ready;
    while (
      sending < maxSending &&
      !pause &&
      candidates.length &&
      countOccupied() < limit
    ) {
      const next = pickNext(candidates);
      candidates = candidates.filter((entry) => entry !== next);
      // Takes its slot before the first await.
      void run(next);
    }
    publish(states);
  };

  /** Coalesces the calls of one turn, so nodes added together are ranked. */
  const poke = () => {
    if (isScheduled) return;
    isScheduled = true;
    queueMicrotask(() => {
      isScheduled = false;
      dispatch();
    });
  };

  const run = async (entry: Entry) => {
    entry.isActive = true;
    sending += 1;
    let release = () => {};
    let isHoldingTurn = true;
    const endSubmit = () => {
      if (!isHoldingTurn) return;
      isHoldingTurn = false;
      release();
      sending -= 1;
      poke();
    };

    try {
      release = await gate.acquire();
      // Removed while it waited for its turn.
      if (entries.get(entry.cardId) !== entry) return;
      if (isStopped) {
        settle(entry, { outcome: 'dropped', reason: 'stopped' });
        return;
      }
      // Other jobs may have started while it waited for its turn.
      if (countOccupied(entry) >= limit) {
        entry.isActive = false;
        return;
      }
      if (!entry.canStart()) {
        settle(entry, { outcome: 'dropped', reason: 'changed' });
        return;
      }
      entry.isStarted = true;
      const following = entry.start({
        onSubmitted: () => {
          refusals = 0;
          endSubmit();
        },
      });
      poke();
      const outcome = await following;
      if (outcome === 'changed') {
        settle(entry, { outcome: 'dropped', reason: 'changed' });
      } else if (outcome === 'cancelled') {
        settle(entry, { outcome: 'dropped', reason: 'removed' });
      } else if (outcome !== 'refused') {
        settle(entry, { outcome });
      } else if (isStopped) {
        settle(entry, { outcome: 'dropped', reason: 'stopped' });
      } else {
        // Back to its place in the queue.
        entry.isActive = false;
        entry.isStarted = false;
        endPause();
        const delay =
          REFUSAL_RETRY_DELAYS_MS[
            Math.min(refusals, REFUSAL_RETRY_DELAYS_MS.length - 1)
          ];
        refusals += 1;
        pause = {
          running: countOccupied(),
          cancel: setTimer(() => {
            pause = null;
            poke();
          }, delay),
        };
      }
    } catch {
      settle(entry, { outcome: 'failed' });
    } finally {
      endSubmit();
      poke();
    }
  };

  return {
    /** Resolves when the node's job has ended, or when it was dropped. */
    add: (item: GenerationQueueItem): Promise<GenerationQueueResult> => {
      const existing = entries.get(item.cardId);
      if (existing) return existing.result;
      let resolve!: Entry['resolve'];
      const result = new Promise<GenerationQueueResult>((done) => {
        resolve = done;
      });
      entries.set(item.cardId, {
        ...item,
        order: (lastOrder += 1),
        isActive: false,
        isStarted: false,
        awaited: new Map(),
        result,
        resolve,
      });
      poke();
      return result;
    },
    /** Takes a node out before it is sent. False when there is none to take. */
    remove: (cardId: string) => {
      const entry = entries.get(cardId);
      if (!entry || entry.isStarted) return false;
      settle(entry, { outcome: 'dropped', reason: 'removed' });
      poke();
      return true;
    },
    /** Waiting, being sent or running. */
    has: (cardId: string) => entries.has(cardId),
    /** Call after anything that can free a slot or finish a reference. */
    poke,
    /** Drops what is not sent yet. Running jobs are not touched. */
    stop: () => {
      isStopped = true;
      endPause();
      for (const entry of entries.values()) {
        if (!entry.isActive) {
          settle(entry, { outcome: 'dropped', reason: 'stopped' });
        }
      }
      publish(new Map());
    },
    resume: () => {
      isStopped = false;
      poke();
    },
  };
}

export type GenerationQueue = ReturnType<typeof createGenerationQueue>;
