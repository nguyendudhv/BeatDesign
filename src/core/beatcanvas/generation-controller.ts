import {
  type EffectClientStatus,
  type EffectMetadata,
  generateEffect as defaultGenerateEffect,
  precheckEffect as defaultPrecheckEffect,
  resolveWmTaskId,
} from '@/core/effects/client-api';
import { getWorkspaceEffectReferenceInputDefaults } from '@/core/effects/effect-registry';
import { readGenerationProgress } from '@/core/effects/generation-progress';
import { localizeModelError } from '@/core/effects/localize-model-error';
import { resolveOutputMedia } from '@/core/effects/output-media';
import { UNCONFIRMED_SUBMIT_MESSAGE } from '@/core/effects/unconfirmed-submit';
import { waitForGenerationResult } from '@/core/effects/wait-for-generation';
import { buildDraftModelParameters } from '@/core/effects/model-parameters';
import {
  getGenerationPromptConstraints,
  validateGenerationPrompt,
} from '@/core/effects/validation';
import {
  findWorkspaceModelOption,
  type WorkspaceModelOption,
} from '@/core/effects/workspace-models';
import {
  buildAssetFirstReferencesFromCanvasCards,
  GENERATION_REQUEST_VERSION,
  normalizeAssetFirstGenerationRequest,
} from '@/core/commands/generation-contract';
import {
  type CanvasCard,
  type CanvasCardMediaType,
  type CanvasCardStatus,
  type CanvasDraftCard,
  type CanvasOutputCard,
  isCanvasAnalysisCard,
  isCanvasDraftCard,
} from '@/core/beatcanvas/canvas-types';
import {
  type WorkflowReferenceCard,
  resolveReferencePayload,
} from '@/core/beatcanvas/canvas-workflows';
import { isDraftBusyStatus } from '@/core/beatcanvas/composer';
import { isLocalWorkspaceMediaUrl } from '@/core/beatcanvas/local-references';
import { resolveCanvasTextReferences } from './text-nodes';

export type StudioJobStatus = CanvasCardStatus;

export type RuntimeMessages = {
  missingVideoUrl: string;
  readVideoDurationFailed: string;
  videoMetadataLoadFailed: string;
};

type TranslateFn = (
  key: string,
  values?: Record<string, string | number>
) => string;

type GenerationFailureStage =
  | 'precheck'
  | 'request'
  | 'provider'
  | 'polling'
  | 'output'
  | 'storage';

class GenerationFailure extends Error {
  stage: GenerationFailureStage;

  constructor(stage: GenerationFailureStage, message: string) {
    super(message);
    this.name = 'GenerationFailure';
    this.stage = stage;
  }
}

const getGenerationFailureStageLabel = (
  stage: GenerationFailureStage,
  translate: TranslateFn
) => {
  const label = translate(`messages.generationFailureStages.${stage}`);

  return label === `messages.generationFailureStages.${stage}` ? stage : label;
};

const formatGenerationFailure = ({
  error,
  fallbackStage,
  translate,
}: {
  error: unknown;
  fallbackStage: GenerationFailureStage;
  translate: TranslateFn;
}) => {
  const stage =
    error instanceof GenerationFailure ? error.stage : fallbackStage;
  const message =
    error instanceof Error
      ? localizeModelError(error.message, translate)
      : translate('messages.generationFailed');

  return `${getGenerationFailureStageLabel(stage, translate)}：${message}`;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const hasInputSchemaField = (schema: unknown, field: string) =>
  isRecord(schema) && Object.prototype.hasOwnProperty.call(schema, field);

export const getJobStatusLabel = (
  status: StudioJobStatus,
  labels: Record<StudioJobStatus, string>
) => labels[status] ?? labels.idle;

export const loadVideoDurationSeconds = (
  url: string,
  messages: RuntimeMessages
) =>
  new Promise<number>((resolve, reject) => {
    if (!url) {
      reject(new Error(messages.missingVideoUrl));
      return;
    }

    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;

    const cleanup = () => {
      video.removeAttribute('src');
      video.load();
    };

    video.onloadedmetadata = () => {
      const durationSeconds = video.duration;
      cleanup();
      if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
        reject(new Error(messages.readVideoDurationFailed));
        return;
      }
      resolve(durationSeconds);
    };

    video.onerror = () => {
      cleanup();
      reject(new Error(messages.videoMetadataLoadFailed));
    };

    video.src = url;
  });

