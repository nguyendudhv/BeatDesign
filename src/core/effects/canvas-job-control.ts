import { createAdapter } from '@/core/adapters/adapter-factory';
import { generationHistory } from '@/config/db/schema';
import { resolveProviderSyncTransition } from '@/core/effects/generation-orchestrator';
import { getRecordedEffect } from '@/core/effects/generation-sync';
import {
  getGenerationById,
  updateGenerationById,
} from '@/core/effects/record-generation';
import { UNCONFIRMED_SUBMIT_MESSAGE } from '@/core/effects/unconfirmed-submit';
import { getDb } from '@/core/workspace-lib/db-adapter';
import { and, asc, eq, gte, lt } from 'drizzle-orm';

/**
 * A submit without a provider job id may still be on its way: every attempt has
 * its own timeout, and there are several. It is left alone until this has passed.
 */
export const UNANSWERED_SUBMIT_GRACE_MS = 10 * 60_000;

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

/**
 * The job a Canvas node submitted within a time window. The server records it
 * before the provider is called, so it is known even when the Canvas lost the id.
 */
export async function findCanvasJob({
  projectId,
  sourceCardId,
  since,
  until,
}: {
  projectId: string;
  sourceCardId: string;
  since: Date;
  /** When the node's next attempt began, so that job is not taken for this one. */
  until?: Date;
}) {
  const db = await getDb();
  const rows: { id: string; input: unknown }[] = await db
    .select({ id: generationHistory.id, input: generationHistory.input })
    .from(generationHistory)
    .where(
      and(
        eq(generationHistory.projectId, projectId),
        gte(generationHistory.createdAt, since),
        until ? lt(generationHistory.createdAt, until) : undefined
      )
    )
    .orderBy(asc(generationHistory.createdAt));
  const match = rows.find(
    (row) =>
      asObject(asObject(asObject(row.input)._source).canvasSource)
        .sourceCardId === sourceCardId
  );
  return match ? { wmTaskId: match.id } : null;
}

export type CancelGenerationResult =
  | {
      ok: true;
      /** `processing` or `succeeded` means the job was not stopped. */
      status: string;
      error: string | null;
    }
  | { ok: false; httpStatus: number; error: string };

export async function cancelGenerationJob({
  projectId,
  wmTaskId,
  now = new Date(),
}: {
  projectId: string;
  wmTaskId: string;
  now?: Date;
}): Promise<CancelGenerationResult> {
  const generation = await getGenerationById({ id: wmTaskId });
  if (!generation || generation.projectId !== projectId) {
    return { ok: false, httpStatus: 404, error: 'Task not found' };
  }
  if (generation.status === 'succeeded' || generation.status === 'failed') {
    return { ok: true, status: generation.status, error: generation.error };
  }

  const save = async (values: {
    status: 'failed';
    output: unknown;
    error: string;
  }): Promise<CancelGenerationResult> => {
    if (!(await updateGenerationById({ id: wmTaskId, ...values }))) {
      return { ok: false, httpStatus: 500, error: 'Could not save the cancelled job.' };
    }
    return { ok: true, status: values.status, error: values.error };
  };

  const providerTaskId = generation.providerTaskId;
  if (!providerTaskId) {
    const startedAt = generation.startedAt ?? generation.createdAt;
    if (now.getTime() - startedAt.getTime() < UNANSWERED_SUBMIT_GRACE_MS) {
      return {
        ok: false,
        httpStatus: 409,
        error:
          'The provider has not answered this submission yet. Try again in a few minutes.',
      };
    }
    return save({
      status: 'failed',
      output: generation.output,
      error: UNCONFIRMED_SUBMIT_MESSAGE,
    });
  }

  const effect = await getRecordedEffect(generation);
  const adapter = effect ? createAdapter(effect) : null;
  if (!adapter?.cancelGeneration) {
    return { ok: false, httpStatus: 400, error: 'This provider cannot cancel a job.' };
  }
  const provider = await adapter.cancelGeneration(providerTaskId);
  // A job that ended on its own is left to the status check, which keeps its result.
  if (provider.status !== 'failed') {
    return { ok: true, status: provider.status, error: null };
  }
  const transition = resolveProviderSyncTransition({
    generationId: wmTaskId,
    previousOutput: generation.output,
    providerStatus: provider.status,
    providerTaskId,
    providerOutput: provider.output,
    providerError: provider.error ?? null,
  });
  return save({
    status: 'failed',
    output: transition.output,
    error: transition.error ?? 'The job was cancelled.',
  });
}
