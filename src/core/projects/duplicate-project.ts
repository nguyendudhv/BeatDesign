import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';

import {
  project,
  projectAssetMembership,
  projectCanvasState,
  projectOrganizationState,
  projectTimelineState,
  projectWorkflowState,
} from '@/config/db/schema';
import { withDatabaseTransaction } from '@/core/db/transaction-context';
import { getActiveProject } from '@/core/projects/projects';
import { normalizeProjectSnapshotDocument } from '@/core/projects/project-snapshot';
import { getDb } from '@/core/workspace-lib/db-adapter';

const isRunning = (status: string) =>
  status === 'pending' || status === 'processing';

/** Points every `projectId` field that names the source at the copy. */
const reassignProjectId = (value: unknown, from: string, to: string): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => reassignProjectId(item, from, to));
  }
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === 'projectId' && item === from ? to : reassignProjectId(item, from, to),
    ])
  );
};

/**
 * A job belongs to the project that submitted it, and its result is saved
 * there. The copy must neither wait for one nor recover one later.
 */
const detachFromJobs = (source: unknown) => {
  const document = normalizeProjectSnapshotDocument(source);
  const dropped = new Set<string>();
  const finishedNodeIds = new Set<string>();
  for (const card of document.cards) {
    if (card.kind !== 'output') continue;
    if (isRunning(card.status)) dropped.add(card.id);
    if (card.status === 'succeeded' && card.sourceConfigCardId) {
      finishedNodeIds.add(card.sourceConfigCardId);
    }
  }
  const cards = document.cards.flatMap((card) => {
    if (dropped.has(card.id)) return [];
    const pinnedDropped =
      card.pinnedOutputId && dropped.has(card.pinnedOutputId);
    const next = pinnedDropped ? { ...card, pinnedOutputId: null } : card;
    if (isRunning(card.status)) {
      return [
        {
          ...next,
          status: finishedNodeIds.has(card.id)
            ? ('succeeded' as const)
            : ('idle' as const),
          error: null,
          sourceGenerationId: null,
        },
      ];
    }
    if (card.status === 'failed') {
      return [{ ...next, sourceGenerationId: null }];
    }
    return [next];
  });
  const organization = document.organization && {
    ...document.organization,
    groups: Object.fromEntries(
      Object.entries(document.organization.groups).map(([id, group]) => [
        id,
        {
          ...group,
          memberCardIds: group.memberCardIds.filter((cardId) => !dropped.has(cardId)),
          ...(group.resultCardId && dropped.has(group.resultCardId)
            ? { resultCardId: null }
            : {}),
        },
      ])
    ),
  };
  // Normalizing again drops the frames of removed cards.
  return normalizeProjectSnapshotDocument({
    ...document,
    cards,
    ...(organization ? { organization } : {}),
  });
};

/**
 * Copies a project's Canvas, timeline, organization and workflow state. Assets
 * are shared rather than copied, so their URLs stay as they are. Generation
 * history stays with the source. Returns null when there is no such project.
 */
export const duplicateProject = async ({
  projectId,
  name,
}: {
  projectId: string;
  name: string;
}) =>
  withDatabaseTransaction(async () => {
    const source = await getActiveProject({ projectId });
    if (!source) return null;

    const db = await getDb();
    const id = randomUUID();
    const now = new Date();
    // 240 is the longest name project settings and timelines accept.
    const copyName = (name.trim() || `${source.name} (copy)`).slice(0, 240);
    const copyOf = <T>(value: T) =>
      reassignProjectId(value, projectId, id) as T;

    await db.insert(project).values({
      ...source,
      id,
      name: copyName,
      settingsRevision: 1,
      lastOpenedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    for (const state of await db
      .select()
      .from(projectCanvasState)
      .where(eq(projectCanvasState.projectId, projectId))) {
      await db.insert(projectCanvasState).values({
        ...state,
        projectId: id,
        documentJson: copyOf(detachFromJobs(state.documentJson)),
        updatedAt: now,
      });
    }

    for (const state of await db
      .select()
      .from(projectTimelineState)
      .where(eq(projectTimelineState.projectId, projectId))) {
      const document = copyOf(state.documentJson) as { name?: unknown };
      await db.insert(projectTimelineState).values({
        ...state,
        projectId: id,
        documentJson:
          document.name === source.name
            ? { ...document, name: copyName }
            : document,
        updatedAt: now,
      });
    }

    for (const state of await db
      .select()
      .from(projectOrganizationState)
      .where(eq(projectOrganizationState.projectId, projectId))) {
      await db.insert(projectOrganizationState).values({
        ...state,
        projectId: id,
        documentJson: copyOf(state.documentJson),
        updatedAt: now,
      });
    }

    for (const state of await db
      .select()
      .from(projectWorkflowState)
      .where(eq(projectWorkflowState.projectId, projectId))) {
      await db.insert(projectWorkflowState).values({
        ...state,
        id: randomUUID(),
        projectId: id,
        formJson: copyOf(state.formJson),
        layoutJson: copyOf(state.layoutJson),
        selectionJson: copyOf(state.selectionJson),
      });
    }

    for (const membership of await db
      .select()
      .from(projectAssetMembership)
      .where(eq(projectAssetMembership.projectId, projectId))) {
      await db.insert(projectAssetMembership).values({
        ...membership,
        id: randomUUID(),
        projectId: id,
        metadata: copyOf(membership.metadata),
      });
    }

    return { id, name: copyName };
  });
