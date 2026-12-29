import { getEffectStatus } from '@/core/effects/client-api';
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
        statusLabels,
        translate: studioT,
      }),
    [statusLabels, studioT]
  );

  /** Runs this Canvas follows, or has already asked about. */
  const followedRunIdsRef = useRef<Set<string>>(new Set());

  const runGenerateDraft = useCallback(
    async (draftId: string, options?: GenerateDraftOptions) => {
      // Saving the draft comes first and takes a moment. A second click in that
      // time must not submit, and pay for, the same draft again.
      if (getGenerationActivity(draftId)) return false;
      const activity = beginGenerationActivity(draftId);
      hasGeneratedRef.current = true;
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
        onSubmitted: options?.onSubmitted,
        canSubmit: () =>
          !isUnmountedRef.current && (options?.canSubmit?.() ?? true),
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
      statusLabels,
      studioT,
      updateDraftCard,
    ]
  );

  const handleGenerateDraft = useCallback(
    (draftId: string) => {
      void runGenerateDraft(draftId);
    },
    [runGenerateDraft]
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
        !card.sourceGenerationId ||
        followedRunIdsRef.current.has(getRunId(card))
      ) {
        continue;
      }
      const isFailed = card.status === 'failed';
      if (!isFailed && !isRunningStatus(card.status)) continue;
      const draftCard = canvasCardsRef.current[card.sourceConfigCardId];
      if (!isCanvasDraftCard(draftCard)) continue;

      followedRunIdsRef.current.add(getRunId(card));
      if (isFailed) {
        void recoverFailedGeneration(card, draftCard.id);
        continue;
      }
      if (!isRunningStatus(draftCard.status)) {
        updateDraftCard(draftCard.id, { status: card.status, error: null });
      }
      void followGeneration(card, draftCard.id);
    }
  }, [
    canvasCardsRef,
    followGeneration,
    recoverFailedGeneration,
    updateDraftCard,
  ]);

  return {
    handleGenerateDraft,
    metadataMap,
    resumeInFlightGenerations,
    runGenerateDraft,
  };
}
