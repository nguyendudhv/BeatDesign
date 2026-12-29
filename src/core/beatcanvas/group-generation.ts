import type {
  CanvasCard,
  CanvasGenerationCard,
  CanvasOutputCard,
} from './canvas-types';
import { isUnconfirmedSubmitError } from '@/core/effects/unconfirmed-submit';
import {
  findWorkspaceModelOption,
  getWorkspaceModelsByType,
} from '@/core/effects/workspace-models';
import {
  getCanvasGenerationMode,
  isCanvasAnalysisCard,
  isCanvasGenerationCard,
  isCanvasOutputCard,
} from './canvas-types';
import { isDraftBusyStatus } from './composer';
import { resolveCanvasTextReferences } from './text-nodes';

export type GroupGenerationSkipReason =
  | 'running'
  | 'succeeded'
  | 'unconfirmed'
  | 'queued'
  | 'blocked'
  | 'missing_reference';

export type GroupGenerationPlan = {
  /** Prerequisites come before the nodes that use them; otherwise member order. */
  runnable: Array<{ cardId: string; waitsFor: string[] }>;
  skipped: Array<{ cardId: string; reason: GroupGenerationSkipReason }>;
};

type CanvasCards = Record<string, CanvasCard | undefined>;

const isMediaGenerationCard = (
  card: CanvasCard | undefined
): card is CanvasGenerationCard =>
  isCanvasGenerationCard(card) &&
  (card.type === 'image' || card.type === 'video') &&
  !isCanvasAnalysisCard(card);

const hasUsablePrompt = (card: CanvasGenerationCard, cards: CanvasCards) => {
  try {
    return Boolean(
      resolveCanvasTextReferences({
        cards,
        referenceCardIds: card.referenceCardIds,
        prompt: card.prompt,
      }).resolvedPrompt
    );
  } catch {
    // An empty or detached text node makes a single submit fail as well.
    return false;
  }
};

const hasUnconfirmedSubmit = (outputs: CanvasOutputCard[]) => {
  const [newest] = [...outputs].sort((left, right) =>
    right.generationSnapshot.capturedAt.localeCompare(
      left.generationSnapshot.capturedAt
    )
  );
  return newest?.status === 'failed' && isUnconfirmedSubmitError(newest.error);
};

/**
 * What the user decided about a generation, as text to compare. Results of
 * referenced cards are left out, because a group run fills them in itself. For
 * the same reason the aspect ratio only counts for models that are sent one:
 * for the others it follows the referenced media.
 */
export function getGenerationInputKey(
  cardId: string,
  cards: CanvasCards
): string | null {
  const card = cards[cardId];
  if (!isCanvasGenerationCard(card)) return null;
  const model = findWorkspaceModelOption(
    getWorkspaceModelsByType(card.type === 'image' ? 'ai-image' : 'ai-video'),
    card.modelId
  );

  return JSON.stringify([
    getCanvasGenerationMode(card),
    card.modelId,
    card.prompt.trim(),
    card.workflowTemplateId,
    model?.supportedAspectRatios?.length ? card.aspectRatio : null,
    card.outputQuality,
    card.duration,
    card.language,
    card.mode,
    card.variant,
    card.quality,
    card.sound,
    card.characterOrientation,
    card.backgroundSource,
    card.referenceCardIds.map((referenceId) => {
      const reference = cards[referenceId];
      return reference?.kind === 'text'
        ? [
            referenceId,
            reference.name,
            reference.textRole,
            reference.textContent,
          ]
        : referenceId;
    }),
  ]);
}

/** Referenced generation cards that have no result to pass on yet. */
const listUnfinishedReferenceIds = (
  card: CanvasGenerationCard,
  cards: CanvasCards
) =>
  [...new Set(card.referenceCardIds)].filter((referenceId) => {
    const reference = cards[referenceId];
    return isCanvasGenerationCard(reference) && !reference.url;
  });

/**
 * The node and every image or video node it still waits for, prerequisites
 * first. A node with more than itself here cannot be generated alone.
 */
export function listGenerationChain(
  cardId: string,
  cards: CanvasCards
): string[] {
  const visited = new Set<string>();
  const chain: string[] = [];
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const card = cards[id];
    if (!isMediaGenerationCard(card)) return;
    listUnfinishedReferenceIds(card, cards).forEach(visit);
    chain.push(id);
  };
  visit(cardId);
  return chain;
}

/**
 * Decides which image and video nodes of a group can be submitted, in which
 * order, and why the others are left out.
 */
