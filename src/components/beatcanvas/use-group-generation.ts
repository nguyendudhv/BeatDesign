import type { CanvasCard } from '@/core/beatcanvas/canvas-types';
import {
  createGenerationQueue,
  type QueuedGenerationState,
} from '@/core/beatcanvas/generation-queue';
import {
  getGenerationInputKey,
  isMediaGenerationCard,
  listGenerationChain,
  listQueueReferences,
  planGroupGeneration,
  type GroupGenerationPlan,
  type GroupGenerationSkipReason,
} from '@/core/beatcanvas/group-generation';
import type { CanvasOrganization } from '@/core/organization/canvas-organization';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import { toast } from 'sonner';

import {
  countGenerationActivities,
  getGenerationActivity,
  setQueuedGenerations,
  subscribeGenerationActivity,
} from './generation-activity-store';
import type { GroupGenerationDialogProps } from './group-generation-dialog';

const SKIP_REASONS: GroupGenerationSkipReason[] = [
  'succeeded',
  'running',
  'unconfirmed',
  'queued',
  'blocked',
  'missing_reference',
];
const OUTCOMES = ['succeeded', 'failed', 'dropped'] as const;
/** A video takes several times as long as a picture. */
const VIDEO_WEIGHT = 3;

const describeSkipped = (
  t: ReturnType<typeof useTranslations>,
  skipped: GroupGenerationPlan['skipped']
) =>
  SKIP_REASONS.flatMap((reason) => {
    const count = skipped.filter((node) => node.reason === reason).length;
    return count > 0 ? [t(`generateGroupSkip_${reason}`, { count })] : [];
  });

/** The queue that goes on in the server after this Canvas is closed. */
export type ServerGenerationQueue = {
  /** Nodes waiting there, and what each one waits for. */
  states: ReadonlyMap<string, QueuedGenerationState>;
  add: (cardIds: string[], requestedCardId?: string) => Promise<string[]>;
  /** Without ids, everything of the project that is not being sent. */
  remove: (cardIds?: string[]) => Promise<string[]>;
};

/**
 * Generates the image and video nodes of one Canvas: a whole group after the
 * user confirms it, or one node. A queue keeps to the provider's limit on
 * running jobs and sends a node once the nodes it uses have their results.
 * With a server queue, confirmed runs go there; a single node is sent from the
 * queue of this tab.
 */
