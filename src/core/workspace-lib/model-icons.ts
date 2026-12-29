import { getCanonicalWorkspaceModelId } from '@/core/effects/workspace-models';

/** Model families share one icon. Retired families stay for saved history. */
const MODEL_ICON_PATHS_BY_PREFIX: ReadonlyArray<
  readonly [prefix: string, path: string]
> = [
  ['gpt-image-', '/model-icons/openai.svg'],
  ['grok-imagine-', '/model-icons/grok.svg'],
  ['kling-', '/model-icons/kling-color.svg'],
  ['nano-banana', '/model-icons/nanobanana-color.svg'],
  ['seedance-', '/model-icons/bytedance-color.svg'],
  ['seedream-', '/model-icons/bytedance-color.svg'],
  ['veo-', '/model-icons/google-color.svg'],
  ['happyhorse-', '/model-icons/happyhorse.svg'],
  ['minimax-', '/model-icons/minimax-color.svg'],
  ['qwen-', '/model-icons/qwen-color.svg'],
  ['wan-', '/model-icons/qwen-color.svg'],
];

export const getModelIconPathByModelId = (modelId: string): string | null => {
  const canonicalModelId = getCanonicalWorkspaceModelId(modelId);

  return (
    MODEL_ICON_PATHS_BY_PREFIX.find(([prefix]) =>
      canonicalModelId.startsWith(prefix)
    )?.[1] ?? null
  );
};