export const toWorkflowReferenceCard = (
  card: CanvasCard
): WorkflowReferenceCard => {
  if (card.type !== 'image' && card.type !== 'video') {
    throw new Error('Only image and video cards can be generation references');
  }
  return {
    id: card.id,
    name: card.name,
    type: card.type,
    url: card.url ?? '',
    role: 'asset',
  };
};

/**
 * Returns null for a model id that is no longer offered, so a saved generation
 * card is never switched to another model without the user choosing it.
 * The first available model is only used when no id is given.
 */
export const getSelectableModel = (
  models: WorkspaceModelOption[],
  modelId: string | null | undefined
) =>
  modelId
    ? findWorkspaceModelOption(models, modelId)
    : (models.find((model) => model.available !== false) ?? null);

type BuildGenerationEffectInputParams = {
  draftCard: CanvasDraftCard;
  canvasCards: Record<string, CanvasCard>;
  referenceUrlOverrides?: Record<string, string>;
  imageModels: WorkspaceModelOption[];
  videoModels: WorkspaceModelOption[];
  metadataMap: Record<string, EffectMetadata>;
  runtimeMessages: RuntimeMessages;
  translate: TranslateFn;
  notify?: (message: string) => void;
  loadVideoDurationSecondsImpl?: typeof loadVideoDurationSeconds;
};

