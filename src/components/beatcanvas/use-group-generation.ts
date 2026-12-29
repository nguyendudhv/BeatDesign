import type { CanvasCard } from '@/core/beatcanvas/canvas-types';
import { createGenerationQueue } from '@/core/beatcanvas/generation-queue';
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

/**
 * Generates the image and video nodes of one Canvas: a whole group after the
 * user confirms it, or one node. They all go through one queue, which keeps to
 * the provider's limit on running jobs and sends a node once the nodes it uses
 * have their results. The queue lives in this tab; a sent job is an ordinary
 * generation from then on.
 */
export function useGroupGeneration({
  canvasCardsRef,
  organization,
  blockersByCard,
  runGenerateDraft,
}: {
  canvasCardsRef: MutableRefObject<Record<string, CanvasCard>>;
  organization: CanvasOrganization | undefined;
  blockersByCard: Record<string, string[] | undefined>;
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
  const latestRef = useRef({ organization, blockersByCard, runGenerateDraft, t });
  latestRef.current = { organization, blockersByCard, runGenerateDraft, t };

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

  const planGroup = useCallback(
    (groupId: string) =>
      planCards(
        latestRef.current.organization?.groups[groupId]?.memberCardIds ?? [],
        { isQueued: queue.has }
      ),
    [planCards, queue]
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
      if (queue.has(cardId)) {
        toast(t('generationQueueAlready', { name: nameOf(cardId) }));
        return;
      }
      if (getGenerationActivity(cardId)) return;

      const cardIds = listGenerationChain(cardId, canvasCardsRef.current);
      if (cardIds.length > 1) {
        const replan = () =>
          planCards(cardIds, {
            isQueued: queue.has,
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
      }
      void generateNode(cardId);
    },
    [canvasCardsRef, generateNode, planCards, queue]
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
    [enqueue]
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

  const groupGeneration = useMemo(
    () => ({ queuedCardIds, onGenerateGroup }),
    [onGenerateGroup, queuedCardIds]
  );
  const dialogProps: GroupGenerationDialogProps = {
    ...confirmation,
    onConfirm,
    onCancel,
  };

  return {
    groupGeneration,
    onGenerateNode,
    /** Takes a waiting node out of the queue; nothing was sent for it. */
    removeQueued: queue.remove,
    dialogProps,
  };
}
