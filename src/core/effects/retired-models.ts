/**
 * Models that earlier versions offered and that can no longer generate.
 * Saved Canvas cards and generation history still name them, so they keep a
 * readable name and media type. They are never selectable or submittable.
 */
export type RetiredWorkspaceModel = {
  id: string;
  name: string;
  kind: 'image' | 'video';
  /** Numeric id stored in generation history before model ids were recorded. */
  effectId: number;
  aliases?: readonly string[];
};

const RETIRED_WORKSPACE_MODELS: readonly RetiredWorkspaceModel[] = [
  { id: 'nano-banana', name: 'Nano Banana', kind: 'image', effectId: 5, aliases: ['nanobanana'] },
  { id: 'nano-banana-2.1', name: 'Nano Banana 2.1', kind: 'image', effectId: 35 },
  { id: 'gpt-image-2', name: 'GPT Image 2', kind: 'image', effectId: 12 },
  { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare', kind: 'image', effectId: 27 },
  { id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst', kind: 'image', effectId: 28 },
  { id: 'qwen-image-2.1', name: 'Qwen Image 2.1', kind: 'image', effectId: 37 },
  { id: 'veo-3.1', name: 'Veo 3.1', kind: 'video', effectId: 1, aliases: ['veo31', 'veo31-quality', 'veo31-fast', 'veo31-lite'] },
  { id: 'minimax-h3', name: 'MiniMax H3', kind: 'video', effectId: 17 },
  { id: 'minimax-h3-fast', name: 'MiniMax H3 Fast', kind: 'video', effectId: 38 },
  { id: 'minimax-h3-normal', name: 'MiniMax H3 Normal', kind: 'video', effectId: 39 },
  { id: 'minimax-h3-max', name: 'MiniMax H3 Max', kind: 'video', effectId: 33 },
  { id: 'minimax-h3-max-turbo', name: 'MiniMax H3 Max Turbo', kind: 'video', effectId: 34 },
  { id: 'wan-3.0', name: 'Wan 3.0', kind: 'video', effectId: 29 },
  { id: 'wan-3.0-prime', name: 'Wan 3.0 Prime', kind: 'video', effectId: 30 },
  { id: 'happyhorse-1.0', name: 'HappyHorse 1.0', kind: 'video', effectId: 31 },
  { id: 'happyhorse-1.1', name: 'HappyHorse 1.1', kind: 'video', effectId: 32 },
];

export const getRetiredWorkspaceModel = (
  modelId: string | null | undefined
): RetiredWorkspaceModel | null =>
  (modelId &&
    RETIRED_WORKSPACE_MODELS.find(
      (model) => model.id === modelId || model.aliases?.includes(modelId)
    )) ||
  null;

export const getRetiredWorkspaceModelByEffectId = (
  effectId: number
): RetiredWorkspaceModel | null =>
  RETIRED_WORKSPACE_MODELS.find((model) => model.effectId === effectId) ?? null;
