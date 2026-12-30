/**
 * Sends the queued Canvas nodes from the server, so a group run goes on without
 * a browser. The scheduling is the one the Canvas tab uses; this file feeds it
 * from the database and the saved Canvas, and writes results back.
 */

import { and, eq, gt, inArray, isNotNull } from 'drizzle-orm';

import { generationHistory } from '@/config/db/schema';
import {
  isCanvasGenerationCard,
  isCanvasOutputCard,
  type CanvasCard,
  type CanvasOutputCard,
} from '@/core/beatcanvas/canvas-types';
import { withGenerationResult } from '@/core/beatcanvas/generation-history';
import {
  createGenerationQueue,
  type QueuedGenerationState,
} from '@/core/beatcanvas/generation-queue';
import {
  getGenerationInputKey,
  isMediaGenerationCard,
  listQueueReferences,
  planGroupGeneration,
} from '@/core/beatcanvas/group-generation';
import {
  applyCanvasOperations,
  CanvasNodeChangedError,
  persistCanvasGenerationStatus,
  submitCanvasGeneration,
  toCommandCanvasCards,
  writeOnLatestCanvas,
  type CanvasWriteLock,
} from '@/core/commands/canvas-generation-service';
import { createCommandId } from '@/core/commands/contracts';
import { MAX_ACTIVE_UPLOAD_INTENTS_PER_PROJECT } from '@/core/effects/generation-upload-intent';
import { findCanvasJob } from '@/core/effects/canvas-job-control';
import { wasGenerationReadSince } from '@/core/effects/generation-reads';
import {
  getUnavailableProviderError,
  syncGeneration,
} from '@/core/effects/generation-sync';
import { getGenerationById } from '@/core/effects/record-generation';
import { UNCONFIRMED_SUBMIT_MESSAGE } from '@/core/effects/unconfirmed-submit';
import { loadProjectWithLatestSnapshot } from '@/core/projects/projects';
import { getTemplateGenerationBlockers } from '@/core/workflows/workflow-template';
import { getDb } from '@/core/workspace-lib/db-adapter';

import { isServerQueueRun, QUEUE_COMMAND_PREFIX } from './run-id';
import {
  addQueuedNodes,
  deleteQueuedNode,
  listQueuedNodes,
  markNodeSending,
  markNodeWaiting,
  removeWaitingNodes,
  type QueuedNode,
} from './store';

const TICK_MS = 5_000;
/**
 * Jobs sent side by side. A send that uploads a reference holds one of the two
 * upload authorizations a project may have open.
 */
const MAX_SENDING = MAX_ACTIVE_UPLOAD_INTENTS_PER_PROJECT;
/** A video takes several times as long as a picture. */
const VIDEO_WEIGHT = 3;
/** How far back a new process looks for results it still has to write. */
const UNWRITTEN_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * A page writes the results of the jobs it follows. The server waits this long
 * before writing one of those itself; a hidden tab may only wake once a minute.
 */
const PAGE_WRITE_GRACE_MS = 90_000;
/**
 * A send without a job row is only repeated after this long: another server on
 * the same data could still be preparing it.
 */
const LOST_SEND_GRACE_MS = 5 * 60_000;

export const NOT_SENT_REFERENCE_MESSAGE =
  'Not sent: a node it uses has no new result.';
export const NOT_SENT_CHANGED_MESSAGE =
  'Not sent: this node was changed while it was waiting.';

export type ServerQueueState = QueuedGenerationState | 'sending';

type ProjectView = {
  cards: Record<string, CanvasCard>;
  /** The cards as saved, for writing one back. */
  stored: Record<string, CanvasCard>;
  version: number;
  organization: Parameters<
    typeof getTemplateGenerationBlockers
  >[0]['organization'];
};

const EMPTY_VIEW: ProjectView = {
  cards: {},
  stored: {},
  version: 0,
  organization: undefined,
};

const keyOf = (projectId: string, cardId: string) =>
  JSON.stringify([projectId, cardId]);
const parseKey = (key: string) => JSON.parse(key) as [string, string];

const isBusy = (status: string | null | undefined) =>
  status === 'pending' || status === 'processing';

/**
 * Commands being sent by this process. Kept on the global object so that a
 * reloaded module does not take a submit under way for one that was lost.
 */
