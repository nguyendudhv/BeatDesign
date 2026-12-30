import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef } from 'react';

import type { QueuedGenerationState } from '@/core/beatcanvas/generation-queue';
import {
  addToServerQueue,
  listServerQueue,
  removeFromServerQueue,
} from '@/core/server-queue/client';

import { setServerQueuedGenerations } from './generation-activity-store';
import type { ServerGenerationQueue } from './use-group-generation';

const REFRESH_MS = 3_000;
/** Another tab or a restarted server can fill an empty queue. */
const IDLE_REFRESH_MS = 30_000;

/**
 * The nodes of this Project that wait in the server. It goes on sending them
 * when this Canvas is closed, so this only shows and changes what is there.
 */
export function useServerGenerationQueue({
  projectId,
  flushCanvas,
}: {
  projectId: string;
  /** Saves the Canvas, so the server reads the nodes as they are shown. */
  flushCanvas: () => Promise<void>;
}): ServerGenerationQueue {
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => ['generation-queue', projectId],
    [projectId]
  );
  const { data } = useQuery({
    queryKey,
    queryFn: () => listServerQueue(projectId),
    refetchInterval: (query) =>
      query.state.data?.length ? REFRESH_MS : IDLE_REFRESH_MS,
  });

  const states = useMemo(
    () =>
      new Map<string, QueuedGenerationState>(
        (data ?? []).map(({ cardId, state }) => [
          cardId,
          state === 'sending' ? 'slot' : state,
        ])
      ),
    [data]
  );
  useEffect(() => {
    setServerQueuedGenerations(states);
  }, [states]);
  useEffect(() => () => setServerQueuedGenerations(new Map()), []);

  const flushRef = useRef(flushCanvas);
  flushRef.current = flushCanvas;
  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey }),
    [queryClient, queryKey]
  );

  const add = useCallback(
    async (cardIds: string[], requestedCardId?: string) => {
      await flushRef.current();
      const added = await addToServerQueue(projectId, cardIds, requestedCardId);
      await refresh();
      return added;
    },
    [projectId, refresh]
  );
  const remove = useCallback(
    async (cardIds?: string[]) => {
      const removed = await removeFromServerQueue(projectId, cardIds);
      await refresh();
      return removed;
    },
    [projectId, refresh]
  );

  return useMemo(() => ({ states, add, remove }), [add, remove, states]);
}
