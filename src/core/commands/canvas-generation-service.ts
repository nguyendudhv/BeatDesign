/**
 * Submits one Canvas generation node from the server and records its outcome on
 * the Canvas. MCP and the generation queue both go through here, so a node is
 * sent the same way whoever asks.
 */

import type {
  CanvasCard,
  CanvasGenerationCard,
} from '@/core/beatcanvas/canvas-types';
import { getCanvasGenerationMode } from '@/core/beatcanvas/canvas-types';
import {
  buildCanvasGenerationStatusOperations,
  prepareCanvasGenerationSubmission,
} from '@/core/commands/canvas-generation';
import type { CanvasOperation } from '@/core/commands/canvas-commands';
import { persistExternalCommandWithConflictRetry } from '@/core/commands/conflict-retry';
import type { BeatDesignCommandOrigin } from '@/core/commands/contracts';
import {
  beatDesignCommandSchema,
  canvasCardSchema,
} from '@/core/commands/schema';
import { resolveOutputMedia } from '@/core/effects/output-media';
import { resolveVideoAnalysisText } from '@/core/effects/video-analysis';
import { GenerationIntentQuotaError } from '@/core/effects/generation-upload-intent';
import { getCanonicalWorkspaceModelId } from '@/core/effects/workspace-models';
import { getGenerationModelDescriptor } from '@/core/generation-providers';
import {
  preflightAssetFirstGeneration,
  submitAssetFirstGeneration,
} from '@/core/generation-providers/submit';
import { parseLocalProjectAssetUrl } from '@/core/projects/local-project-asset-url';
import {
  getActiveProject,
  loadProjectWithLatestSnapshot,
} from '@/core/projects/projects';

export type CanvasGenerationStatus =
  | 'pending'
  | 'processing'
  | 'succeeded'
  | 'failed';

/** Runs one Canvas read and write at a time for a caller that sends many. */
export type CanvasWriteLock = <T>(write: () => Promise<T>) => Promise<T>;

const runUnlocked: CanvasWriteLock = (write) => write();

/** The node was edited, removed or started elsewhere before it could be sent. */
export class CanvasNodeChangedError extends Error {
  constructor() {
    super('The node changed before it could be sent.');
    this.name = 'CanvasNodeChangedError';
  }
}

class CanvasRevisionConflictError extends Error {}

/**
 * Writes made from a read of the Canvas. After a conflict the Canvas is read
 * again: replaying cards read earlier would undo what was saved in between.
 */
export async function writeOnLatestCanvas<T>(write: () => Promise<T>) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof CanvasRevisionConflictError) || attempt >= 5)
        throw error;
    }
  }
}

export const toCommandCanvasCards = (cards: unknown[]) =>
  cards.flatMap((card) => {
    const parsed = canvasCardSchema.safeParse(card);
    return parsed.success ? [parsed.data as CanvasCard] : [];
  });

export async function applyCanvasOperations({
  projectId,
  operations,
  origin,
  commandKey,
  idempotencyKey = commandKey,
  expectedRevision,
  isFromRead = false,
}: {
  projectId: string;
  operations: CanvasOperation[];
  origin: BeatDesignCommandOrigin;
  commandKey: string;
  idempotencyKey?: string;
  expectedRevision?: number | null;
  /** The operations carry whole cards read at `expectedRevision`. */
  isFromRead?: boolean;
}) {
  if (!(await getActiveProject({ projectId }))) {
    throw new Error('Project not found.');
  }
  const applied = await persistExternalCommandWithConflictRetry({
    ...(isFromRead ? { maxAttempts: 1 } : {}),
    input: {
      projectId,
      origin,
      commandId: commandKey,
      idempotencyKey,
      expectedRevision,
      command: beatDesignCommandSchema.parse({
        type: 'canvas.apply',
        operations,
      }),
    },
  });
  if (!applied.ok) {
    if (isFromRead && applied.code === 'REVISION_CONFLICT')
      throw new CanvasRevisionConflictError(applied.message);
    throw new Error(applied.message);
  }
  return applied;
}

/** Writes what became of a generation to its node and its output card. */
export async function persistCanvasGenerationStatus(
  write: Parameters<typeof writeCanvasGenerationStatus>[0]
) {
  return writeOnLatestCanvas(() => writeCanvasGenerationStatus(write));
}