const globalState = globalThis as typeof globalThis & {
  __beatdesignSendingCommands?: Set<string>;
  __beatdesignQueueWorker?: {
    module: symbol;
    worker: ReturnType<typeof createCanvasQueueWorker>;
  };
};
/** Another copy of this module, after a reload, has another one. */
const thisModule = Symbol('generation queue worker');
const sendingCommands = (globalState.__beatdesignSendingCommands ??= new Set());

const toStoredCards = (cards: unknown[]) =>
  Object.fromEntries(
    toCommandCanvasCards(cards).map((card) => [card.id, card])
  ) as Record<string, CanvasCard>;

/** A node finished on the server has its file only on the output card. */
const withResults = (stored: Record<string, CanvasCard>) =>
  Object.fromEntries(
    Object.values(stored).map((card) => [
      card.id,
      isCanvasGenerationCard(card)
        ? withGenerationResult(card, stored)
        : card,
    ])
  ) as Record<string, CanvasCard>;

const loadView = async (projectId: string): Promise<ProjectView | null> => {
  const state = await loadProjectWithLatestSnapshot({ projectId });
  if (!state) return null;
  const stored = toStoredCards(state.snapshot.cards);
  return {
    cards: withResults(stored),
    stored,
    version: state.snapshotVersion,
    organization: (state.snapshot as { organization?: unknown })
      .organization as ProjectView['organization'],
  };
};

const createWriteLock = (): CanvasWriteLock => {
  let last: Promise<unknown> = Promise.resolve();
  return (write) => {
    const next = last.then(write, write);
    last = next.catch(() => undefined);
    return next;
  };
};

const planNode = (view: ProjectView, cardId: string, isRequested: boolean) =>
  planGroupGeneration({
    cards: view.cards,
    memberCardIds: [cardId],
    requestedCardId: isRequested ? cardId : undefined,
    // A reference that is still being made is for the scheduler to wait for.
    isRunning: (id) =>
      id !== cardId &&
      Object.values(view.cards).some(
        (card) =>
          isCanvasOutputCard(card) &&
          card.sourceConfigCardId === id &&
          isBusy(card.status)
      ),
    isBlocked: (id) =>
      getTemplateGenerationBlockers(
        {
          cards: Object.values(view.cards),
          organization: view.organization,
        },
        id
      ).length > 0,
  });