export const buildGenerationEffectInput = async ({
  draftCard,
  canvasCards,
  referenceUrlOverrides = {},
  imageModels,
  videoModels,
  metadataMap,
  runtimeMessages,
  translate,
  notify,
  loadVideoDurationSecondsImpl = loadVideoDurationSeconds,
}: BuildGenerationEffectInputParams) => {
  if (isCanvasAnalysisCard(draftCard)) {
    throw new Error(translate('messages.analysisUnavailable'));
  }

  const { resolvedPrompt } = resolveCanvasTextReferences({
    cards: canvasCards,
    referenceCardIds: draftCard.referenceCardIds,
    prompt: draftCard.prompt,
  });

  const models = draftCard.type === 'image' ? imageModels : videoModels;
  const model = getSelectableModel(models, draftCard.modelId);
  if (!model) {
    throw new Error(
      translate(
        draftCard.modelId
          ? 'messages.retiredModel'
          : 'messages.noAvailableModel'
      )
    );
  }

  const metadata = metadataMap[model.id];
  if (!metadata) {
    throw new Error(translate('messages.metadataLoading'));
  }

  const promptValidation = validateGenerationPrompt(
    resolvedPrompt,
    getGenerationPromptConstraints({ modelId: model.id })
  );
  if (!promptValidation.ok) {
    throw new Error(
      promptValidation.code === 'PROMPT_TOO_LONG'
        ? translate('messages.promptTooLong', {
            maxChars: promptValidation.maxChars,
          })
        : translate('messages.promptRequired')
    );
  }

  const pendingPlannedReferences = draftCard.referenceCardIds
    .map((cardId) => canvasCards[cardId])
    .filter(
      (card): card is CanvasDraftCard => isCanvasDraftCard(card) && !card.url
    );
  if (
    pendingPlannedReferences.some(
      (referenceCard) => referenceCard.type === 'image'
    )
  ) {
    throw new Error(translate('messages.imageReferencesPending'));
  }
  // Only cards with a file are sent, so an unfinished video node would be left
  // out without a word and the result paid for without it.
  if (
    pendingPlannedReferences.some(
      (referenceCard) => referenceCard.type === 'video'
    )
  ) {
    throw new Error(translate('messages.videoReferencesPending'));
  }

  const mediaReferences = draftCard.referenceCardIds.flatMap((cardId) => {
    const card = canvasCards[cardId];
    return card?.url && (card.type === 'image' || card.type === 'video')
      ? [{ ...card, url: card.url }]
      : [];
  });
  const videoReference = mediaReferences.find((card) => card.type === 'video');
  if (
    model.requiresImageInput &&
    model.requiresVideoInput &&
    (mediaReferences.length !== 2 ||
      !videoReference ||
      !mediaReferences.some((card) => card.type === 'image'))
  ) {
    throw new Error(
      translate('messages.motionControlReferences', { model: model.name })
    );
  }

  const referenceCards = mediaReferences.flatMap((card) => {
    const providerUrl = referenceUrlOverrides[card.id] ?? card.url;
    if (isLocalWorkspaceMediaUrl(providerUrl)) return [];
    return [
      {
        ...toWorkflowReferenceCard(card),
        url: providerUrl,
      },
    ];
  });

  const referencePayload = resolveReferencePayload({
    cards: referenceCards,
    taskType: draftCard.type,
  });

  const input: Record<string, unknown> = {
    prompt: promptValidation.trimmedPrompt,
    ...buildDraftModelParameters(
      { ...draftCard, modelId: model.id },
      metadata.inputSchema
    ),
  };
  const primaryReferenceType: CanvasCardMediaType | null = videoReference
    ? 'video'
    : referencePayload.imageUrls.length > 0
      ? 'image'
      : null;

  if (draftCard.type === 'image') {
    if (referencePayload.imageUrls.length > 0) {
      input.image_urls = referencePayload.imageUrls;
    }
    if (referencePayload.videoUrls.length > 0) {
      notify?.(translate('messages.imageModelOnlySupportsImageReference'));
    }

    return {
      modelId: model.id,
      input,
      model,
    };
  }

  if (referencePayload.imageUrls.length > 0) {
    input.image_urls = referencePayload.imageUrls;
  }

  if (videoReference) {
    if (!hasInputSchemaField(metadata.inputSchema, 'video_urls')) {
      throw new Error(translate('messages.videoContinuationUnsupported'));
    }

    if (referencePayload.videoUrls.length > 0) {
      input.video_urls = referencePayload.videoUrls;
    }

    if (
      hasInputSchemaField(metadata.inputSchema, 'sourceVideoDurationSeconds')
    ) {
      input.sourceVideoDurationSeconds = await loadVideoDurationSecondsImpl(
        videoReference.url,
        runtimeMessages
      );
    }
  }

  const referenceInputDefaults = getWorkspaceEffectReferenceInputDefaults({
    modelId: model.id,
    referenceType: primaryReferenceType,
  });
  if (referenceInputDefaults) {
    if (hasInputSchemaField(metadata.inputSchema, 'characterOrientation')) {
      input.characterOrientation =
        draftCard.characterOrientation ??
        referenceInputDefaults.characterOrientation;
    }
    if (hasInputSchemaField(metadata.inputSchema, 'backgroundSource')) {
      input.backgroundSource =
        draftCard.backgroundSource ?? referenceInputDefaults.backgroundSource;
    }
  }

  return {
    modelId: model.id,
    input,
    model,
  };
};

export type GenerationStatusListener = (
  status: StudioJobStatus,
  message: string,
  progress: number | null
) => void;

type PollGenerationUntilCompleteParams = Omit<
  Parameters<typeof waitForGenerationResult>[0],
  'onStatus'
> & {
  modelId: string;
  statusLabels: Record<StudioJobStatus, string>;
  translate: TranslateFn;
  onStatus?: GenerationStatusListener;
};

/**
 * Raised when polling ends while the job is still running. The cards must keep
 * their running state, so the job can be resumed when Canvas opens again.
 */
export class GenerationStillRunningError extends Error {
  constructor() {
    super('The generation is still running.');
    this.name = 'GenerationStillRunningError';
  }
}