async function writeCanvasGenerationStatus({
  projectId,
  generationId,
  status,
  output,
  error,
  commandKey,
  sourceCardId,
  outputCardId,
  origin,
}: {
  projectId: string;
  generationId: string | null;
  status: CanvasGenerationStatus;
  output?: unknown;
  error?: string | null;
  commandKey: string;
  sourceCardId?: string;
  outputCardId?: string;
  origin: BeatDesignCommandOrigin;
}) {
  const latest = await loadProjectWithLatestSnapshot({ projectId });
  if (!latest) return null;
  const cards = toCommandCanvasCards(latest.snapshot.cards);
  const outputCard = cards.find(
    (card) =>
      card.kind === 'output' &&
      (outputCardId
        ? card.id === outputCardId
        : generationId
          ? card.sourceGenerationId === generationId
          : false)
  );
  const sourceCard = cards.find(
    (card) =>
      card.kind === 'generation' &&
      card.id ===
        (sourceCardId ??
          (outputCard?.kind === 'output'
            ? outputCard.sourceConfigCardId
            : undefined))
  );
  if (
    !sourceCard ||
    sourceCard.kind !== 'generation' ||
    !outputCard ||
    outputCard.kind !== 'output'
  )
    return null;
  const media = resolveOutputMedia(output);
  return applyCanvasOperations({
    projectId,
    origin,
    commandKey,
    expectedRevision: latest.snapshotVersion,
    isFromRead: true,
    operations: buildCanvasGenerationStatusOperations({
      sourceCard,
      outputCard,
      generationId,
      status,
      resultUrl: media.resultUrl,
      resultText: resolveVideoAnalysisText(output),
      resultAssetId:
        parseLocalProjectAssetUrl(media.resultUrl)?.assetId ?? null,
      error,
    }),
  });
}

