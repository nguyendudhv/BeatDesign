import {
  cancelEffect,
  findCanvasJob,
  getEffectStatus,
} from '@/core/effects/client-api';
import { localizeModelError } from '@/core/effects/localize-model-error';
import { useEffectMetadata } from '@/core/workspace-hooks/use-workspace-metadata';
import type { WorkspaceModelOption } from '@/core/effects/workspace-models';
import type {
  CanvasCard,
  CanvasDraftCard,
  CanvasOutputCard,
} from '@/core/beatcanvas/canvas-types';
import {
  isCanvasDraftCard,
  isCanvasOutputCard,
} from '@/core/beatcanvas/canvas-types';
import { resolveOutputMedia } from '@/core/effects/output-media';
import { isServerQueueRun } from '@/core/server-queue/run-id';
import { parseLocalProjectAssetUrl } from '@/core/projects/local-project-asset-url';
import {
  type GenerationStatusListener,
  GenerationStillRunningError,
  buildGenerationEffectInput,
  getJobStatusLabel,
  pollGenerationUntilComplete,
  runDraftGeneration,
} from '@/core/beatcanvas/generation-controller';
import { buildEffectMetadataMap } from '@/core/beatcanvas/studio/generation-runtime';
import type { MutableRefObject } from 'react';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';

import type { StudioTranslateFn } from './beatcanvas-types';
import {
  beginGenerationActivity,
  clearGenerationActivities,
  getGenerationActivity,
  hasQueuedGenerations,
} from './generation-activity-store';

type GenerateDraftOptions = {
  suppressSuccessToast?: boolean;
  suppressResultFocus?: boolean;
  batchIndex?: number;
  batchTotal?: number;
  /** Called once when the provider has accepted the job, before polling it. */
  onSubmitted?: () => void;
  /** Asked again right before the paid request; false sends nothing. */
  canSubmit?: () => boolean;
  /**
   * The provider had no free slot, so nothing was created: try again later,
   * unless the user cancelled while the request was on its way.
   */
  onAtCapacity?: (refusal: { isCancelled: boolean }) => void;
};

const isRunningStatus = (status: CanvasCard['status']) =>
  status === 'pending' || status === 'processing';

const getRunId = (outputCard: CanvasOutputCard) =>
  outputCard.generationRunId ?? outputCard.id;

