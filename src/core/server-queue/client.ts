/** Browser calls for the queue the server sends Canvas nodes from. */

import type { QueuedGenerationState } from '@/core/beatcanvas/generation-queue';
import {
  WORKSPACE_MUTATION_HEADER,
  WORKSPACE_MUTATION_HEADER_VALUE,
} from '@/lib/trusted-local-request';

export type ServerQueueItem = {
  cardId: string;
  state: QueuedGenerationState | 'sending';
};

const routeOf = (projectId: string) =>
  `/api/app/projects/${encodeURIComponent(projectId)}/generation-queue`;

async function readJson<T>(response: Response): Promise<T> {
  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: string })
    | null;
  if (!response.ok || !payload) {
    throw new Error(payload?.error || `Request failed (${response.status}).`);
  }
  return payload;
}

const mutate = (projectId: string, method: 'POST' | 'DELETE', body: object) =>
  fetch(routeOf(projectId), {
    method,
    headers: {
      'content-type': 'application/json',
      [WORKSPACE_MUTATION_HEADER]: WORKSPACE_MUTATION_HEADER_VALUE,
    },
    body: JSON.stringify(body),
  }).then((response) => readJson<{ cardIds: string[] }>(response));

export const listServerQueue = (projectId: string) =>
  fetch(routeOf(projectId))
    .then((response) => readJson<{ items: ServerQueueItem[] }>(response))
    .then(({ items }) => items);

export const addToServerQueue = (
  projectId: string,
  cardIds: string[],
  requestedCardId?: string
) =>
  mutate(projectId, 'POST', { cardIds, requestedCardId }).then(
    (result) => result.cardIds
  );

/** Without ids, everything of the project that is not being sent. */
export const removeFromServerQueue = (
  projectId: string,
  cardIds?: string[]
) =>
  mutate(projectId, 'DELETE', { cardIds }).then((result) => result.cardIds);