export async function submitCanvasGeneration({
  projectId,
  cardId,
  commandId,
  requestKey = commandId,
  origin,
  expectedRevision,
  submitted,
  discardOutputAtCapacity = false,
  withCanvasWrite = runUnlocked,
  stillWanted,
}: {
  projectId: string;
  cardId: string;
  commandId: string;
  /** Makes a repeated call reuse the Canvas writes of the first one. */
  requestKey?: string;
  origin: 'mcp' | 'system';
  expectedRevision?: number | null;
  /** What the caller reviewed. Left out, the node is sent as it is. */
  submitted?: Parameters<
    typeof prepareCanvasGenerationSubmission
  >[0]['submitted'];
  /** Leaves no failed card behind a refusal that only means "not now". */
  discardOutputAtCapacity?: boolean;
  withCanvasWrite?: CanvasWriteLock;
  /** Asked of the same read the node is placed from. */
  stillWanted?: (
    cards: ReturnType<typeof toCommandCanvasCards>
  ) => boolean | Promise<boolean>;
}) {
  const outputCardId = `output:${commandId}`;
  let isFirstRead = true;
  const place = async () => {
    const state = await loadProjectWithLatestSnapshot({ projectId });
    if (!state) throw new Error('Project not found.');
    const cards = toCommandCanvasCards(state.snapshot.cards);
    if (stillWanted && !(await stillWanted(cards)))
      throw new CanvasNodeChangedError();
    // A caller's revision can only hold for the first read.
    const revision =
      (isFirstRead ? expectedRevision : null) ?? state.snapshotVersion;
    isFirstRead = false;
    const card = cards.find((item) => item.id === cardId);
    const reviewed =
      submitted ??
      (card?.kind === 'generation'
        ? {
            mode: getCanvasGenerationMode(card),
            modelId: card.modelId,
            prompt: card.prompt,
            references: [],
            parameters: {},
          }
        : null);
    if (!reviewed)
      throw new Error(
        'A reviewed Canvas generation node is required before submitting a generation.'
      );
    const descriptor = getGenerationModelDescriptor(
      getCanonicalWorkspaceModelId(reviewed.modelId)
    );
    if (!descriptor) throw new Error('Generation model not found.');
    const plan = prepareCanvasGenerationSubmission({
      cards,
      sourceCardId: cardId,
      submitted: reviewed,
      descriptor,
      outputCardId,
      generationRunId: `run:${commandId}`,
      capturedAt: new Date().toISOString(),
    });
    const generation = { ...plan.request, projectId };
    // Refuse before placing anything, so a request that cannot be sent leaves
    // no failed output card behind.
    await preflightAssetFirstGeneration(generation);
    const placed = await applyCanvasOperations({
      projectId,
      origin,
      commandKey: `${commandId}:place`,
      idempotencyKey: `${requestKey}:place`,
      expectedRevision: revision,
      isFromRead: true,
      operations: plan.operations,
    });
    return { generation, placed, sourceCard: plan.sourceCard };
  };
  const { generation, placed, sourceCard } = await withCanvasWrite(() =>
    writeOnLatestCanvas(place)
  );

  const persist = (
    status: CanvasGenerationStatus,
    generationId: string | null,
    details: { output?: unknown; error?: string | null } = {}
  ) =>
    withCanvasWrite(() =>
      persistCanvasGenerationStatus({
        projectId,
        generationId,
        status,
        ...details,
        commandKey: `${requestKey}:status:${status}`,
        sourceCardId: cardId,
        outputCardId,
        origin,
      })
    );

  let result: Awaited<ReturnType<typeof submitAssetFirstGeneration>>;
  try {
    result = await submitAssetFirstGeneration({ origin, generation });
  } catch (error) {
    // Other sends hold the project's upload authorizations. Nothing was sent,
    // so for a caller that tries again this is the same as a full account.
    if (
      !discardOutputAtCapacity ||
      !(error instanceof GenerationIntentQuotaError)
    ) {
      await persist('failed', null, {
        error:
          error instanceof Error
            ? error.message
            : 'Generation submission failed.',
      }).catch(() => undefined);
      throw error;
    }
    result = {
      status: 429,
      body: { error: error.message, refusal: 'at_capacity' },
    };
  }

  const generationId =
    typeof result.body.wmTaskId === 'string' ? result.body.wmTaskId : null;
  const status: CanvasGenerationStatus =
    result.status >= 400
      ? 'failed'
      : result.body.status === 'succeeded'
        ? 'succeeded'
        : result.body.status === 'failed'
          ? 'failed'
          : result.body.status === 'pending'
            ? 'pending'
            : 'processing';
  const isDiscarded =
    discardOutputAtCapacity && result.body.refusal === 'at_capacity';

  if (isDiscarded) {
    await withCanvasWrite(() =>
      writeOnLatestCanvas(() =>
        discardCanvasOutput({
          projectId,
          sourceCard,
          outputCardId,
          commandKey: `${requestKey}:discard`,
          origin,
        })
      )
    );
  } else {
    await persist(status, generationId, {
      output: result.body.output,
      error: typeof result.body.error === 'string' ? result.body.error : null,
    });
  }

  return {
    result,
    status,
    generationId,
    outputCardId,
    isDiscarded,
    canvasRevision: placed.revision,
  };
}

/** Takes back the output card of a job the provider never created. */
async function discardCanvasOutput({
  projectId,
  sourceCard,
  outputCardId,
  commandKey,
  origin,
}: {
  projectId: string;
  /** The node as it was before the attempt. */
  sourceCard: CanvasGenerationCard;
  outputCardId: string;
  commandKey: string;
  origin: BeatDesignCommandOrigin;
}) {
  const latest = await loadProjectWithLatestSnapshot({ projectId });
  if (!latest) return;
  const current = toCommandCanvasCards(latest.snapshot.cards).find(
    (card) => card.id === sourceCard.id
  );
  await applyCanvasOperations({
    projectId,
    origin,
    commandKey,
    expectedRevision: latest.snapshotVersion,
    isFromRead: true,
    operations: [
      { type: 'remove_card', cardId: outputCardId },
      ...(current?.kind === 'generation'
        ? [
            {
              type: 'upsert_card' as const,
              card: {
                ...current,
                status: sourceCard.status,
                url: sourceCard.url,
                assetId: sourceCard.assetId,
                error: sourceCard.error,
              },
            },
          ]
        : []),
    ],
  });
}
