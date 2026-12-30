/** The Canvas nodes the server still has to send, kept over restarts. */

import { and, asc, eq, inArray, isNull, max } from 'drizzle-orm';

import { generationQueue } from '@/config/db/schema';
import { getDb } from '@/core/workspace-lib/db-adapter';

export type QueuedNode = typeof generationQueue.$inferSelect;

const nodeOf = (projectId: string, cardId: string) =>
  and(
    eq(generationQueue.projectId, projectId),
    eq(generationQueue.cardId, cardId)
  );

/** A node already in the queue keeps its place. */
export async function addQueuedNodes(
  projectId: string,
  nodes: Array<{ cardId: string; inputKey: string; isRequested: boolean }>
) {
  if (nodes.length === 0) return;
  const db = await getDb();
  const [last] = await db
    .select({ position: max(generationQueue.position) })
    .from(generationQueue);
  const first = (last?.position ?? 0) + 1;
  await db
    .insert(generationQueue)
    .values(
      nodes.map((node, index) => ({
        projectId,
        ...node,
        position: first + index,
      }))
    )
    .onConflictDoNothing();
}

export async function listQueuedNodes(
  projectId?: string
): Promise<QueuedNode[]> {
  const db = await getDb();
  return db
    .select()
    .from(generationQueue)
    .where(
      projectId ? eq(generationQueue.projectId, projectId) : undefined
    )
    .orderBy(asc(generationQueue.position));
}

/** Takes out nodes that are not being sent. Returns the ones taken out. */
export async function removeWaitingNodes(
  projectId: string,
  cardIds?: string[]
) {
  const db = await getDb();
  const removed: Array<{ cardId: string }> = await db
    .delete(generationQueue)
    .where(
      and(
        eq(generationQueue.projectId, projectId),
        isNull(generationQueue.commandId),
        cardIds ? inArray(generationQueue.cardId, cardIds) : undefined
      )
    )
    .returning({ cardId: generationQueue.cardId });
  return removed.map(({ cardId }) => cardId);
}

/** False when the node was taken out, or somebody else is sending it. */
export async function markNodeSending(
  projectId: string,
  cardId: string,
  commandId: string
) {
  const db = await getDb();
  const claimed = await db
    .update(generationQueue)
    .set({ commandId, sentAt: new Date() })
    .where(and(nodeOf(projectId, cardId), isNull(generationQueue.commandId)))
    .returning({ cardId: generationQueue.cardId });
  return claimed.length > 0;
}

export async function markNodeWaiting(projectId: string, cardId: string) {
  const db = await getDb();
  await db
    .update(generationQueue)
    .set({ commandId: null, sentAt: null })
    .where(nodeOf(projectId, cardId));
}

export async function deleteQueuedNode(projectId: string, cardId: string) {
  const db = await getDb();
  await db.delete(generationQueue).where(nodeOf(projectId, cardId));
}

export async function isNodeQueued(projectId: string, cardId: string) {
  const db = await getDb();
  const rows: unknown[] = await db
    .select({ cardId: generationQueue.cardId })
    .from(generationQueue)
    .where(nodeOf(projectId, cardId))
    .limit(1);
  return rows.length > 0;
}