/** Raised when `canSubmit` refuses a generation that has not been sent yet. */
class GenerationNotSentError extends Error {
  constructor() {
    super('The generation was not sent.');
    this.name = 'GenerationNotSentError';
  }
}

export const pollGenerationUntilComplete = async ({
  statusLabels,
  translate,
  onStatus,
  ...waitOptions
}: PollGenerationUntilCompleteParams) => {
  const result = await waitForGenerationResult({
    ...waitOptions,
    onStatus: (status, progress) =>
      onStatus?.(status, getJobStatusLabel(status, statusLabels), progress),
  });

  switch (result.outcome) {
    case 'succeeded':
      return result.output;
    case 'stopped':
      throw new GenerationStillRunningError();
    case 'failed':
      throw new GenerationFailure(
        'provider',
        result.error || translate('messages.generationFailed')
      );
    case 'unreadable':
      throw new GenerationFailure(
        'polling',
        result.error || translate('messages.statusRequestFailed')
      );
  }
};

type BuildGenerationEffectInputResult = Awaited<
  ReturnType<typeof buildGenerationEffectInput>
>;

type RunDraftGenerationParams = {
  draftId: string;
  projectId?: string;
  getCurrentCard: (draftId: string) => CanvasCard | null | undefined;
  buildEffectInput: (
    draftCard: CanvasDraftCard,
    referenceUrlOverrides?: Record<string, string>
  ) => Promise<BuildGenerationEffectInputResult>;
  updateDraftCard: (draftId: string, patch: Partial<CanvasDraftCard>) => void;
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
  suppressResultFocus?: boolean;
  beforeGenerate?: () => Promise<void>;
  setStatusMessage: (message: string) => void;
  setErrorMessage: (message: string | null) => void;
  getStatusLabel: (status: StudioJobStatus) => string;
  translate: TranslateFn;
  notifySuccess: (message: string) => void;
  notifyError: (message: string) => void;
  precheckEffectImpl?: typeof defaultPrecheckEffect;
  generateEffectImpl?: typeof defaultGenerateEffect;
  pollEffectUntilCompleteImpl: (params: {
    wmTaskId: string;
    modelId: string;
    onStatus?: GenerationStatusListener;
  }) => Promise<unknown>;
  /** Receives what the provider reports; the cards themselves never store it. */
  onProgress?: (progress: number | null) => void;
  /** Called once when the provider has accepted the job, before polling it. */
  onSubmitted?: () => void;
  /**
   * Asked again right before the paid request. False sends nothing and leaves
   * the card ready to generate.
   */
  canSubmit?: () => boolean;
  /**
   * Called instead of failing the card when the provider had no free slot. The
   * card is left ready to generate, and the caller removes the empty attempt.
   */
  onAtCapacity?: (outputCardId: string) => boolean | void;
};

