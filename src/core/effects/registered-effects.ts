import type { EffectRecord } from '@/core/adapters/base-adapter';
import {
  getActiveGenerationProvider,
  getActiveGenerationProviderId,
  getGenerationProvider,
  getGenerationModelBindingByEffectId,
  type GenerationProviderModelBinding,
} from '@/core/generation-providers';

import {
  type WorkspaceEffectRegistryEntry,
  WORKSPACE_EFFECT_REGISTRY,
  getWorkspaceEffectRegistryEntryByEffectId,
} from './effect-registry';
import { getWorkspaceMediaSchema } from './workspace-media';

export type RegisteredEffect = EffectRecord;

const optionalAnyField = { type: 'any', required: false } as const;

const buildInputSchema = (entry: WorkspaceEffectRegistryEntry) => {
  const mediaSchema = getWorkspaceMediaSchema(entry.id);
  const schema: Record<string, unknown> = {
    prompt: { type: 'string', required: true },
  };

  if (entry.supportedAspectRatios?.length) {
    schema.aspect_ratio = {
      type: 'enum',
      required: false,
      values: entry.supportedAspectRatios,
    };
  }
  if (entry.supportedDurations?.length) {
    schema.wmDuration = {
      type: 'enum',
      required: false,
      values: entry.supportedDurations,
    };
  }
  if (entry.supportedOutputQualities?.length) {
    schema.wmOutputQuality = {
      type: 'enum',
      required: false,
      values: entry.supportedOutputQualities,
    };
  }
  if (entry.qualityOptions?.length) {
    schema.quality = {
      type: 'enum',
      required: false,
      values: entry.qualityOptions,
    };
  }
  if (entry.modeOptions?.length) {
    schema.mode = {
      type: 'enum',
      required: false,
      values: entry.modeOptions,
    };
  }
  if (entry.supportedLanguages?.length) {
    schema.language = {
      type: 'enum',
      required: false,
      values: entry.supportedLanguages,
    };
  }
  if (entry.characterOrientationOptions?.length) {
    schema.characterOrientation = {
      type: 'enum',
      required: false,
      values: entry.characterOrientationOptions,
    };
  }
  if (entry.backgroundSourceOptions?.length) {
    schema.backgroundSource = {
      type: 'enum',
      required: false,
      values: entry.backgroundSourceOptions,
    };
  }
  if (entry.defaultSound !== undefined) {
    schema.wmSound = { type: 'boolean', required: false };
  }
  if (entry.requiresSourceVideoDuration) {
    schema.sourceVideoDurationSeconds = optionalAnyField;
  }
  if (entry.supportsSeed) {
    schema.seed = { type: 'number', required: false };
  }
  if (mediaSchema && mediaSchema.image.max > 0) {
    schema.image_urls = entry.requiresImageInput
      ? { type: 'any', required: true }
      : optionalAnyField;
  }
  if (mediaSchema && mediaSchema.video.max > 0) {
    schema.video_urls = entry.requiresVideoInput
      ? { type: 'any', required: true }
      : optionalAnyField;
  }
  if (mediaSchema && mediaSchema.audio.max > 0) {
    schema.audio_urls = optionalAnyField;
  }

  return schema;
};

export const toRegisteredEffect = (
  entry: WorkspaceEffectRegistryEntry,
  binding: GenerationProviderModelBinding,
  providerId = getActiveGenerationProviderId()
): RegisteredEffect => {
  const isImage = entry.workspaceType === 'ai-image';
  const provider = getGenerationProvider(providerId);
  if (!provider) throw new Error(`Generation provider ${providerId} is not registered.`);

  return {
    id: binding.effectId,
    name: entry.name,
    type: isImage ? 2 : 1,
    model: binding.upstreamModelId,
    version: null,
    linkName: entry.id,
    description: `${provider.label} ${entry.name}`,
    platform: provider.id,
    api: null,
    provider: provider.id,
    inputSchema: buildInputSchema(entry),
  };
};

export const listRegisteredEffects = (): RegisteredEffect[] =>
  getActiveGenerationProvider().modelBindings.flatMap((binding) => {
    const entry = WORKSPACE_EFFECT_REGISTRY.find(
      (candidate) => candidate.id === binding.modelId
    );
    return entry ? [toRegisteredEffect(entry, binding)] : [];
  });

export const getRegisteredEffectById = (
  id: number,
  providerId = getActiveGenerationProviderId()
): RegisteredEffect | null => {
  const binding = getGenerationModelBindingByEffectId({ effectId: id, providerId });
  if (!binding) return null;
  const entry = getWorkspaceEffectRegistryEntryByEffectId(id, providerId);
  return entry ? toRegisteredEffect(entry, binding, providerId) : null;
};

export const getRegisteredEffectsByIds = (ids: number[]): RegisteredEffect[] => {
  const uniqueIds = [...new Set(ids)].filter((id) => Number.isFinite(id));
  return uniqueIds.flatMap((id) => {
    const effect = getRegisteredEffectById(id);
    return effect ? [effect] : [];
  });
};
