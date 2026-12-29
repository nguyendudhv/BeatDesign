import {
  getWorkspaceEffectRegistryEntry,
  type WorkspaceEffectRegistryEntry,
} from '@/core/effects/effect-registry';
import { getRegisteredEffectById } from '@/core/effects/registered-effects';
import { getWorkspaceMediaSchema } from '@/core/effects/workspace-media';

import {
  getActiveGenerationProvider,
  getGenerationModelBinding,
} from './registry';

const defaultsFromEntry = (entry: WorkspaceEffectRegistryEntry) => ({
  ...(entry.defaultAspectRatio
    ? { aspect_ratio: entry.defaultAspectRatio }
    : {}),
  ...(entry.defaultDuration ? { wmDuration: entry.defaultDuration } : {}),
  ...(entry.defaultOutputQuality
    ? { wmOutputQuality: entry.defaultOutputQuality }
    : {}),
  ...(entry.defaultQuality ? { quality: entry.defaultQuality } : {}),
  ...(entry.defaultSound === undefined ? {} : { wmSound: entry.defaultSound }),
  ...(entry.defaultMode ? { mode: entry.defaultMode } : {}),
  ...(entry.defaultLanguage ? { language: entry.defaultLanguage } : {}),
  ...(entry.defaultCharacterOrientation
    ? { characterOrientation: entry.defaultCharacterOrientation }
    : {}),
  ...(entry.defaultBackgroundSource
    ? { backgroundSource: entry.defaultBackgroundSource }
    : {}),
});

export type GenerationModelDescriptor = {
  id: string;
  name: string;
  providerId: string;
  kind: 'image' | 'video' | 'analysis';
  available: boolean;
  parameterSchema: unknown;
  defaultParameters: Record<string, unknown>;
  referenceSchema: unknown;
};

export function listGenerationModelDescriptors(): GenerationModelDescriptor[] {
  const provider = getActiveGenerationProvider();
  return provider.modelBindings.flatMap<GenerationModelDescriptor>((binding) => {
    if (binding.retired) return [];
    const effect = getRegisteredEffectById(binding.effectId);
    if (!effect) return [];
    const entry = getWorkspaceEffectRegistryEntry(binding.modelId);
    if (!entry) return [];
    return [
      {
        id: entry.id,
        name: entry.name,
        providerId: provider.id,
        kind: entry.workspaceType === 'ai-image' ? ('image' as const) : ('video' as const),
        available: true,
        parameterSchema: effect.inputSchema,
        defaultParameters: defaultsFromEntry(entry),
        referenceSchema: getWorkspaceMediaSchema(entry.id),
      },
    ];
  });
}

/** Callers may name a model by an alias, such as the provider's own key. */
const resolveModelId = (modelId: string) =>
  getWorkspaceEffectRegistryEntry(modelId)?.id ?? modelId;

export function getGenerationModelDescriptor(requestedModelId: string) {
  const modelId = resolveModelId(requestedModelId);
  return (
    listGenerationModelDescriptors().find((model) => model.id === modelId) ??
    null
  );
}

export function validateGenerationModelInput({
  modelId: requestedModelId,
  input,
}: {
  modelId: string;
  input: Record<string, unknown>;
}) {
  const provider = getActiveGenerationProvider();
  const modelId = resolveModelId(requestedModelId);
  const binding = getGenerationModelBinding({ modelId, providerId: provider.id });
  if (!binding || binding.retired) throw new Error(`Model ${modelId} is not available from ${provider.label}.`);
  const effect = getRegisteredEffectById(binding.effectId);
  if (!effect) throw new Error(`Model ${modelId} is not registered.`);
  const schema = effect.inputSchema as Record<string, { type?: string; values?: unknown[] }>;
  for (const [key, definition] of Object.entries(schema)) {
    const value = input[key];
    if (value !== undefined && definition.type === 'enum' && definition.values && !definition.values.includes(value)) {
      throw new Error(`Unsupported ${key} for model ${modelId}: ${String(value)}`);
    }
  }
  provider.validateInput?.(effect, input);
  return { provider, binding, effect };
}
