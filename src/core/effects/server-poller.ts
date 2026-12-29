import { and, inArray, isNotNull } from 'drizzle-orm';
import { generationHistory } from '@/config/db/schema';
import {
  getUnavailableProviderError,
  syncGeneration,
} from '@/core/effects/generation-sync';
import { EFFECTS_POLL_INTERVAL_MS } from '@/core/effects/runtime-config';
import { getDb } from '@/core/workspace-lib/db-adapter';

const activePollers = new Set<string>();

export function startBackendPollingForGeneration({
  wmTaskId,
  effectId,
  keepProcessAlive = true,
}: {
  wmTaskId: string;
  effectId: number;
  /** False lets a short-lived process, such as a stdio MCP server, exit. */
  keepProcessAlive?: boolean;
}) {
  if (activePollers.has(wmTaskId)) return;
  activePollers.add(wmTaskId);
  const waitForNextCheck = () => {
    const timer = setTimeout(poll, EFFECTS_POLL_INTERVAL_MS);
    if (!keepProcessAlive) timer.unref();
  };
  const poll = async () => {
    try {
      const result = await syncGeneration({ wmTaskId, effectId });
      if (!result.ok || result.generation.status === 'succeeded' || result.generation.status === 'failed') {
        activePollers.delete(wmTaskId);
        return;
      }
    } catch (cause) {
      console.error('generation poll error:', cause);
    }
    waitForNextCheck();
  };
  waitForNextCheck();
}

/**
 * Pollers live in memory, so they end with their process while the paid jobs go
 * on. This starts them again for jobs the provider has confirmed. It only reads
 * job states: rows without a provider job id are left alone, never submitted.
 * Calling it again is safe, because a job has at most one poller.
 */
export async function resumeUnfinishedGenerations() {
  const db = await getDb();
  const rows = await db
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
  for (const row of rows) {
    if (await getUnavailableProviderError(row)) continue;
    startBackendPollingForGeneration({
      wmTaskId: row.id,
      effectId: row.effectId,
      keepProcessAlive: false,
    });
  }
}
