import type { RecentAsset } from '@/core/workspace-lib/app/workspace-client-api';
import { createCommandId } from '@/core/commands/contracts';
import { executeProjectCommand } from '@/core/commands/client';
import {
  planTimelineOperations,
  type TimelineEntry,
} from '@/core/editor/scheduled-clips';
import type { TimelineDocument } from '@/core/editor/timeline-document';
import { apiJsonGet } from '@/lib/api-client';

type TimelineStatePayload = {
  timeline: { document: TimelineDocument; version: number } | null;
};

export const loadBrowserMediaDuration = (
  url: string,
  mediaType: 'video' | 'audio'
) =>
  new Promise<number>((resolve, reject) => {
    const element = document.createElement(mediaType);
    const cleanup = () => {
      element.removeAttribute('src');
      element.load();
    };
    element.preload = 'metadata';
    element.onloadedmetadata = () => {
      const duration = element.duration;
      cleanup();
      if (Number.isFinite(duration) && duration > 0) resolve(duration);
      else reject(new Error('Media duration is unavailable'));
    };
    element.onerror = () => {
      cleanup();
      reject(new Error('Media metadata could not be loaded'));
    };
    element.src = url;
  });

export const DEFAULT_IMAGE_CLIP_DURATION = 3;

export async function addProjectAssetToTimeline({
  projectId,
  projectName,
  asset,
  mediaType,
}: {
  projectId: string;
  projectName?: string;
  asset: RecentAsset;
  mediaType: 'image' | 'video' | 'audio';
}) {
  return addProjectAssetsToTimeline({
    projectId,
    projectName,
    assets: [{ asset, mediaType }],
  });
}

export async function addProjectAssetsToTimeline({
  projectId,
  projectName: _projectName,
  assets,
}: {
  projectId: string;
  projectName?: string;
  assets: Array<{
    asset: RecentAsset;
    mediaType: 'image' | 'video' | 'audio';
    /** Set when the Canvas node declares where its result belongs. */
    slot?: {
      cardId: string;
      name: string;
      index?: number | null;
      startTime?: number | null;
      endTime?: number | null;
    };
  }>;
}) {
  if (assets.length === 0) throw new Error('Select at least one timeline asset');
  if (assets.some(({ asset }) => !asset.id?.trim())) {
    throw new Error('Timeline clips must reference a project asset');
  }
  // Two nodes may show the same media at different seconds.
  const uniqueAssets = Array.from(
    new Map(
      assets.map((entry) => [
        `${entry.slot?.cardId ?? ''}:${entry.asset.id}`,
        entry,
      ])
    ).values()
  );
  const entries: TimelineEntry[] = await Promise.all(
    uniqueAssets.map(async ({ asset, mediaType, slot }) => ({
      ...slot,
      assetId: asset.id,
      name:
        slot?.name?.trim() ||
        asset.filename?.trim() ||
        (mediaType === 'audio'
          ? 'Audio'
          : mediaType === 'image'
            ? 'Image'
            : 'Video'),
      sourceType: mediaType,
      sourceDuration:
        mediaType === 'image'
          ? DEFAULT_IMAGE_CLIP_DURATION
          : typeof asset.durationMs === 'number' && asset.durationMs > 0
            ? asset.durationMs / 1000
            : await loadBrowserMediaDuration(asset.publicUrl, mediaType),
    }))
  );
  const batchId = createCommandId();

  const endpoint = `/api/app/projects/${encodeURIComponent(projectId)}/timeline`;
  const attempt = async () => {
    const current = (await apiJsonGet<TimelineStatePayload>(endpoint)).timeline;
    const plan = planTimelineOperations({
      document: current?.document ?? null,
      entries,
      batchId,
    });
    // Nothing to write when every clip is already in place or has no room.
    if (current && plan.operations.length === 0) {
      return { plan, timeline: current, failure: null };
    }
    const result = await executeProjectCommand({
      projectId,
      commandId: batchId,
      idempotencyKey: batchId,
      expectedRevision: current?.version ?? null,
      command: { type: 'editor.apply', operations: plan.operations },
    });
    if (
      !result.ok ||
      !result.data.timeline ||
      typeof result.revision !== 'number'
    ) {
      return {
        plan,
        timeline: null,
        failure: result.ok
          ? { code: null, message: 'Timeline command returned no document' }
          : result,
      };
    }
    return {
      plan,
      timeline: { document: result.data.timeline, version: result.revision },
      failure: null,
    };
  };

  let outcome = await attempt();
  // Plan again from the newer Timeline, so a clip is not put on top of another.
  if (outcome.failure?.code === 'REVISION_CONFLICT') outcome = await attempt();
  if (!outcome.timeline) throw new Error(outcome.failure?.message);
  return {
    timeline: outcome.timeline,
    occupied: outcome.plan.occupied,
    alreadyPlaced: outcome.plan.alreadyPlaced,
    changed: outcome.plan.operations.length > 0,
  };
}
