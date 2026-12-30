import type { QueuedGenerationState } from '@/core/beatcanvas/generation-queue';
import { useCallback, useSyncExternalStore } from 'react';

/**
 * What a generation card is doing right now in this browser tab. It is kept
 * outside the Canvas document, so progress is never saved or synchronized.
 */
export type GenerationActivity = {
  /** The percentage the provider reported, or null before the first one. */
  progress: number | null;
};

export type GenerationActivityHandle = {
  setProgress: (progress: number | null) => void;
  end: () => void;
};

const activities = new Map<string, GenerationActivity>();
const owners = new Map<string, symbol>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

/** Marks a card as active. A later run on the same card takes over from this one. */
export function beginGenerationActivity(
  cardId: string
): GenerationActivityHandle {
  const owner = Symbol(cardId);
  owners.set(cardId, owner);
  activities.set(cardId, { progress: null });
  notify();

  return {
    setProgress: (progress) => {
      if (owners.get(cardId) !== owner || progress === null) return;
      if (activities.get(cardId)?.progress === progress) return;
      activities.set(cardId, { progress });
      notify();
    },
    end: () => {
      if (owners.get(cardId) !== owner) return;
      owners.delete(cardId);
      activities.delete(cardId);
      notify();
    },
  };
}

export const getGenerationActivity = (cardId: string) =>
  activities.get(cardId) ?? null;

/** How many jobs this tab is sending or following. */
export const countGenerationActivities = () => activities.size;

/** Cards that wait in this tab's queue, and what each one waits for. */
let queued: ReadonlyMap<string, QueuedGenerationState> = new Map();
/** The same for the server's queue, as last heard from it. */
let serverQueued: ReadonlyMap<string, QueuedGenerationState> = new Map();

export function setQueuedGenerations(
  next: ReadonlyMap<string, QueuedGenerationState>
) {
  queued = next;
  notify();
}

export function setServerQueuedGenerations(
  next: ReadonlyMap<string, QueuedGenerationState>
) {
  serverQueued = next;
  notify();
}

export const getQueuedGeneration = (cardId: string) =>
  queued.get(cardId) ?? serverQueued.get(cardId) ?? null;

/** Nodes waiting in this tab, which has to stay awake to send them. */
export const hasQueuedGenerations = () => queued.size > 0;

export function clearGenerationActivities() {
  if (!activities.size && !queued.size && !serverQueued.size) return;
  activities.clear();
  owners.clear();
  queued = new Map();
  serverQueued = new Map();
  notify();
}

export const subscribeGenerationActivity = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useGenerationActivity(cardId: string) {
  const getSnapshot = useCallback(
    () => getGenerationActivity(cardId),
    [cardId]
  );
  return useSyncExternalStore(
    subscribeGenerationActivity,
    getSnapshot,
    getSnapshot
  );
}

export function useQueuedGeneration(cardId: string) {
  const getSnapshot = useCallback(() => getQueuedGeneration(cardId), [cardId]);
  return useSyncExternalStore(
    subscribeGenerationActivity,
    getSnapshot,
    getSnapshot
  );
}