export function useBeatCanvasGenerationRuntime({
  projectId,
  studioT,
  canvasCardsRef,
  imageModels,
  isCanvasReady = true,
  videoModels,
  createGenerationOutput,
  updateGenerationOutput,
  completeGenerationOutput,
  removeGenerationOutput,
  setErrorMessage,
  setStatusMessage,
  updateDraftCard,
  onGenerationComplete,
  beforeGenerate,
}: {
  projectId: string;
  studioT: StudioTranslateFn;
  canvasCardsRef: MutableRefObject<Record<string, CanvasCard>>;
  imageModels: WorkspaceModelOption[];
  isCanvasReady?: boolean;
  videoModels: WorkspaceModelOption[];
  createGenerationOutput: (params: {
    draftCard: CanvasDraftCard;
    name: string;
    suppressFocus?: boolean;
  }) => string | null;
  updateGenerationOutput: (
    outputCardId: string,
    patch: Partial<CanvasOutputCard>
  ) => void;
  completeGenerationOutput: (params: {
    outputCardId: string;
    draftCard: CanvasDraftCard;
    url?: string | null;
    resultText?: string | null;
    name: string;
    sourceGenerationId?: string | null;
    suppressFocus?: boolean;
  }) => string | null;
  setErrorMessage: (message: string | null) => void;
  setStatusMessage: (message: string) => void;
  updateDraftCard: (
    draftId: string,
    updater:
      | Partial<CanvasDraftCard>
      | ((current: CanvasDraftCard) => CanvasDraftCard)
  ) => void;
  onGenerationComplete?: () => void;
  beforeGenerate?: () => Promise<void>;
  /** Takes away an attempt for which the provider created nothing. */
  removeGenerationOutput: (outputCardId: string) => void;
}) {
  const statusLabels = useMemo(
    () => ({
      idle: studioT('status.labels.idle'),
      pending: studioT('status.labels.pending'),
      processing: studioT('status.labels.processing'),
      succeeded: studioT('status.labels.succeeded'),
      failed: studioT('status.labels.failed'),
    }),
    [studioT]
  );

  const runtimeMessages = useMemo(
    () => ({
      missingVideoUrl: studioT('messages.missingVideoUrl'),
      readVideoDurationFailed: studioT('messages.readVideoDurationFailed'),
      videoMetadataLoadFailed: studioT('messages.videoMetadataLoadFailed'),
    }),
    [studioT]
  );

  const modelIds = useMemo(() => {
    return [
      ...new Set([...imageModels, ...videoModels].map((item) => item.id)),
    ];
  }, [imageModels, videoModels]);
  const { data: effectMetadata } = useEffectMetadata(modelIds, {
    enabled: isCanvasReady,
  });
  const metadataMap = useMemo(
    () => buildEffectMetadataMap(effectMetadata ?? {}),
    [effectMetadata]
  );

  const buildEffectInput = useCallback(
    (
      draftCard: CanvasDraftCard,
      referenceUrlOverrides?: Record<string, string>
    ) =>
      buildGenerationEffectInput({
        draftCard,
        canvasCards: canvasCardsRef.current,
        referenceUrlOverrides,
        imageModels,
        videoModels,
        metadataMap,
        runtimeMessages,
        translate: studioT,
        notify: (message) => {
          toast(message);
        },
      }),
    [
      canvasCardsRef,
      imageModels,
      metadataMap,
      runtimeMessages,
      studioT,
      videoModels,
    ]
  );

  const saveCanvasRef = useRef(beforeGenerate);
  saveCanvasRef.current = beforeGenerate;
  /** Autosave ends with this Canvas, so a run that goes on saves its own cards. */
  const saveAfterLeaving = useCallback(async () => {
    try {
      await saveCanvasRef.current?.();
    } catch (error) {
      console.error('save generation after leaving Canvas failed:', error);
    }
  }, []);

  // Polling has no time limit, so it must end with this Canvas. The next one
  // resumes running jobs from the saved cards.
  const isUnmountedRef = useRef(false);
  const hasGeneratedRef = useRef(false);
  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      clearGenerationActivities();
      // The next Canvas must see what is running, or it offers those nodes again.
      if (hasGeneratedRef.current) void saveAfterLeaving();
    };
  }, [saveAfterLeaving]);

  const pollEffectUntilComplete = useCallback(
    ({
      wmTaskId,
      modelId,
      onStatus,
    }: {
      wmTaskId: string;
      modelId: string;
      onStatus?: GenerationStatusListener;
    }) =>
      pollGenerationUntilComplete({
        wmTaskId,
        modelId,
        onStatus,
        shouldStop: () => isUnmountedRef.current,
        // Queued nodes can only be sent once a running job has ended.
        pollWhileHidden: hasQueuedGenerations,
        statusLabels,
        translate: studioT,
      }),
    [statusLabels, studioT]
  );

  /** Runs this Canvas follows, or has already asked about. */
  const followedRunIdsRef = useRef<Set<string>>(new Set());
  /**
   * Runs without a job id that the server was asked about. They are not followed
   * yet: their id can still arrive with a late save.
   */
  const lookedUpRunIdsRef = useRef<Set<string>>(new Set());
  /** Nodes whose running job the user asked to cancel before its id arrived. */
  const cancelRequestedRef = useRef<Set<string>>(new Set());
  const cancelGenerationRef = useRef<(draftId: string) => Promise<void>>(
    async () => {}
  );

  const runGenerateDraft = useCallback(
    async (draftId: string, options?: GenerateDraftOptions) => {
      // Saving the draft comes first and takes a moment. A second click in that
      // time must not submit, and pay for, the same draft again.
      if (getGenerationActivity(draftId)) return false;
      const activity = beginGenerationActivity(draftId);
      hasGeneratedRef.current = true;
      cancelRequestedRef.current.delete(draftId);
      const completed = await runDraftGeneration({
        beforeGenerate,
        draftId,
        projectId,
        getCurrentCard: (nextDraftId) => canvasCardsRef.current[nextDraftId],
        buildEffectInput: async (draftCard) => {
          const result = await buildEffectInput(draftCard);
          if (draftCard.workflowTemplateId) {
            result.input.wmWorkflowTemplateId = draftCard.workflowTemplateId;
          }
          if (options?.batchIndex && options.batchTotal) {
            result.input.wmBatchIndex = options.batchIndex;
            result.input.wmBatchTotal = options.batchTotal;
          }
          return result;
        },
        updateDraftCard,
        createGenerationOutput: (params) => {
          const outputCardId = createGenerationOutput(params);
          const outputCard = outputCardId
            ? canvasCardsRef.current[outputCardId]
            : null;
          // This run is followed here already, so a restore must not resume it.
          if (isCanvasOutputCard(outputCard)) {
            followedRunIdsRef.current.add(getRunId(outputCard));
          }
          return outputCardId;
        },
        updateGenerationOutput,
        completeGenerationOutput,
        suppressResultFocus: options?.suppressResultFocus,
        setStatusMessage,
        setErrorMessage,
        getStatusLabel: (status) => getJobStatusLabel(status, statusLabels),
        translate: studioT,
        notifySuccess: (message) => {
          if (options?.suppressSuccessToast) {
            return;
          }

          toast.success(message);
        },
        notifyError: (message) => {
          toast.error(message);
        },
        pollEffectUntilCompleteImpl: pollEffectUntilComplete,
        onProgress: activity.setProgress,
        onSubmitted: () => {
          options?.onSubmitted?.();
          if (cancelRequestedRef.current.has(draftId)) {
            void cancelGenerationRef.current(draftId);
          }
        },
        canSubmit: () =>
          !isUnmountedRef.current &&
          !cancelRequestedRef.current.has(draftId) &&
          (options?.canSubmit?.() ?? true),
        onAtCapacity:
          options?.onAtCapacity &&
          ((outputCardId) => {
            // After leaving Canvas nobody sends it again, so its card has to
            // keep saying why it was not generated.
            if (isUnmountedRef.current) return false;
            removeGenerationOutput(outputCardId);
            options.onAtCapacity?.({
              isCancelled: cancelRequestedRef.current.has(draftId),
            });
            return true;
          }),
      }).finally(activity.end);
      if (isUnmountedRef.current) await saveAfterLeaving();
      onGenerationComplete?.();
      return completed;
    },
    [
      beforeGenerate,
      buildEffectInput,
      canvasCardsRef,
      onGenerationComplete,
      pollEffectUntilComplete,
      projectId,
      saveAfterLeaving,
      createGenerationOutput,
      updateGenerationOutput,
      completeGenerationOutput,
      removeGenerationOutput,
      statusLabels,
      studioT,
      updateDraftCard,
    ]
  );

  /** Follows a submitted job to its end and puts the result on its card. */
  const followGeneration = useCallback(
    async (outputCard: CanvasOutputCard, draftId: string) => {
      const wmTaskId = outputCard.sourceGenerationId as string;
      const listOtherAttempts = () =>
        Object.values(canvasCardsRef.current).filter(
          (card): card is CanvasOutputCard =>
            isCanvasOutputCard(card) &&
            card.sourceConfigCardId === draftId &&
            card.id !== outputCard.id
        );
      // The draft shows its newest attempt, which may be a different one.
      const isDraftFree = () =>
        !listOtherAttempts().some((card) => isRunningStatus(card.status));
      const isNewestAttempt = () =>
        listOtherAttempts().every(
          (card) =>
            card.generationSnapshot.capturedAt <=
            outputCard.generationSnapshot.capturedAt
        );
      const patchDraft = (patch: Partial<CanvasDraftCard>) => {
        if (
          isCanvasDraftCard(canvasCardsRef.current[draftId]) &&
          isDraftFree()
        ) {
          updateDraftCard(draftId, patch);
        }
      };

      const activity = isDraftFree() ? beginGenerationActivity(draftId) : null;
      try {
        const output = await pollEffectUntilComplete({
          wmTaskId,
          modelId: outputCard.generationSnapshot.modelId,
          onStatus: (status, message, progress) => {
            activity?.setProgress(progress);
            updateGenerationOutput(outputCard.id, { status, error: null });
            patchDraft({ status });
            setStatusMessage(message);
          },
        });

        const { resultUrl } = resolveOutputMedia(output);
        if (!resultUrl) {
          throw new Error(studioT('messages.generationFailed'));
        }
        const latestDraft = canvasCardsRef.current[draftId];
        if (!isCanvasDraftCard(latestDraft)) return;

        if (isNewestAttempt()) {
          completeGenerationOutput({
            outputCardId: outputCard.id,
            draftCard: latestDraft,
            url: resultUrl,
            name: outputCard.name,
            sourceGenerationId: wmTaskId,
            suppressFocus: true,
          });
        } else {
          // The user has moved on: add it as a take and keep their selection.
          updateGenerationOutput(outputCard.id, {
            status: 'succeeded',
            error: null,
            url: resultUrl,
            assetId: parseLocalProjectAssetUrl(resultUrl)?.assetId ?? null,
          });
        }
        patchDraft({ status: 'idle', error: null });
        onGenerationComplete?.();
      } catch (error) {
        if (error instanceof GenerationStillRunningError) return;
        updateGenerationOutput(outputCard.id, {
          status: 'failed',
          error:
            error instanceof Error
              ? localizeModelError(error.message, studioT)
              : studioT('messages.generationFailed'),
        });
        patchDraft({ status: 'idle', error: null });
      } finally {
        activity?.end();
      }
    },
    [
      canvasCardsRef,
      completeGenerationOutput,
      onGenerationComplete,
      pollEffectUntilComplete,
      setStatusMessage,
      studioT,
      updateDraftCard,
      updateGenerationOutput,
    ]
  );

  /**
   * A card can be marked failed by a problem in this browser while its paid job
   * goes on. Asks once whether the job has a result after all; without a clear
   * yes the card keeps its state and its error.
   */
  const recoverFailedGeneration = useCallback(
    async (outputCard: CanvasOutputCard, draftId: string) => {
      const response = await getEffectStatus({
        wmTaskId: outputCard.sourceGenerationId as string,
      }).catch(() => null);
      const status = response?.ok ? response.data.status : null;
      if (isUnmountedRef.current || !status || status === 'failed') return;
      await followGeneration(outputCard, draftId);
    },
    [followGeneration]
  );

  const listAttempts = useCallback(
    (draftId: string) =>
      Object.values(canvasCardsRef.current)
        .filter(
          (card): card is CanvasOutputCard =>
            isCanvasOutputCard(card) && card.sourceConfigCardId === draftId
        )
        .sort((left, right) =>
          left.generationSnapshot.capturedAt.localeCompare(
            right.generationSnapshot.capturedAt
          )
        ),
    [canvasCardsRef]
  );

  /**
   * The id of the job behind an attempt. A Canvas that closed before saving it
   * asks the server, which records every job before the provider is called.
   */
  const resolveJobId = useCallback(
    async (outputCard: CanvasOutputCard) => {
      if (outputCard.sourceGenerationId) return outputCard.sourceGenerationId;
      const { capturedAt } = outputCard.generationSnapshot;
      const response = await findCanvasJob({
        projectId,
        sourceCardId: outputCard.sourceConfigCardId,
        since: capturedAt,
        until: listAttempts(outputCard.sourceConfigCardId)
          .map((card) => card.generationSnapshot.capturedAt)
          .find((startedAt) => startedAt > capturedAt),
      });
      if (!response.ok) {
        throw new Error(studioT('messages.statusRequestFailed'));
      }
      return response.data.job?.wmTaskId ?? null;
    },
    [listAttempts, projectId, studioT]
  );

  const followRunningGeneration = useCallback(
    (outputCard: CanvasOutputCard, draftCard: CanvasDraftCard) => {
      if (!isRunningStatus(draftCard.status)) {
        updateDraftCard(draftCard.id, {
          status: outputCard.status,
          error: null,
        });
      }
      void followGeneration(outputCard, draftCard.id);
    },
    [followGeneration, updateDraftCard]
  );

  /**
   * Gives a running attempt without a job id the job it paid for. Nothing is
   * submitted, and an attempt without a recorded job is left as it is.
   */
  const relinkGeneration = useCallback(
    async (outputCardId: string) => {
      const before = canvasCardsRef.current[outputCardId];
      if (!isCanvasOutputCard(before)) return;
      const wmTaskId = await resolveJobId(before).catch(() => null);
      const card = canvasCardsRef.current[outputCardId];
      if (
        isUnmountedRef.current ||
        !wmTaskId ||
        !isCanvasOutputCard(card) ||
        !isRunningStatus(card.status) ||
        card.sourceGenerationId ||
        followedRunIdsRef.current.has(getRunId(card))
      ) {
        return;
      }
      const draftCard = canvasCardsRef.current[card.sourceConfigCardId];
      if (!isCanvasDraftCard(draftCard)) return;
      followedRunIdsRef.current.add(getRunId(card));
      updateGenerationOutput(card.id, { sourceGenerationId: wmTaskId });
      followRunningGeneration(
        { ...card, sourceGenerationId: wmTaskId },
        draftCard
      );
    },
    [
      canvasCardsRef,
      followRunningGeneration,
      resolveJobId,
      updateGenerationOutput,
    ]
  );

  /**
   * Stops the running job of a node. The provider keeps the charge. A node that
   * nothing follows any more, such as a stuck one, is closed here as well.
   */
  const cancelGeneration = useCallback(
    async (draftId: string) => {
      // A run or a follow in this Canvas ends the cards itself.
      const isFollowed = getGenerationActivity(draftId) !== null;
      if (isFollowed) {
        cancelRequestedRef.current.add(draftId);
        // The answer only shows at the next status check.
        toast(studioT('messages.cancellingGeneration'));
      }
      const closeAttempt = (outputCardId: string, error: string) => {
        updateGenerationOutput(outputCardId, { status: 'failed', error });
        updateDraftCard(draftId, { status: 'idle', error: null });
      };
      const running = listAttempts(draftId).filter((card) =>
        isRunningStatus(card.status)
      );

      try {
        for (const card of running) {
          // Not sent yet, or its id is on the way: `canSubmit` or
          // `onSubmitted` of that run finishes the cancel.
          if (isFollowed && !card.sourceGenerationId) continue;
          // The server is sending it; closing it now would hide a paid job.
          if (
            !card.sourceGenerationId &&
            isServerQueueRun(card.generationRunId)
          ) {
            toast(studioT('messages.generationBeingSent'));
            continue;
          }
          const wmTaskId = await resolveJobId(card);
          if (!wmTaskId) {
            closeAttempt(card.id, studioT('messages.generationCancelledNoJob'));
            continue;
          }
          if (!card.sourceGenerationId) {
            updateGenerationOutput(card.id, { sourceGenerationId: wmTaskId });
          }
          const response = await cancelEffect({ projectId, wmTaskId });
          const status = response.ok ? response.data.status : null;
          if (status === 'failed') {
            if (!isFollowed) {
              closeAttempt(
                card.id,
                localizeModelError(
                  response.data.error ?? studioT('messages.generationFailed'),
                  studioT
                )
              );
            }
          } else if (status === 'succeeded') {
            // It finished first: keep the result.
            if (!isFollowed) {
              void followGeneration(
                { ...card, sourceGenerationId: wmTaskId },
                draftId
              );
            }
          } else {
            throw new Error(
              response.data.error || studioT('messages.cancelFailed')
            );
          }
        }
        // A node can be left busy without any attempt to cancel.
        const draftCard = canvasCardsRef.current[draftId];
        if (
          !isFollowed &&
          !running.length &&
          isCanvasDraftCard(draftCard) &&
          isRunningStatus(draftCard.status)
        ) {
          updateDraftCard(draftId, { status: 'idle', error: null });
        }
      } catch (error) {
        cancelRequestedRef.current.delete(draftId);
        toast.error(
          error instanceof Error
            ? error.message
            : studioT('messages.cancelFailed')
        );
      }
    },
    [
      canvasCardsRef,
      followGeneration,
      listAttempts,
      projectId,
      resolveJobId,
      studioT,
      updateDraftCard,
      updateGenerationOutput,
    ]
  );
  cancelGenerationRef.current = cancelGeneration;

  /**
   * Picks up the submitted jobs of the saved cards: running ones are followed
   * again, and failed ones are checked for a result this Canvas has missed.
   */
  const resumeInFlightGenerations = useCallback(() => {
    // A late save can restore a merged document here; another Canvas follows it.
    if (isUnmountedRef.current) return;
    for (const card of Object.values(canvasCardsRef.current)) {
      if (
        !isCanvasOutputCard(card) ||
        followedRunIdsRef.current.has(getRunId(card))
      ) {
        continue;
      }
      const isFailed = card.status === 'failed';
      if (!isFailed && !isRunningStatus(card.status)) continue;
      // The server follows its own queue jobs and is the one writer of them.
      if (!isFailed && isServerQueueRun(card.generationRunId)) continue;
      const draftCard = canvasCardsRef.current[card.sourceConfigCardId];
      if (!isCanvasDraftCard(draftCard)) continue;

      if (!card.sourceGenerationId) {
        if (!isFailed && !lookedUpRunIdsRef.current.has(getRunId(card))) {
          lookedUpRunIdsRef.current.add(getRunId(card));
          void relinkGeneration(card.id);
        }
        continue;
      }
      followedRunIdsRef.current.add(getRunId(card));
      if (isFailed) void recoverFailedGeneration(card, draftCard.id);
      else followRunningGeneration(card, draftCard);
    }
  }, [
    canvasCardsRef,
    followRunningGeneration,
    recoverFailedGeneration,
    relinkGeneration,
  ]);

  return {
    cancelGeneration,
    metadataMap,
    resumeInFlightGenerations,
    runGenerateDraft,
  };
}