export function planGroupGeneration({
  cards,
  memberCardIds,
  isRunning,
  isQueued,
  isBlocked,
  requestedCardId,
}: {
  cards: CanvasCards;
  memberCardIds: readonly string[];
  /** Asked for by name: an earlier or unconfirmed result does not skip it. */
  requestedCardId?: string;
  isRunning?: (cardId: string) => boolean;
  isQueued?: (cardId: string) => boolean;
  isBlocked?: (cardId: string) => boolean;
}): GroupGenerationPlan {
  const outputsByCardId = new Map<string, CanvasOutputCard[]>();
  for (const card of Object.values(cards)) {
    if (!isCanvasOutputCard(card)) continue;
    const outputs = outputsByCardId.get(card.sourceConfigCardId) ?? [];
    outputsByCardId.set(card.sourceConfigCardId, [...outputs, card]);
  }

  const getOwnSkipReason = (
    card: CanvasGenerationCard
  ): GroupGenerationSkipReason | null => {
    const outputs = outputsByCardId.get(card.id) ?? [];
    const attempts = [card, ...outputs];
    if (
      attempts.some(({ status }) => isDraftBusyStatus(status)) ||
      isRunning?.(card.id)
    ) {
      return 'running';
    }
    if (card.id !== requestedCardId) {
      if (
        card.url ||
        card.resultText ||
        attempts.some(({ status }) => status === 'succeeded')
      ) {
        return 'succeeded';
      }
      if (hasUnconfirmedSubmit(outputs)) return 'unconfirmed';
    }
    if (isQueued?.(card.id)) return 'queued';
    if (isBlocked?.(card.id) || !hasUsablePrompt(card, cards)) return 'blocked';
    return null;
  };

  const members = [...new Set(memberCardIds)]
    .map((cardId) => cards[cardId])
    .filter(isMediaGenerationCard);
  const skipReasons = new Map<string, GroupGenerationSkipReason>();
  let waiting: GroupGenerationPlan['runnable'] = [];
  for (const card of members) {
    const reason = getOwnSkipReason(card);
    if (reason) skipReasons.set(card.id, reason);
    else {
      waiting.push({
        cardId: card.id,
        waitsFor: listUnfinishedReferenceIds(card, cards),
      });
    }
  }

  // A node is placed once everything it waits for is placed. Nodes that never
  // qualify wait for a card outside this run, or for each other in a cycle.
  const runnable: GroupGenerationPlan['runnable'] = [];
  const placedIds = new Set<string>();
  for (;;) {
    const next = waiting.find(({ waitsFor }) =>
      waitsFor.every((cardId) => placedIds.has(cardId))
    );
    if (!next) break;
    runnable.push(next);
    placedIds.add(next.cardId);
    waiting = waiting.filter((node) => node !== next);
  }
  for (const { cardId } of waiting) {
    skipReasons.set(cardId, 'missing_reference');
  }

  return {
    runnable,
    skipped: members.flatMap(({ id }) => {
      const reason = skipReasons.get(id);
      return reason ? [{ cardId: id, reason }] : [];
    }),
  };
}

/**
 * One submit at a time, shared by every group run of one Canvas, with at least
 * `minIntervalMs` between starts.
 *
 * The interval counts from the previous release, not from its start. A run
 * saves the Canvas before its precheck, and that takes a varying time, so two
 * prechecks can arrive much closer together than the two starts. Every precheck
 * is over by the time of the release.
 */
export function createSubmitGate({
  minIntervalMs = 600,
  now = () => performance.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
  minIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
} = {}): { acquire: () => Promise<() => void> } {
  let lastTurn: Promise<void> = Promise.resolve();
  let nextStartAt = Number.NEGATIVE_INFINITY;

  return {
    acquire: async () => {
      const previousTurn = lastTurn;
      let endTurn!: () => void;
      lastTurn = new Promise((resolve) => {
        endTurn = resolve;
      });

      await previousTurn;
      const waitMs = nextStartAt - now();
      if (waitMs > 0) await sleep(waitMs);

      let isReleased = false;
      return () => {
        if (isReleased) return;
        isReleased = true;
        nextStartAt = now() + minIntervalMs;
        endTurn();
      };
    },
  };
}

/** `dropped` means that nothing was sent for the node. */
export type GroupNodeOutcome = 'succeeded' | 'failed' | 'dropped';

/**
 * Submits the planned nodes one after another and follows them side by side. A
 * node whose prerequisite did not succeed in this run is dropped.
 */
export async function runGroupGeneration({
  runnable,
  gate,
  canStart,
  run,
  shouldStop,
  onDequeued,
}: {
  runnable: GroupGenerationPlan['runnable'];
  gate: ReturnType<typeof createSubmitGate>;
  /** Re-checked right before each submit; false drops the node. */
  canStart: (cardId: string) => boolean;
  run: (
    cardId: string,
    hooks: { onSubmitted: () => void }
  ) => Promise<GroupNodeOutcome>;
  shouldStop?: () => boolean;
  /** Called when a node leaves the queue: it was submitted or dropped. */
  onDequeued?: (cardId: string) => void;
}): Promise<{ succeeded: string[]; failed: string[]; dropped: string[] }> {
  const outcomes = new Map<string, Promise<GroupNodeOutcome>>();

  const runNode = async ({
    cardId,
    waitsFor,
  }: GroupGenerationPlan['runnable'][number]): Promise<GroupNodeOutcome> => {
    const prerequisites = await Promise.all(
      waitsFor.map((prerequisiteId) => outcomes.get(prerequisiteId))
    );
    if (
      shouldStop?.() ||
      prerequisites.some((outcome) => outcome !== 'succeeded')
    ) {
      onDequeued?.(cardId);
      return 'dropped';
    }

    const release = await gate.acquire();
    let isQueued = true;
    const leaveQueue = () => {
      if (!isQueued) return;
      isQueued = false;
      release();
      onDequeued?.(cardId);
    };
    try {
      if (shouldStop?.() || !canStart(cardId)) return 'dropped';
      return await run(cardId, { onSubmitted: leaveQueue });
    } catch {
      return 'failed';
    } finally {
      leaveQueue();
    }
  };

  for (const node of runnable) outcomes.set(node.cardId, runNode(node));

  const result: Record<GroupNodeOutcome, string[]> = {
    succeeded: [],
    failed: [],
    dropped: [],
  };
  for (const [cardId, outcome] of outcomes) {
    result[await outcome].push(cardId);
  }
  return result;
}
