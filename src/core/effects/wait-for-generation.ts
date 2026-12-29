import {
  type EffectClientStatus,
  getEffectStatus as defaultGetEffectStatus,
} from './client-api';
import { readGenerationProgress } from './generation-progress';

const DEFAULT_POLL_INTERVAL_MS = 5_000;

export type GenerationWaitResult =
  | { outcome: 'succeeded'; output: unknown }
  /** The provider's final answer. */
  | { outcome: 'failed'; error: string | null }
  /** The workspace has no readable task under this id. */
  | { outcome: 'unreadable'; error: string | null }
  /** The caller left. The task keeps running. */
  | { outcome: 'stopped' };

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const isPageHidden = () =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden';

const isTemporary = (status: number) =>
  status >= 500 || status === 408 || status === 429;

/**
 * Waits for a submitted generation. A render has no time limit and is already
 * paid for, so neither a long wait nor an unreachable local server ends it:
 * only a final answer or the caller does.
 */
export async function waitForGenerationResult({
  wmTaskId,
  modelId,
  onStatus,
  shouldStop = () => false,
  pollWhileHidden = () => false,
  getEffectStatusImpl = defaultGetEffectStatus,
  sleepImpl = sleep,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
}: {
  wmTaskId: string;
  modelId?: string;
  onStatus?: (status: EffectClientStatus, progress: number | null) => void;
  shouldStop?: () => boolean;
  /** A hidden page is not polled unless something waits for this job to end. */
  pollWhileHidden?: () => boolean;
  getEffectStatusImpl?: typeof defaultGetEffectStatus;
  sleepImpl?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
}): Promise<GenerationWaitResult> {
  let lastOutput: unknown = null;

  while (!shouldStop()) {
    if (!isPageHidden() || pollWhileHidden()) {
      const response = await getEffectStatusImpl({
        wmTaskId,
        modelId,
        syncProvider: 1,
      }).catch(() => null);
      if (shouldStop()) break;

      if (response?.ok) {
        const status = response.data.status ?? 'processing';
        lastOutput = response.data.output ?? lastOutput;
        onStatus?.(status, readGenerationProgress(response.data.output));
        if (status === 'succeeded') {
          return { outcome: 'succeeded', output: lastOutput };
        }
        if (status === 'failed') {
          return { outcome: 'failed', error: response.data.error ?? null };
        }
      } else if (response && !isTemporary(response.status)) {
        return { outcome: 'unreadable', error: response.data.error ?? null };
      }
    }
    await sleepImpl(pollIntervalMs);
  }

  return { outcome: 'stopped' };
}