export function createCanvasQueueWorker({
  tickMs = TICK_MS,
  limit,
  setTimer,
  pageWriteGraceMs = PAGE_WRITE_GRACE_MS,
  lostSendGraceMs = LOST_SEND_GRACE_MS,
}: {
  tickMs?: number;
  limit?: number;
  setTimer?: Parameters<typeof createGenerationQueue>[0]['setTimer'];
  pageWriteGraceMs?: number;
  lostSendGraceMs?: number;
} = {}) {
  const views = new Map<string, ProjectView>();
  const rows = new Map<string, QueuedNode>();
  /** Projects with queue results that are not on the Canvas yet. */
  const unwritten = new Set<string>();
  /** Provider jobs that are running now, whoever sent them. */
  let runningIds = new Set<string>();
  const jobIds = new Map<string, string>();
  /** When a job of a page was first seen ended. */
  const endedAt = new Map<string, number>();
  const followers = new Map<
    string,
    (outcome: 'succeeded' | 'failed') => void
  >();
  let waiting: ReadonlyMap<string, QueuedGenerationState> = new Map();
  const withCanvasWrite = createWriteLock();

  const queue = createGenerationQueue({
    limit,
    setTimer,
    maxSending: MAX_SENDING,
    gate: { acquire: async () => () => {} },
    listReferences: (key) => {
      const [projectId, cardId] = parseKey(key);
      const view = views.get(projectId) ?? EMPTY_VIEW;
      return listQueueReferences(cardId, view.cards, () => false).map(
        (reference) => ({
          ...reference,
          cardId: keyOf(projectId, reference.cardId),
        })
      );
    },
    isRunning: (key) => runningIds.has(jobIds.get(key) ?? ''),
    countRunning: () => runningIds.size,
    onChange: (next) => {
      waiting = next;
    },
  });

  const refreshView = async (projectId: string) => {
    const view = await loadView(projectId);
    if (view) views.set(projectId, view);
    else views.delete(projectId);
    return view;
  };

  /** Says on the node why nothing was sent, unless it got a result anyway. */
  const markNotSent = async (
    projectId: string,
    cardId: string,
    message: string
  ) => {
    await withCanvasWrite(() =>
      writeOnLatestCanvas(async () => {
        const view = await refreshView(projectId);
        const card = view?.stored[cardId];
        if (!view || !card || !isCanvasGenerationCard(card)) return;
        const isAnswered = Object.values(view.stored).some(
          (output) =>
            isCanvasOutputCard(output) &&
            output.sourceConfigCardId === cardId &&
            (isBusy(output.status) || output.status === 'succeeded')
        );
        if (isAnswered || isBusy(card.status)) return;
        await applyCanvasOperations({
          projectId,
          origin: 'system',
          commandKey: `${QUEUE_COMMAND_PREFIX}${createCommandId()}`,
          expectedRevision: view.version,
          isFromRead: true,
          operations: [
            {
              type: 'upsert_card',
              card: {
                ...card,
                url: null,
                assetId: null,
                status: 'failed',
                error: message,
              },
            },
          ],
        });
      })
    );
  };

  /** Takes back the output card of a node that certainly was not sent. */
  const removeUnsentOutput = async (
    projectId: string,
    cardId: string,
    outputCardId: string
  ) =>
    withCanvasWrite(() =>
      writeOnLatestCanvas(async () => {
        const view = await refreshView(projectId);
        if (!view?.stored[outputCardId]) return;
        const card = view.stored[cardId];
        await applyCanvasOperations({
          projectId,
          origin: 'system',
          commandKey: `${QUEUE_COMMAND_PREFIX}${createCommandId()}`,
          expectedRevision: view.version,
          isFromRead: true,
          operations: [
            { type: 'remove_card', cardId: outputCardId },
            ...(card && isCanvasGenerationCard(card)
              ? [
                  {
                    type: 'upsert_card' as const,
                    card: { ...card, status: 'idle' as const, error: null },
                  },
                ]
              : []),
          ],
        });
      })
    );

  /**
   * Settles a node whose send did not finish here: the process ended, or a
   * write failed. The history says whether the provider was called. If it was,
   * the job is linked to its card and never sent again.
   */
  const reconcile = async (row: QueuedNode, failure?: string) => {
    const { projectId, cardId, commandId, sentAt } = row;
    const view = await refreshView(projectId);
    const stored = view?.stored[`output:${commandId}`];
    const output = stored && isCanvasOutputCard(stored) ? stored : null;
    const job = await findCanvasJob({
      projectId,
      sourceCardId: cardId,
      since: sentAt ?? row.createdAt,
    });
    const generation = job
      ? await getGenerationById({ id: job.wmTaskId })
      : null;
    const write = (
      status: 'pending' | 'processing' | 'succeeded' | 'failed',
      generationId: string | null,
      details: { output?: unknown; error?: string | null }
    ) =>
      withCanvasWrite(() =>
        persistCanvasGenerationStatus({
          projectId,
          generationId,
          status,
          ...details,
          commandKey: `${QUEUE_COMMAND_PREFIX}${createCommandId()}`,
          sourceCardId: cardId,
          outputCardId: `output:${commandId}`,
          origin: 'system',
        })
      );

    if (generation) {
      const isAccepted = Boolean(generation.providerTaskId);
      if (output && !output.sourceGenerationId) {
        if (isAccepted) {
          await write(
            generation.status as 'pending' | 'processing',
            generation.id,
            { output: generation.output, error: generation.error }
          );
        } else if (isBusy(output.status)) {
          await write('failed', generation.id, {
            error: generation.error ?? UNCONFIRMED_SUBMIT_MESSAGE,
          });
        }
      } else if (!output && !isAccepted && generation.status === 'failed') {
        await markNotSent(
          projectId,
          cardId,
          generation.error ?? 'Generation submission failed.'
        );
      }
      unwritten.add(projectId);
    } else if (failure !== undefined) {
      // Never sent, and this process knows why.
      if (!output) await markNotSent(projectId, cardId, failure);
      else if (isBusy(output.status))
        await write('failed', null, { error: failure });
    } else {
      // The process ended before the provider was called: send it again.
      if (sentAt && Date.now() - sentAt.getTime() < lostSendGraceMs) return;
      if (output) await removeUnsentOutput(projectId, cardId, output.id);
      await markNodeWaiting(projectId, cardId);
      return;
    }
    await deleteQueuedNode(projectId, cardId);
    rows.delete(keyOf(projectId, cardId));
  };

  const submit = async (
    row: QueuedNode,
    commandId: string,
    askedKey: string
  ) => {
    const { projectId, cardId } = row;
    unwritten.add(projectId);
    try {
      return await submitCanvasGeneration({
        projectId,
        cardId,
        commandId,
        origin: 'system',
        discardOutputAtCapacity: true,
        withCanvasWrite,
        // Looked at again where the output is placed: the node may have been
        // edited, removed or generated elsewhere since it was picked.
        stillWanted: (cards) => {
          const saved = toStoredCards(cards);
          const latest = {
            ...(views.get(projectId) ?? EMPTY_VIEW),
            cards: withResults(saved),
          };
          return (
            getGenerationInputKey(cardId, latest.cards) === askedKey &&
            planNode(latest, cardId, row.isRequested).runnable.length > 0
          );
        },
      });
    } finally {
      // A pass during the submit saw a card without a job id yet.
      unwritten.add(projectId);
    }
  };

  const send = async (
    row: QueuedNode,
    askedKey: string,
    onSubmitted: () => void
  ) => {
    const { projectId, cardId } = row;
    const key = keyOf(projectId, cardId);
    const view = await refreshView(projectId);
    if (!view || getGenerationInputKey(cardId, view.cards) !== askedKey)
      return 'changed' as const;

    const commandId = `${QUEUE_COMMAND_PREFIX}${createCommandId()}`;
    // Listed before the row is marked and until the row says what happened, so
    // that no pass takes this send for a lost one.
    sendingCommands.add(commandId);
    if (!(await markNodeSending(projectId, cardId, commandId))) {
      sendingCommands.delete(commandId);
      return 'cancelled' as const;
    }
    let generationId: string | null;
    let status: Awaited<ReturnType<typeof submit>>['status'];
    try {
      const submission = await submit(row, commandId, askedKey);
      if (submission.isDiscarded) {
        await markNodeWaiting(projectId, cardId);
        await refreshView(projectId);
        return 'refused' as const;
      }
      ({ generationId, status } = submission);
      await deleteQueuedNode(projectId, cardId);
      rows.delete(key);
    } catch (error) {
      if (error instanceof CanvasNodeChangedError) return 'changed' as const;
      console.error(`queued generation of ${cardId} failed:`, error);
      const [claimed] = (await listQueuedNodes(projectId)).filter(
        (node) => node.commandId === commandId
      );
      if (claimed) {
        await reconcile(
          claimed,
          error instanceof Error
            ? error.message
            : 'Generation submission failed.'
        );
      }
      return 'failed' as const;
    } finally {
      sendingCommands.delete(commandId);
    }

    if ((status === 'pending' || status === 'processing') && generationId) {
      jobIds.set(key, generationId);
      runningIds.add(generationId);
    }
    // The nodes that use this one must see it running before they are looked at.
    await refreshView(projectId);
    onSubmitted();
    if (status === 'succeeded') return 'succeeded' as const;
    if (status === 'failed' || !generationId) return 'failed' as const;
    const jobId = generationId;
    return new Promise<'succeeded' | 'failed'>((resolve) => {
      followers.set(jobId, resolve);
    });
  };

  const enter = (row: QueuedNode) => {
    const { projectId, cardId } = row;
    const key = keyOf(projectId, cardId);
    if (queue.has(key)) return;
    rows.set(key, row);
    void queue
      .add({
        cardId: key,
        weight:
          views.get(projectId)?.cards[cardId]?.type === 'video'
            ? VIDEO_WEIGHT
            : 1,
        canStart: () => {
          const view = views.get(projectId);
          return Boolean(
            view &&
              getGenerationInputKey(cardId, view.cards) === row.inputKey &&
              planNode(view, cardId, row.isRequested).runnable.length > 0
          );
        },
        start: ({ onSubmitted }) => send(row, row.inputKey, onSubmitted),
      })
      .then(async (result) => {
        if (result.outcome !== 'dropped') return;
        if (result.reason !== 'reference' && result.reason !== 'changed')
          return;
        await markNotSent(
          projectId,
          cardId,
          result.reason === 'reference'
            ? NOT_SENT_REFERENCE_MESSAGE
            : NOT_SENT_CHANGED_MESSAGE
        );
        await deleteQueuedNode(projectId, cardId);
        rows.delete(key);
      })
      .catch((error) => console.error('generation queue error:', error));
  };

  /** Writes the results that have arrived for jobs the server has to report. */
  const writeResults = async (projectId: string) => {
    const view = await refreshView(projectId);
    if (!view) {
      unwritten.delete(projectId);
      return;
    }
    const awaitedIds = new Set(
      [...rows.values()]
        .filter((row) => row.projectId === projectId)
        .flatMap((row) => {
          const card = view.cards[row.cardId];
          return isCanvasGenerationCard(card) ? card.referenceCardIds : [];
        })
    );
    let pending = 0;
    let written = 0;
    for (const card of Object.values(view.cards)) {
      if (!isCanvasOutputCard(card) || !isBusy(card.status)) continue;
      // Other jobs belong to the browser or to MCP, unless a queued node waits.
      const isOwn = isServerQueueRun(card.generationRunId);
      if (!isOwn && !awaitedIds.has(card.sourceConfigCardId)) continue;
      // One card that cannot be written must not hold up the rest.
      try {
        const result = await writeResult(projectId, card, isOwn);
        if (result === 'waiting') pending += 1;
        if (result === 'written') written += 1;
      } catch (error) {
        console.error(`queued result of ${card.id} not written:`, error);
        pending += 1;
      }
    }
    if (written > 0) await refreshView(projectId);
    if (pending === 0) unwritten.delete(projectId);
  };

  const writeResult = async (
    projectId: string,
    card: CanvasOutputCard,
    isOwn: boolean
  ) => {
    const generationId = card.sourceGenerationId;
    // Being sent: the id is written with the answer.
    if (!generationId) return isOwn ? 'waiting' : 'skipped';
    let generation = await getGenerationById({ id: generationId });
    if (!generation) return 'skipped';
    if (isBusy(generation.status)) {
      const synced = await syncGeneration({
        wmTaskId: generationId,
        effectId: generation.effectId,
      }).catch((error) => {
        console.error('queued generation status check failed:', error);
        return null;
      });
      if (synced?.ok) generation = synced.generation;
    }
    if (isBusy(generation.status)) return 'waiting';

    // Two writers of one card would collide in the page's save.
    const now = Date.now();
    if (wasGenerationReadSince(generationId, now - pageWriteGraceMs))
      return 'waiting';
    if (!isOwn) {
      const since = endedAt.get(generationId) ?? now;
      endedAt.set(generationId, since);
      if (now - since < pageWriteGraceMs) return 'waiting';
    }

    await withCanvasWrite(() =>
      persistCanvasGenerationStatus({
        projectId,
        generationId,
        status: generation.status as 'succeeded' | 'failed',
        output: generation.output,
        error: generation.error,
        commandKey: `generation-status:${generationId}:${generation.status}`,
        sourceCardId: card.sourceConfigCardId,
        outputCardId: card.id,
        origin: 'system',
      })
    );
    endedAt.delete(generationId);
    return 'written';
  };

  const listRunningIds = async () => {
    const db = await getDb();
    const unfinished: Array<{ id: string; effectId: number; input: unknown }> =
      await db
        .select({
          id: generationHistory.id,
          effectId: generationHistory.effectId,
          input: generationHistory.input,
        })
        .from(generationHistory)
      .where(
        and(
          inArray(generationHistory.status, ['pending', 'processing']),
          isNotNull(generationHistory.providerTaskId)
        )
      );
    const running = new Set<string>();
    for (const job of unfinished) {
      // A job of a removed provider never ends, so it cannot hold a slot.
      if (!(await getUnavailableProviderError(job))) running.add(job.id);
    }
    return running;
  };

  /** Rows marked as being sent that nothing is sending any more. */
  const settleLostSends = async () => {
    for (const row of await listQueuedNodes()) {
      const { commandId } = row;
      if (!commandId || sendingCommands.has(commandId)) continue;
      try {
        await reconcile(row);
      } catch (error) {
        console.error(`queued node ${row.cardId} not settled:`, error);
      }
    }
  };

  const findUnwrittenProjects = async () => {
    const db = await getDb();
    const recent: Array<{ projectId: string | null }> = await db
      .selectDistinct({ projectId: generationHistory.projectId })
      .from(generationHistory)
      .where(
        gt(
          generationHistory.createdAt,
          new Date(Date.now() - UNWRITTEN_LOOKBACK_MS)
        )
      );
    for (const { projectId } of recent) {
      if (projectId) unwritten.add(projectId);
    }
  };

  let isStarted = false;
  const step = async () => {
    if (!isStarted) {
      await findUnwrittenProjects();
      isStarted = true;
    }
    await settleLostSends();
    const stored = await listQueuedNodes();
    const storedKeys = new Set(
      stored.map((row) => keyOf(row.projectId, row.cardId))
    );
    for (const key of rows.keys()) {
      if (!storedKeys.has(key) && queue.remove(key)) rows.delete(key);
    }
    for (const row of stored) {
      rows.set(keyOf(row.projectId, row.cardId), row);
    }

    runningIds = await listRunningIds();
    const projects = new Set([
      ...unwritten,
      ...stored.map((row) => row.projectId),
    ]);
    for (const projectId of projects) {
      try {
        await writeResults(projectId);
      } catch (error) {
        console.error(`queued results of ${projectId} not written:`, error);
      }
    }
    // Checking status above can have ended jobs.
    runningIds = await listRunningIds();

    for (const [generationId, resolve] of followers) {
      if (runningIds.has(generationId)) continue;
      const generation = await getGenerationById({ id: generationId });
      followers.delete(generationId);
      resolve(generation?.status === 'succeeded' ? 'succeeded' : 'failed');
    }
    for (const row of stored) {
      if (!row.commandId) enter(row);
    }
    queue.poke();
  };

  let current: Promise<void> | null = null;
  let isRequestedAgain = false;
  /** One pass at a time; a call during a pass runs another one after it. */
  const tick = (): Promise<void> => {
    if (current) {
      isRequestedAgain = true;
      return current;
    }
    current = (async () => {
      do {
        isRequestedAgain = false;
        await step();
      } while (isRequestedAgain);
    })().finally(() => {
      current = null;
    });
    return current;
  };

  const kick = () => {
    void tick().catch((error) =>
      console.error('generation queue pass failed:', error)
    );
  };

  let timer: ReturnType<typeof setInterval> | null = null;

  return {
    tick,
    start: () => {
      if (timer) return;
      queue.resume();
      timer = setInterval(kick, tickMs);
      timer.unref?.();
      kick();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
      queue.stop();
    },
    /** Queues image and video nodes as they are saved now. */
    enqueue: async ({
      projectId,
      cardIds,
      requestedCardId,
    }: {
      projectId: string;
      cardIds: string[];
      requestedCardId?: string;
    }) => {
      const view = await loadView(projectId);
      if (!view) throw new Error('Project not found.');
      const nodes = [...new Set(cardIds)].flatMap((cardId) => {
        if (!isMediaGenerationCard(view.cards[cardId])) return [];
        const inputKey = getGenerationInputKey(cardId, view.cards);
        return inputKey === null
          ? []
          : [{ cardId, inputKey, isRequested: cardId === requestedCardId }];
      });
      await addQueuedNodes(projectId, nodes);
      kick();
      return nodes.map(({ cardId }) => cardId);
    },
    /** Takes out nodes that are not being sent; all of the project without ids. */
    remove: async ({
      projectId,
      cardIds,
    }: {
      projectId: string;
      cardIds?: string[];
    }) => {
      const removed = await removeWaitingNodes(projectId, cardIds);
      for (const cardId of removed) {
        const key = keyOf(projectId, cardId);
        queue.remove(key);
        rows.delete(key);
      }
      return removed;
    },
    list: async (projectId: string) => {
      // An open Canvas asks now and then: a result left behind is looked for.
      unwritten.add(projectId);
      const stored = await listQueuedNodes(projectId);
      return stored.map((row) => ({
        cardId: row.cardId,
        state: (row.commandId
          ? 'sending'
          : (waiting.get(keyOf(projectId, row.cardId)) ??
            'slot')) as ServerQueueState,
      }));
    },
  };
}

export type CanvasQueueWorker = ReturnType<typeof createCanvasQueueWorker>;

/** The one worker of this server process, started on first use. */
export function getCanvasQueueWorker() {
  if (globalState.__beatdesignQueueWorker?.module !== thisModule) {
    // A reload in development: the old code stops, so that one worker runs.
    globalState.__beatdesignQueueWorker?.worker.stop();
    globalState.__beatdesignQueueWorker = {
      module: thisModule,
      worker: createCanvasQueueWorker(),
    };
  }
  const { worker } = globalState.__beatdesignQueueWorker;
  worker.start();
  return worker;
}
