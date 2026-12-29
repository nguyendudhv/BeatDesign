import type { CanvasCard } from '@/core/beatcanvas/canvas-types';
import {
  createSubmitGate,
  getGenerationInputKey,
  listGenerationChain,
  planGroupGeneration,
  runGroupGeneration,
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

import { getGenerationActivity } from './generation-activity-store';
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

const describeSkipped = (
  t: ReturnType<typeof useTranslations>,
  skipped: GroupGenerationPlan['skipped']
) =>
  SKIP_REASONS.flatMap((reason) => {
    const count = skipped.filter((node) => node.reason === reason).length;
    return count > 0 ? [t(`generateGroupSkip_${reason}`, { count })] : [];
  });

/**
 * Submits every image and video node of a Canvas group after the user confirms
 * it. Nodes wait here, in this tab only, until it is their turn; a submitted
 * one is an ordinary generation from then on.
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
    options: {
      suppressSuccessToast: boolean;
      suppressResultFocus: boolean;
      onSubmitted: () => void;
      canSubmit: () => boolean;
    }
  ) => Promise<boolean>;
}) {
  const t = useTranslations('Organization');
  // A run outlives many renders, so it reads the newest values from here.
  const latestRef = useRef({ organization, blockersByCard, runGenerateDraft, t });
  latestRef.current = { organization, blockersByCard, runGenerateDraft, t };

  const [gate] = useState(() => createSubmitGate());
  // The ref decides, because a second click can come before the next render.
  const queuedIdsRef = useRef<ReadonlySet<string>>(new Set());
  const [queuedCardIds, setQueuedCardIds] = useState(queuedIdsRef.current);
  const setQueuedIds = useCallback((ids: ReadonlySet<string>) => {
    queuedIdsRef.current = ids;
    setQueuedCardIds(ids);
  }, []);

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
    return () => {
      isUnmountedRef.current = true;
    };
  }, []);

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
        { isQueued: (cardId) => queuedIdsRef.current.has(cardId) }
      ),
    [planCards]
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

  /**
   * For a node that waits for other nodes: asks to run them in order. Returns
   * false for any other node, which is then generated on its own.
   */
  const onGenerateChain = useCallback(
    (cardId: string) => {
      const cardIds = listGenerationChain(cardId, canvasCardsRef.current);
      if (cardIds.length < 2) return false;
      const replan = () =>
        planCards(cardIds, {
          isQueued: (id) => queuedIdsRef.current.has(id),
          requestedCardId: cardId,
        });
      const plan = replan();
      const { t } = latestRef.current;
      const nameOf = (id: string) => canvasCardsRef.current[id]?.name || id;
      if (!plan.runnable.some((node) => node.cardId === cardId)) {
        // Name the node in the way, not the ones only held up by it.
        const cause =
          plan.skipped.find((node) => node.reason !== 'missing_reference') ??
          plan.skipped[0];
        toast.warning(
          t('generateChainBlocked', { name: nameOf(cause?.cardId ?? cardId) }),
          { description: cause && describeSkipped(t, [cause]).join() }
        );
        return true;
      }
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
      return true;
    },
    [canvasCardsRef, planCards]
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
      setQueuedIds(
        new Set([
          ...queuedIdsRef.current,
          ...runnable.map(({ cardId }) => cardId),
        ])
      );
      const readInputKey = (cardId: string) =>
        getGenerationInputKey(cardId, canvasCardsRef.current);
      const confirmedKeys = new Map(
        runnable.map(({ cardId }) => [cardId, readInputKey(cardId)])
      );
      // A node can wait for minutes, and the user goes on editing meanwhile.
      const isAsConfirmed = (cardId: string) =>
        readInputKey(cardId) === confirmedKeys.get(cardId);
      // Settles every node by itself, so there is no rejection to handle.
      const result = await runGroupGeneration({
        runnable,
        gate,
        canStart: (cardId) =>
          isAsConfirmed(cardId) &&
          planCards([cardId], { requestedCardId }).runnable.length > 0,
        run: async (cardId, { onSubmitted }) => {
          let isWithdrawn = false;
          const succeeded = await latestRef.current.runGenerateDraft(cardId, {
            suppressSuccessToast: true,
            suppressResultFocus: true,
            onSubmitted,
            canSubmit: () => {
              isWithdrawn = !isAsConfirmed(cardId);
              return !isWithdrawn;
            },
          });
          if (isWithdrawn) return 'dropped';
          return succeeded ? 'succeeded' : 'failed';
        },
        shouldStop: () => isUnmountedRef.current,
        onDequeued: (cardId) => {
          const ids = new Set(queuedIdsRef.current);
          ids.delete(cardId);
          setQueuedIds(ids);
        },
      });
      if (isUnmountedRef.current) return;

      const { t } = latestRef.current;
      const isComplete =
        result.failed.length === 0 && result.dropped.length === 0;
      const title = t(
        requestedCardId ? 'generateChainDone' : 'generateGroupDone'
      );
      (isComplete ? toast.success : toast.warning)(title, {
        description: OUTCOMES.flatMap((outcome) => {
          const count = result[outcome].length;
          return count > 0
            ? [t(`generateGroupDone_${outcome}`, { count })]
            : [];
        }).join(' · '),
      });
    },
    [canvasCardsRef, gate, planCards, setQueuedIds]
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

  return { groupGeneration, onGenerateChain, dialogProps };
}
