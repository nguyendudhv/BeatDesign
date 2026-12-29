import { desc, eq } from 'drizzle-orm';

import { generationHistory } from '@/config/db/schema';
import {
  getWorkspaceEffectRegistryEntry,
  getWorkspaceEffectRegistryEntryByEffectId,
} from '@/core/effects/effect-registry';
import {
  getRetiredWorkspaceModel,
  getRetiredWorkspaceModelByEffectId,
} from '@/core/effects/retired-models';
import { PROVIDER_UNAVAILABLE_ERROR } from '@/core/effects/generation-sync';
import { readGenerationProgress } from '@/core/effects/generation-progress';
import { resolveOutputMedia } from '@/core/effects/output-media';
import {
  isVideoAnalysisEffectId,
  resolveVideoAnalysisText,
  VIDEO_ANALYSIS_MODEL_ID,
} from '@/core/effects/video-analysis';
import { resumeUnfinishedGenerations } from '@/core/effects/server-poller';
import { getGenerationProvider } from '@/core/generation-providers/registry';
import { getDb } from '@/core/workspace-lib/db-adapter';

import type { GenerationStatus } from './record-generation';

export type ProjectGenerationItem = {
  id: string;
  status: GenerationStatus;
  /** What the provider last reported for a running task; null when unknown. */
  progress: number | null;
  prompt: string | null;
  modelId: string | null;
  modelName: string | null;
  mediaType: 'image' | 'video' | 'analysis';
  resultUrl: string | null;
  resultText: string | null;
  paramsLabel: string | null;
  aspectRatio: string | null;
  outputQuality: string | null;
  mode: string | null;
  duration: string | null;
  quality: string | null;
  sound: boolean | null;
  referenceImages: string[];
  referenceVideos: string[];
  error: string | null;
  createdAt: string;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const readString = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const readUrlList = (...values: unknown[]) => {
  const urls: string[] = [];
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      urls.push(value.trim());
      continue;
    }
    if (Array.isArray(value)) {
      urls.push(
        ...value.filter(
          (item): item is string => typeof item === 'string' && Boolean(item.trim())
        ).map((item) => item.trim())
      );
    }
  }
  return [...new Set(urls)];
};

const formatParamsLabel = (input: Record<string, unknown> | null) => {
  if (!input) return null;
  const mode =
    input.mode === 'fast'
      ? 'Fast'
      : input.mode === 'lite'
        ? 'Lite'
        : input.mode === 'quality'
          ? 'Quality'
          : null;
  const duration = readString(input.wmDuration);
  const aspectRatio = readString(input.aspect_ratio);
  const quality = readString(input.wmOutputQuality)?.toUpperCase() ?? null;
  const parts = [
    mode,
    duration,
    aspectRatio,
    quality,
  ].filter(
    (value): value is string => Boolean(value)
  );
  return parts.length > 0 ? parts.join(' · ') : null;
};

type ProjectGenerationRow = {
  id: string;
  status: string;
  submittedPrompt: string | null;
  effectId: number;
  input: unknown;
  output: unknown;
  error: string | null;
  createdAt: Date | string;
};

export const toProjectGenerationItem = (
  row: ProjectGenerationRow
): ProjectGenerationItem => {
  const input = asRecord(row.input);
  const providerIdentity = asRecord(input?._provider);
  const recordedModelId = readString(providerIdentity?.modelId);
  const entry = recordedModelId
    ? getWorkspaceEffectRegistryEntry(recordedModelId)
    : getWorkspaceEffectRegistryEntryByEffectId(row.effectId);
  const retiredModel = entry
    ? null
    : recordedModelId
      ? getRetiredWorkspaceModel(recordedModelId)
      : getRetiredWorkspaceModelByEffectId(row.effectId);
  const isAnalysis =
    recordedModelId === VIDEO_ANALYSIS_MODEL_ID ||
    isVideoAnalysisEffectId(row.effectId);
  const media = resolveOutputMedia(row.output);
  const analysisModelName =
    input?.analysis_depth === 'deep'
      ? 'Video Analysis Pro'
      : 'Video Analysis Standard';
  // Nothing can finish a task of a removed provider, so it must not be shown as
  // running. The stored row stays as it is.
  const recordedProviderId = readString(providerIdentity?.id);
  const isRunning = row.status === 'pending' || row.status === 'processing';
  const isUnfinishable =
    isRunning &&
    recordedProviderId !== null &&
    !getGenerationProvider(recordedProviderId);
  const createdAt =
    row.createdAt instanceof Date
      ? row.createdAt.toISOString()
      : new Date(row.createdAt).toISOString();

  return {
    id: row.id,
    status: isUnfinishable ? 'failed' : (row.status as GenerationStatus),
    progress:
      isRunning && !isUnfinishable ? readGenerationProgress(row.output) : null,
    prompt: row.submittedPrompt,
    modelId:
      recordedModelId ??
      readString(input?.model) ??
      entry?.id ??
      retiredModel?.id ??
      (isAnalysis ? VIDEO_ANALYSIS_MODEL_ID : null),
    modelName:
      entry?.name ??
      retiredModel?.name ??
      (isAnalysis ? analysisModelName : null),
    mediaType: isAnalysis
      ? 'analysis'
      : entry?.workspaceType === 'ai-image' || retiredModel?.kind === 'image'
        ? 'image'
        : 'video',
    resultUrl: media.resultUrl,
    resultText: resolveVideoAnalysisText(row.output),
    paramsLabel: formatParamsLabel(input),
    aspectRatio: readString(input?.aspect_ratio),
    outputQuality: readString(input?.wmOutputQuality),
    mode: readString(input?.mode),
    duration: readString(input?.wmDuration),
    quality: readString(input?.quality),
    sound: typeof input?.wmSound === 'boolean' ? input.wmSound : null,
    referenceImages: readUrlList(
      input?.image_urls,
      input?.image_url,
      input?.last_frame
    ),
    referenceVideos: readUrlList(input?.video_urls, input?.video_url),
    error: isUnfinishable ? PROVIDER_UNAVAILABLE_ERROR : row.error,
    createdAt,
  };
};

export const toChronologicalProjectGenerationItems = (
  newestFirstRows: ProjectGenerationRow[]
) => [...newestFirstRows].reverse().map(toProjectGenerationItem);

export async function listProjectGenerations(projectId: string, limit = 80) {
  await resumeUnfinishedGenerations().catch((cause) =>
    console.error('resuming unfinished generations failed:', cause)
  );
  const db = await getDb();
  const rows = await db
    .select({
      id: generationHistory.id,
      status: generationHistory.status,
      submittedPrompt: generationHistory.submittedPrompt,
      effectId: generationHistory.effectId,
      input: generationHistory.input,
      output: generationHistory.output,
      error: generationHistory.error,
      createdAt: generationHistory.createdAt,
    })
    .from(generationHistory)
    .where(eq(generationHistory.projectId, projectId))
    .orderBy(desc(generationHistory.createdAt))
    .limit(limit);

  return toChronologicalProjectGenerationItems(rows);
}