export const runDraftGeneration = async ({
  draftId,
  projectId,
  getCurrentCard,
  buildEffectInput,
  updateDraftCard,
  createGenerationOutput,
  updateGenerationOutput,
  completeGenerationOutput,
  suppressResultFocus = false,
  beforeGenerate,
  setStatusMessage,
  setErrorMessage,
  getStatusLabel,
  translate,
  notifySuccess,
  notifyError,
  precheckEffectImpl = defaultPrecheckEffect,
  generateEffectImpl = defaultGenerateEffect,
  pollEffectUntilCompleteImpl,
  onProgress,
  onSubmitted,
  canSubmit = () => true,
  onAtCapacity,
}: RunDraftGenerationParams) => {
  let currentCard = getCurrentCard(draftId);
  if (
    !isCanvasDraftCard(currentCard) ||
    isDraftBusyStatus(currentCard.status)
  ) {
    return false;
  }

  let outputCardId: string | null = null;

  try {
    await beforeGenerate?.();
    currentCard = getCurrentCard(draftId);
    if (
      !isCanvasDraftCard(currentCard) ||
      isDraftBusyStatus(currentCard.status)
    )
      return false;
    const initialRequest = await buildEffectInput(currentCard);
    if (!canSubmit()) throw new GenerationNotSentError();
    const { modelId, model } = initialRequest;
    const input = initialRequest.input;
    const outputName = `${model.name} result`;
    outputCardId = createGenerationOutput({
      draftCard: currentCard,
      name: outputName,
      suppressFocus: suppressResultFocus,
    });
    if (!outputCardId) {
      throw new GenerationFailure(
        'storage',
        translate('messages.generationFailed')
      );
    }
    updateDraftCard(draftId, {
      status: 'pending',
      error: null,
    });
    updateGenerationOutput(outputCardId, {
      status: 'pending',
      error: null,
    });
    setErrorMessage(null);
    setStatusMessage(translate('messages.validatingRequest'));

    const submittedCard = currentCard;
    const generation =
      projectId && isCanvasDraftCard(submittedCard)
        ? normalizeAssetFirstGenerationRequest({
            version: GENERATION_REQUEST_VERSION,
            projectId,
            sourceSurface: 'canvas',
            sourceCardId: submittedCard.id,
            mode: submittedCard.type,
            modelId: model.id,
            prompt: submittedCard.prompt,
            textReferences: resolveCanvasTextReferences({
              cards: Object.fromEntries(
                submittedCard.referenceCardIds.map((id) => [
                  id,
                  getCurrentCard(id) ?? undefined,
                ])
              ),
              referenceCardIds: submittedCard.referenceCardIds,
              prompt: submittedCard.prompt,
            }).textReferences,
            references: buildAssetFirstReferencesFromCanvasCards({
              cards: Object.fromEntries(
                submittedCard.referenceCardIds.flatMap((cardId) => {
                  const card = getCurrentCard(cardId);
                  return card ? [[cardId, card]] : [];
                })
              ),
              referenceCardIds: submittedCard.referenceCardIds,
            }),
            parameters: Object.fromEntries(
              Object.entries(input).filter(
                ([key]) =>
                  ![
                    'prompt',
                    'image_url',
                    'image_urls',
                    'video_url',
                    'video_urls',
                    'audio_url',
                    'audio_urls',
                    'first_frame',
                    'last_frame',
                  ].includes(key)
              )
            ),
          })
        : undefined;

    const precheckResponse = await precheckEffectImpl({
      generation,
      modelId,
      input,
      projectId,
    });
    if (!precheckResponse.ok) {
      // Nothing was sent; a queued node tries again, as for a full account.
      if (
        precheckResponse.data.refusal === 'at_capacity' &&
        onAtCapacity &&
        onAtCapacity(outputCardId) !== false
      ) {
        updateDraftCard(draftId, { status: 'idle', error: null });
        return false;
      }
      throw new GenerationFailure(
        'precheck',
        precheckResponse.data.error ||
          translate('messages.requestValidationFailed')
      );
    }
    const generationIntentToken = precheckResponse.data.uploadIntentToken;
    if (!generationIntentToken) {
      throw new GenerationFailure(
        'precheck',
        translate('messages.requestValidationFailed')
      );
    }

    // Nothing may wait between this check and the request.
    if (!canSubmit()) throw new GenerationNotSentError();
    updateDraftCard(draftId, {
      status: 'processing',
    });
    updateGenerationOutput(outputCardId, {
      status: 'processing',
    });
    setStatusMessage(translate('messages.submittingRequest'));

    const response = await generateEffectImpl({
      modelId,
      input,
      projectId,
      generationIntentToken,
      generation,
    }).catch(() => null);
    // A reload or a lost connection ends the request here, not on the server:
    // it may have created the job. Every answer it completes has a status.
    if (!response || (response.ok && !response.data.status)) {
      throw new GenerationFailure('request', UNCONFIRMED_SUBMIT_MESSAGE);
    }
    if (!response.ok) {
      throw new GenerationFailure(
        'request',
        response.data.error || translate('messages.generationRequestFailed')
      );
    }

    // `false` means nobody can send it again, so it fails like any refusal.
    if (
      response.data.refusal === 'at_capacity' &&
      onAtCapacity &&
      onAtCapacity(outputCardId) !== false
    ) {
      updateDraftCard(draftId, { status: 'idle', error: null });
      return false;
    }

    let output = response.data.output;
    const initialStatus = (response.data.status ??
      'processing') as EffectClientStatus;
    updateDraftCard(draftId, {
      status: initialStatus === 'succeeded' ? 'processing' : initialStatus,
    });
    updateGenerationOutput(outputCardId, {
      status: initialStatus === 'succeeded' ? 'processing' : initialStatus,
    });
    setStatusMessage(getStatusLabel(initialStatus));
    onProgress?.(readGenerationProgress(output));

    if (initialStatus === 'failed') {
      throw new GenerationFailure(
        'provider',
        response.data.error || translate('messages.generationFailed')
      );
    }

    const wmTaskId = resolveWmTaskId({
      wmTaskId: response.data.wmTaskId,
      output: response.data.output,
    });

    // Persist the task id before polling so an in-flight generation can be
    // resumed from the saved snapshot after a page reload.
    if (wmTaskId) {
      updateGenerationOutput(outputCardId, {
        sourceGenerationId: wmTaskId,
      });
    }
    onSubmitted?.();

    if (
      wmTaskId &&
      (initialStatus === 'pending' || initialStatus === 'processing')
    ) {
      try {
        output = await pollEffectUntilCompleteImpl({
          wmTaskId,
          modelId,
          onStatus: (status, message, progress) => {
            onProgress?.(progress);
            updateDraftCard(draftId, {
              status,
            });
            if (outputCardId) {
              updateGenerationOutput(outputCardId, {
                status,
              });
            }
            setStatusMessage(message);
          },
        });
      } catch (error) {
        if (
          error instanceof GenerationFailure ||
          error instanceof GenerationStillRunningError
        ) {
          throw error;
        }

        throw new GenerationFailure(
          'polling',
          error instanceof Error
            ? error.message
            : translate('messages.generationFailed')
        );
      }
    }

    const { resultUrl } = resolveOutputMedia(output);
    if (!resultUrl) {
      throw new GenerationFailure(
        'output',
        translate('messages.generationFailed')
      );
    }

    const latestDraftCard = getCurrentCard(draftId);
    if (!isCanvasDraftCard(latestDraftCard)) {
      throw new GenerationFailure(
        'storage',
        translate('messages.generationFailed')
      );
    }

    const completedShapeId = completeGenerationOutput({
      outputCardId,
      draftCard: latestDraftCard,
      url: resultUrl,
      name: outputName,
      sourceGenerationId: wmTaskId ?? null,
      suppressFocus: suppressResultFocus,
    });
    if (!completedShapeId) {
      throw new GenerationFailure(
        'storage',
        translate('messages.generationFailed')
      );
    }

    updateDraftCard(draftId, {
      status: 'idle',
      error: null,
    });

    setStatusMessage(translate('messages.taskCompleted'));
    notifySuccess(translate('messages.generationSuccess'));
    return true;
  } catch (error) {
    if (error instanceof GenerationStillRunningError) return false;
    if (error instanceof GenerationNotSentError) {
      if (outputCardId) {
        const message = translate('messages.generationNotSent');
        updateGenerationOutput(outputCardId, {
          status: 'failed',
          error: message,
        });
        updateDraftCard(draftId, { status: 'idle', error: null });
        setStatusMessage(message);
      }
      return false;
    }
    const message = formatGenerationFailure({
      error,
      fallbackStage: 'request',
      translate,
    });
    if (outputCardId) {
      updateGenerationOutput(outputCardId, {
        status: 'failed',
        error: message,
      });
      updateDraftCard(draftId, {
        status: 'idle',
        error: null,
      });
    } else {
      updateDraftCard(draftId, {
        status: 'failed',
        error: message,
      });
    }
    setErrorMessage(message);
    setStatusMessage(message);
    notifyError(message);
    return false;
  }
};
