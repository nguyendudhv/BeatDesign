import type { CanvasCard } from '@/core/beatcanvas/canvas-types';
import {
  createSubmitGate,
  getGenerationInputKey,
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
    groupId: string;
    cardIds: ReadonlySet<string>;
  } | null>(null);
  const [confirmation, setConfirmation] = useState({
    open: false,
    groupName: '',
    submitCount: 0,
    skippedCount: 0,
    skipReasons: [] as string[],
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
      isQueued?: (cardId: string) => boolean
    ) =>
      planGroupGeneration({
        cards: canvasCardsRef.current,
        memberCardIds,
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
        (cardId) => queuedIdsRef.current.has(cardId)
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
        groupId,
        cardIds: new Set(plan.runnable.map(({ cardId }) => cardId)),
      };
      setConfirmation({
        open: true,
        groupName: organization?.groups[groupId]?.name ?? '',
        submitCount: plan.runnable.length,
        skippedCount: plan.skipped.length,
        skipReasons: describeSkipped(t, plan.skipped),
      });
    },
    [notifyNothingToGenerate, planGroup]
  );

  const onCancel = useCallback(() => {
    pendingRef.current = null;
    // The text stays, so it does not change while the dialog fades out.
    setConfirmation((current) => ({ ...current, open: false }));
  }, []);

  const submitNodes = useCallback(
    async (runnable: GroupGenerationPlan['runnable']) => {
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
          isAsConfirmed(cardId) && planCards([cardId]).runnable.length > 0,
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
      (isComplete ? toast.success : toast.warning)(t('generateGroupDone'), {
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
    const plan = planGroup(pending.groupId);
    const runnable = plan.runnable.filter(({ cardId }) =>
      pending.cardIds.has(cardId)
    );
    if (runnable.length === 0) {
      notifyNothingToGenerate(plan);
      return;
    }
    void submitNodes(runnable);
  }, [notifyNothingToGenerate, onCancel, planGroup, submitNodes]);

  const groupGeneration = useMemo(
    () => ({ queuedCardIds, onGenerateGroup }),
    [onGenerateGroup, queuedCardIds]
  );
  const dialogProps: GroupGenerationDialogProps = {
    ...confirmation,
    onConfirm,
    onCancel,
  };

  return { groupGeneration, dialogProps };
}