export function useGroupGeneration({
  canvasCardsRef,
  organization,
  blockersByCard,
  runGenerateDraft,
  serverQueue,
}: {
  canvasCardsRef: MutableRefObject<Record<string, CanvasCard>>;
  organization: CanvasOrganization | undefined;
  blockersByCard: Record<string, string[] | undefined>;
  serverQueue?: ServerGenerationQueue;
  runGenerateDraft: (
    draftId: string,
    options?: {
      suppressSuccessToast: boolean;
      suppressResultFocus: boolean;
      onSubmitted: () => void;
      canSubmit: () => boolean;
      onAtCapacity: (refusal: { isCancelled: boolean }) => void;
    }
  ) => Promise<boolean>;
}) {
  const t = useTranslations('Organization');
  // A queued node outlives many renders, so it reads the newest values here.
  const values = {
    organization,
    blockersByCard,
    runGenerateDraft,
    serverQueue,
    t,
  };
  const latestRef = useRef(values);
  latestRef.current = values;

  const [queuedCardIds, setQueuedCardIds] = useState<ReadonlySet<string>>(
    () => new Set<string>()
  );
  const [queue] = useState(() =>
    createGenerationQueue({
      listReferences: (cardId) =>
        listQueueReferences(cardId, canvasCardsRef.current, (id) =>
          Boolean(getGenerationActivity(id))
        ),
      isRunning: (cardId) => Boolean(getGenerationActivity(cardId)),
      countRunning: countGenerationActivities,
      onChange: (waiting) => {
        setQueuedGenerations(waiting);
        setQueuedCardIds(new Set(waiting.keys()));
      },
    })
  );

  const pendingRef = useRef<{
    replan: () => GroupGenerationPlan;
    cardIds: ReadonlySet<string>;
    /** Set for a chain: the node the user asked to generate. */
    requestedCardId?: string;
  } | null>(null);
  const [confirmation, setConfirmation] = useState({
    open: false,
    groupName: '',
    submitCount: 0,
    skippedCount: 0,
    skipReasons: [] as string[],
    /** Node names in running order, for a chain. */
    steps: undefined as string[] | undefined,
  });

  const isUnmountedRef = useRef(false);
  useEffect(() => {
    isUnmountedRef.current = false;
    queue.resume();
    const unsubscribe = subscribeGenerationActivity(queue.poke);
    return () => {
      isUnmountedRef.current = true;
      unsubscribe();
      queue.stop();
    };
  }, [queue]);
  // A result can also arrive without a job of this tab, for example over MCP.
  useEffect(() => queue.poke());

  const planCards = useCallback(
    (
      memberCardIds: readonly string[],
      {
        isQueued,
        requestedCardId,
      }: {
        isQueued?: (cardId: string) => boolean;
        requestedCardId?: string;
      } = {}
    ) =>
      planGroupGeneration({
        cards: canvasCardsRef.current,
        memberCardIds,
        requestedCardId,
        isRunning: (cardId) => Boolean(getGenerationActivity(cardId)),
        isQueued,
        isBlocked: (cardId) =>
          Boolean(latestRef.current.blockersByCard[cardId]?.length),
      }),
    [canvasCardsRef]
  );

  /** Waiting in this tab or in the server. */
  const isAlreadyQueued = useCallback(
    (cardId: string) =>
      queue.has(cardId) ||
      Boolean(latestRef.current.serverQueue?.states.has(cardId)),
    [queue]
  );

  const planGroup = useCallback(
    (groupId: string) =>
      planCards(
        latestRef.current.organization?.groups[groupId]?.memberCardIds ?? [],
        { isQueued: isAlreadyQueued }
      ),
    [isAlreadyQueued, planCards]
  );

  const notifyNothingToGenerate = useCallback((plan: GroupGenerationPlan) => {
    const { t } = latestRef.current;
    toast(t('generateGroupNothing'), {
      description: describeSkipped(t, plan.skipped).join(' · '),
    });
  }, []);

  const onGenerateGroup = useCallback(
    (groupId: string) => {
      const plan = planGroup(groupId);
      if (plan.runnable.length === 0) {
        notifyNothingToGenerate(plan);
        return;
      }
      const { organization, t } = latestRef.current;
      pendingRef.current = {
        replan: () => planGroup(groupId),
        cardIds: new Set(plan.runnable.map(({ cardId }) => cardId)),
      };
      setConfirmation({
        open: true,
        groupName: organization?.groups[groupId]?.name ?? '',
        submitCount: plan.runnable.length,
        skippedCount: plan.skipped.length,
        skipReasons: describeSkipped(t, plan.skipped),
        steps: undefined,
      });
    },
    [notifyNothingToGenerate, planGroup]
  );

  const addToServer = useCallback(
    async (
      server: ServerGenerationQueue,
      ids: string[],
      requestedCardId?: string
    ) => {
      // The server cannot see this tab's queue: what these nodes wait for here
      // goes along, or they would be sent without it.
      const cardIds = [...ids];
      for (const cardId of cardIds) {
        const card = canvasCardsRef.current[cardId];
        if (!isMediaGenerationCard(card)) continue;
        for (const referenceId of card.referenceCardIds) {
          if (!cardIds.includes(referenceId) && queue.remove(referenceId))
            cardIds.push(referenceId);
        }
      }
      try {
        const added = await server.add(cardIds, requestedCardId);
        const { t } = latestRef.current;
        toast.success(t('generationQueueOnServer', { count: added.length }));
      } catch (error) {
        const { t } = latestRef.current;
        toast.error(t('generationQueueServerFailed'), {
          description: error instanceof Error ? error.message : undefined,
        });
      }
    },
    [canvasCardsRef, queue]
  );

  /** Puts one node in the queue. It is sent as asked now, or not at all. */
  const enqueue = useCallback(
    (
      cardId: string,
      {
        isBatch,
        requestedCardId,
      }: { isBatch: boolean; requestedCardId?: string }
    ) => {
      const readInputKey = () =>
        getGenerationInputKey(cardId, canvasCardsRef.current);
      const askedKey = readInputKey();
      // A node can wait for minutes, and the user goes on editing meanwhile.
      const isAsAsked = () => readInputKey() === askedKey;

      return queue.add({
        cardId,
        weight:
          canvasCardsRef.current[cardId]?.type === 'video' ? VIDEO_WEIGHT : 1,
        canStart: () =>
          isAsAsked() &&
          (isBatch
            ? planCards([cardId], { requestedCardId }).runnable.length > 0
            : !getGenerationActivity(cardId)),
        start: async ({ onSubmitted }) => {
          let isWithdrawn = false;
          let refusal: 'refused' | 'cancelled' | null = null;
          const succeeded = await latestRef.current.runGenerateDraft(cardId, {
            suppressSuccessToast: isBatch,
            suppressResultFocus: isBatch,
            onSubmitted,
            canSubmit: () => {
              isWithdrawn = !isAsAsked();
              return !isWithdrawn;
            },
            onAtCapacity: ({ isCancelled }) => {
              refusal = isCancelled ? 'cancelled' : 'refused';
            },
          });
          if (refusal) return refusal;
          if (isWithdrawn) return 'changed';
          return succeeded ? 'succeeded' : 'failed';
        },
      });
    },
    [canvasCardsRef, planCards, queue]
  );

  const generateNode = useCallback(
    async (cardId: string) => {
      const result = await enqueue(cardId, { isBatch: false });
      if (result.outcome !== 'dropped' || isUnmountedRef.current) return;
      // The user took it out, so there is nothing to tell them.
      if (result.reason !== 'reference' && result.reason !== 'changed') return;
      const { t } = latestRef.current;
      toast.warning(
        t('generationQueueNotSent', {
          name: canvasCardsRef.current[cardId]?.name || cardId,
        }),
        { description: t(`generationQueueDropped_${result.reason}`) }
      );
    },
    [canvasCardsRef, enqueue]
  );

  /**
   * One node. Nodes that were never generated and that it uses are offered
   * first, in order; nodes already on their way are simply waited for.
   */
  const onGenerateNode = useCallback(
    (cardId: string) => {
      // Only image and video jobs take turns; anything else explains itself.
      if (!isMediaGenerationCard(canvasCardsRef.current[cardId])) {
        void latestRef.current.runGenerateDraft(cardId);
        return;
      }
      const { t } = latestRef.current;
      const nameOf = (id: string) => canvasCardsRef.current[id]?.name || id;
      if (isAlreadyQueued(cardId)) {
        toast(t('generationQueueAlready', { name: nameOf(cardId) }));
        return;
      }
      if (getGenerationActivity(cardId)) return;

      const cardIds = listGenerationChain(cardId, canvasCardsRef.current);
      if (cardIds.length > 1) {
        const replan = () =>
          planCards(cardIds, {
            isQueued: isAlreadyQueued,
            requestedCardId: cardId,
          });
        const plan = replan();
        if (!plan.runnable.some((node) => node.cardId === cardId)) {
          // Name the node in the way, not the ones only held up by it.
          const cause =
            plan.skipped.find((node) => node.reason !== 'missing_reference') ??
            plan.skipped[0];
          toast.warning(
            t('generateChainBlocked', { name: nameOf(cause?.cardId ?? cardId) }),
            { description: cause && describeSkipped(t, [cause]).join() }
          );
          return;
        }
        if (plan.runnable.length > 1) {
          pendingRef.current = {
            replan,
            cardIds: new Set(plan.runnable.map((node) => node.cardId)),
            requestedCardId: cardId,
          };
          setConfirmation({
            open: true,
            groupName: nameOf(cardId),
            submitCount: plan.runnable.length,
            skippedCount: 0,
            skipReasons: [],
            steps: plan.runnable.map((node) => nameOf(node.cardId)),
          });
          return;
        }
        // This tab cannot wait for what the server has not sent yet.
        const server = latestRef.current.serverQueue;
        if (server && cardIds.some((id) => server.states.has(id))) {
          void addToServer(server, [cardId], cardId);
          return;
        }
      }
      void generateNode(cardId);
    },
    [
      addToServer,
      canvasCardsRef,
      generateNode,
      isAlreadyQueued,
      planCards,
    ]
  );

  const onCancel = useCallback(() => {
    pendingRef.current = null;
    // The text stays, so it does not change while the dialog fades out.
    setConfirmation((current) => ({ ...current, open: false }));
  }, []);

  const submitNodes = useCallback(
    async (
      runnable: GroupGenerationPlan['runnable'],
      requestedCardId?: string
    ) => {
      const server = latestRef.current.serverQueue;
      if (server) {
        await addToServer(
          server,
          runnable.map(({ cardId }) => cardId),
          requestedCardId
        );
        return;
      }
      // Added in one go, so the queue ranks them together.
      const results = await Promise.all(
        runnable.map(({ cardId }) =>
          enqueue(cardId, { isBatch: true, requestedCardId })
        )
      );
      if (isUnmountedRef.current) return;

      const { t } = latestRef.current;
      const counts = OUTCOMES.map((outcome) => ({
        outcome,
        count: results.filter((result) => result.outcome === outcome).length,
      })).filter(({ count }) => count > 0);
      const isComplete = results.every(
        (result) => result.outcome === 'succeeded'
      );
      const title = t(
        requestedCardId ? 'generateChainDone' : 'generateGroupDone'
      );
      (isComplete ? toast.success : toast.warning)(title, {
        description: counts
          .map(({ outcome, count }) =>
            t(`generateGroupDone_${outcome}`, { count })
          )
          .join(' · '),
      });
    },
    [addToServer, enqueue]
  );

  const onConfirm = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    onCancel();
    // The Canvas can change while the dialog is open, for example through MCP.
    const plan = pending.replan();
    const runnable = plan.runnable.filter(({ cardId }) =>
      pending.cardIds.has(cardId)
    );
    if (runnable.length === 0) {
      notifyNothingToGenerate(plan);
      return;
    }
    void submitNodes(runnable, pending.requestedCardId);
  }, [notifyNothingToGenerate, onCancel, submitNodes]);

  /** Takes waiting nodes out; nothing was sent for them. */
  const removeQueuedNodes = useCallback(
    (cardIds: string[]) => {
      const server = latestRef.current.serverQueue;
      const onServer = cardIds.filter(
        (cardId) => !queue.remove(cardId) && server?.states.has(cardId)
      );
      if (!server || onServer.length === 0) return;
      void server.remove(onServer).catch((error) => {
        toast.error(latestRef.current.t('generationQueueServerFailed'), {
          description: error instanceof Error ? error.message : undefined,
        });
      });
    },
    [queue]
  );
  const removeQueued = useCallback(
    (cardId: string) => removeQueuedNodes([cardId]),
    [removeQueuedNodes]
  );
  const onStopGroup = useCallback(
    (groupId: string) =>
      removeQueuedNodes(
        latestRef.current.organization?.groups[groupId]?.memberCardIds ?? []
      ),
    [removeQueuedNodes]
  );

  const serverStates = serverQueue?.states;
  const allQueuedCardIds = useMemo(
    () =>
      serverStates?.size
        ? new Set([...queuedCardIds, ...serverStates.keys()])
        : queuedCardIds,
    [queuedCardIds, serverStates]
  );
  const groupGeneration = useMemo(
    () => ({
      queuedCardIds: allQueuedCardIds,
      onGenerateGroup,
      onStopGroup,
    }),
    [allQueuedCardIds, onGenerateGroup, onStopGroup]
  );
  const dialogProps: GroupGenerationDialogProps = {
    ...confirmation,
    onConfirm,
    onCancel,
  };

  return {
    groupGeneration,
    onGenerateNode,
    removeQueued,
    /** Nodes that would be lost by leaving: those waiting in this tab. */
    tabWaitingCount: queuedCardIds.size,
    dialogProps,
  };
}
