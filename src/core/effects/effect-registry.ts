import { GENWAY_MODELS } from '@/core/generation-providers/genway-models';
import {
  getGenerationModelBindingByEffectId,
  resolveProviderUpstreamModel,
} from '@/core/generation-providers/registry';

export type WorkspaceRegistryType = 'ai-video' | 'ai-image';

type WorkspaceRegistryModelMode = 'quality' | 'fast' | 'lite';
type WorkspaceRegistryModelVariant = 'standard' | 'pro';
type WorkspaceRegistryDuration = `${number}s`;
type WorkspaceRegistryAspectRatio =
  | '16:9'
  | '21:9'
  | '4:3'
  | '5:4'
  | '9:16'
  | '9:21'
  | '3:4'
  | '1:1'
  | '1:4' | '1:8' | '4:1' | '8:1'
  | '1:2'
  | '2:1'
  | '1:3'
  | '3:1'
  | '2:3'
  | '3:2'
  | '4:5'
  | 'auto'
  | 'adaptive'
  | 'landscape'
  | 'portrait';
type WorkspaceRegistryQualityOption =
  | 'auto'
  | 'standard'
  | 'high'
  | 'low'
  | 'medium';
type WorkspaceRegistryAudioSetting = 'auto' | 'origin';
type WorkspaceRegistryLanguage = 'zh' | 'en';
type WorkspaceRegistryOutputQuality =
  | '1k'
  | '2k'
  | '3k'
  | '480p'
  | '720p'
  | '768p'
  | '1080p'
  | '4k'
  | 'std'
  | 'pro';
type WorkspaceRegistryReferenceType = 'image' | 'video';
export type WorkspaceRegistryBackgroundSource = 'input_image' | 'input_video';
export type WorkspaceRegistryCharacterOrientation = 'image' | 'video';

export type WorkspaceModelMode = WorkspaceRegistryModelMode;
export type WorkspaceModelVariant = WorkspaceRegistryModelVariant;
export type WorkspaceDuration = WorkspaceRegistryDuration;
export type WorkspaceAspectRatio = WorkspaceRegistryAspectRatio;
export type WorkspaceQualityOption = WorkspaceRegistryQualityOption;
export type WorkspaceAudioSetting = WorkspaceRegistryAudioSetting;
export type WorkspaceLanguage = WorkspaceRegistryLanguage;
export type WorkspaceOutputQuality = WorkspaceRegistryOutputQuality;

export type WorkspaceEffectRegistryAliasDefaults = {
  defaultMode?: WorkspaceRegistryModelMode;
  defaultVariant?: WorkspaceRegistryModelVariant;
};

/**
 * Narrows the options of a model while a condition holds, for providers that
 * accept some values only together with others.
 */
export type WorkspaceModelSettingRule = {
  when:
    | 'sound-on'
    /** Two images: the second one becomes the last frame. */
    | 'last-frame'
    /** Any image that is not a lone first frame. */
    | 'reference-or-last-frame';
  outputQualities?: WorkspaceRegistryOutputQuality[];
  /** The only sound value accepted; the toggle is hidden while it applies. */
  sound?: boolean;
};

export type WorkspaceEffectRegistryEntry = {
  id: string;
  name: string;
  workspaceType: WorkspaceRegistryType;
  defaultMode?: WorkspaceRegistryModelMode;
  modeOptions?: WorkspaceRegistryModelMode[];
  defaultVariant?: WorkspaceRegistryModelVariant;
  variantOptions?: WorkspaceRegistryModelVariant[];
  defaultDuration?: WorkspaceRegistryDuration;
  supportedDurations?: WorkspaceRegistryDuration[];
  defaultAspectRatio?: WorkspaceRegistryAspectRatio;
  supportedAspectRatios?: WorkspaceRegistryAspectRatio[];
  defaultOutputQuality?: WorkspaceRegistryOutputQuality;
  supportedOutputQualities?: WorkspaceRegistryOutputQuality[];
  defaultQuality?: WorkspaceRegistryQualityOption;
  qualityOptions?: WorkspaceRegistryQualityOption[];
  defaultAudioSetting?: WorkspaceRegistryAudioSetting;
  audioSettingOptions?: WorkspaceRegistryAudioSetting[];
  defaultLanguage?: WorkspaceRegistryLanguage;
  supportedLanguages?: WorkspaceRegistryLanguage[];
  defaultCharacterOrientation?: WorkspaceRegistryCharacterOrientation;
  characterOrientationOptions?: WorkspaceRegistryCharacterOrientation[];
  defaultBackgroundSource?: WorkspaceRegistryBackgroundSource;
  backgroundSourceOptions?: WorkspaceRegistryBackgroundSource[];
  /** Set only when the model can be generated both with and without sound. */
  defaultSound?: boolean;
  settingRules?: WorkspaceModelSettingRule[];
  requiresSourceVideoDuration?: boolean;
  requiresImageInput?: boolean;
  requiresVideoInput?: boolean;
  supportsSeed?: boolean;
  referenceInputDefaultsByType?: Partial<
    Record<
      WorkspaceRegistryReferenceType,
      {
        backgroundSource?: WorkspaceRegistryBackgroundSource;
        characterOrientation?: WorkspaceRegistryCharacterOrientation;
      }
    >
  >;
  modelAliases?: string[];
  aliasDefaults?: Record<string, WorkspaceEffectRegistryAliasDefaults>;
};

const durationRange = (from: number, to: number): WorkspaceRegistryDuration[] =>
  Array.from(
    { length: to - from + 1 },
    (_, index) => `${from + index}s` as WorkspaceRegistryDuration
  );

const NANO_BANANA_ASPECT_RATIOS: WorkspaceRegistryAspectRatio[] = [
  '1:1',
  '16:9',
  '9:16',
  '4:3',
  '3:4',
  '3:2',
  '2:3',
  '21:9',
  '4:5',
  '5:4',
];
const WIDE_IMAGE_ASPECT_RATIOS: WorkspaceRegistryAspectRatio[] = [
  '1:1',
  '4:3',
  '3:4',
  '16:9',
  '9:16',
  '3:2',
  '2:3',
  '21:9',
];
const LANDSCAPE_PORTRAIT: WorkspaceRegistryAspectRatio[] = ['16:9', '9:16'];
const LANDSCAPE_PORTRAIT_SQUARE: WorkspaceRegistryAspectRatio[] = [
  '16:9',
  '9:16',
  '1:1',
];

/**
 * The clip sets the length of a motion control job, so no duration is offered.
 */
const MOTION_CONTROL_OPTIONS = {
  defaultOutputQuality: '720p',
  supportedOutputQualities: ['720p'],
  defaultCharacterOrientation: 'video',
  characterOrientationOptions: ['video'],
  defaultSound: true,
  requiresSourceVideoDuration: true,
  requiresImageInput: true,
  requiresVideoInput: true,
  referenceInputDefaultsByType: {
    video: { characterOrientation: 'video' },
  },
} satisfies Partial<WorkspaceEffectRegistryEntry>;

/**
 * User-facing option catalog, in picker order. Values and defaults follow the
 * "Models" section of docs/api-genway-reference.md. Reference limits come from
 * GENWAY_MODELS instead of being repeated here.
 */
const WORKSPACE_EFFECT_REGISTRY_ENTRIES: readonly WorkspaceEffectRegistryEntry[] =
  [
    {
      id: 'nano-banana-pro',
      name: 'Nano Banana Pro',
      workspaceType: 'ai-image',
      defaultAspectRatio: '1:1',
      supportedAspectRatios: NANO_BANANA_ASPECT_RATIOS,
      defaultOutputQuality: '1k',
      supportedOutputQualities: ['1k', '2k', '4k'],
      modelAliases: ['nanobananapro'],
    },
    {
      id: 'nano-banana-2',
      name: 'Nano Banana 2',
      workspaceType: 'ai-image',
      defaultAspectRatio: '1:1',
      supportedAspectRatios: NANO_BANANA_ASPECT_RATIOS,
      defaultOutputQuality: '1k',
      supportedOutputQualities: ['1k', '2k', '4k'],
      modelAliases: ['nanobanana2'],
    },
    {
      id: 'nano-banana-2-lite',
      name: 'Nano Banana 2 Lite',
      workspaceType: 'ai-image',
      defaultAspectRatio: '1:1',
      supportedAspectRatios: NANO_BANANA_ASPECT_RATIOS,
      defaultOutputQuality: '1k',
      supportedOutputQualities: ['1k'],
      modelAliases: ['nanobanana2lite'],
    },
    {
      id: 'muse-image',
      name: 'Muse Image',
      workspaceType: 'ai-image',
      defaultAspectRatio: '1:1',
      supportedAspectRatios: WIDE_IMAGE_ASPECT_RATIOS,
    },
    {
      id: 'gpt-image-2.6-sunburst',
      name: 'GPT Image 2.6 Sunburst',
      workspaceType: 'ai-image',
      defaultAspectRatio: '1:1',
      supportedAspectRatios: ['1:1', '3:2', '2:3'],
      defaultQuality: 'auto',
      qualityOptions: ['auto', 'low', 'medium', 'high'],
    },
    {
      id: 'gpt-image-2.6-flare',
      name: 'GPT Image 2.6 Flare',
      workspaceType: 'ai-image',
      defaultAspectRatio: '1:1',
      supportedAspectRatios: ['1:1', '3:2', '2:3'],
      defaultQuality: 'auto',
      qualityOptions: ['auto', 'low', 'medium', 'high'],
    },
    {
      id: 'seedream-5.5',
      name: 'Seedream 5.5',
      workspaceType: 'ai-image',
      defaultAspectRatio: '1:1',
      supportedAspectRatios: ['1:1', '16:9', '9:16'],
      defaultOutputQuality: '2k',
      supportedOutputQualities: ['1k', '2k'],
    },
    {
      id: 'seedream-5-pro',
      name: 'Seedream 5.0 Pro',
      workspaceType: 'ai-image',
      defaultAspectRatio: '1:1',
      supportedAspectRatios: ['1:1', '16:9', '9:16'],
      defaultOutputQuality: '2k',
      supportedOutputQualities: ['1k', '2k'],
    },
    {
      id: 'seedream-5-lite',
      name: 'Seedream 5.0 Lite',
      workspaceType: 'ai-image',
      defaultAspectRatio: '1:1',
      supportedAspectRatios: WIDE_IMAGE_ASPECT_RATIOS,
      defaultOutputQuality: '2k',
      supportedOutputQualities: ['2k', '3k', '4k'],
    },
    {
      id: 'seedream-4.5',
      name: 'Seedream 4.5',
      workspaceType: 'ai-image',
      defaultAspectRatio: '1:1',
      supportedAspectRatios: WIDE_IMAGE_ASPECT_RATIOS,
      defaultOutputQuality: '2k',
      supportedOutputQualities: ['2k', '4k'],
    },
    {
      id: 'grok-imagine-image-2.0',
      name: 'Grok Imagine Image 2.0',
      workspaceType: 'ai-image',
      defaultAspectRatio: 'auto',
      supportedAspectRatios: ['auto', '1:1', '16:9', '9:16', '4:3'],
      defaultOutputQuality: '1k',
      supportedOutputQualities: ['1k', '2k'],
      defaultQuality: 'auto',
      qualityOptions: ['auto', 'low', 'medium'],
    },
    {
      id: 'seedance-2',
      name: 'Seedance 2.0',
      workspaceType: 'ai-video',
      defaultDuration: '5s',
      supportedDurations: ['4s', '5s', '10s'],
      defaultAspectRatio: '16:9',
      supportedAspectRatios: LANDSCAPE_PORTRAIT,
      defaultOutputQuality: '720p',
      supportedOutputQualities: ['480p', '720p'],
      modelAliases: ['seedance20'],
    },
    {
      id: 'seedance-2-fast',
      name: 'Seedance 2.0 Fast',
      workspaceType: 'ai-video',
      defaultDuration: '5s',
      supportedDurations: durationRange(4, 10),
      defaultAspectRatio: '16:9',
      supportedAspectRatios: LANDSCAPE_PORTRAIT_SQUARE,
      defaultOutputQuality: '720p',
      supportedOutputQualities: ['480p', '720p'],
      defaultSound: true,
      modelAliases: ['seedance20fast'],
    },
    {
      id: 'seedance-2-mini',
      name: 'Seedance 2.0 Mini',
      workspaceType: 'ai-video',
      defaultDuration: '5s',
      supportedDurations: durationRange(4, 10),
      defaultAspectRatio: '16:9',
      supportedAspectRatios: LANDSCAPE_PORTRAIT_SQUARE,
      defaultOutputQuality: '720p',
      supportedOutputQualities: ['480p', '720p'],
      defaultSound: true,
      modelAliases: ['seedance20mini'],
    },
    {
      id: 'seedance-2.5',
      name: 'Seedance 2.5',
      workspaceType: 'ai-video',
      defaultDuration: '5s',
      supportedDurations: ['4s', '5s', '10s'],
      defaultAspectRatio: '16:9',
      supportedAspectRatios: LANDSCAPE_PORTRAIT,
      defaultOutputQuality: '720p',
      supportedOutputQualities: ['480p', '720p'],
    },
    {
      id: 'seedance-2.5-flash',
      name: 'Seedance 2.5 Flash',
      workspaceType: 'ai-video',
      defaultDuration: '5s',
      supportedDurations: ['4s', '5s', '10s'],
      defaultAspectRatio: '16:9',
      supportedAspectRatios: LANDSCAPE_PORTRAIT,
      defaultOutputQuality: '720p',
      supportedOutputQualities: ['480p', '720p'],
    },
    {
      id: 'muse-video',
      name: 'Muse Video',
      workspaceType: 'ai-video',
      defaultDuration: '10s',
      supportedDurations: durationRange(4, 10),
      defaultAspectRatio: '16:9',
      supportedAspectRatios: ['16:9', '9:16', '1:1', '21:9', '4:3', '3:4'],
      defaultOutputQuality: '720p',
      supportedOutputQualities: ['720p'],
    },
    {
      id: 'veo-3.1-lite',
      name: 'Veo 3.1 Lite',
      workspaceType: 'ai-video',
      defaultDuration: '8s',
      supportedDurations: ['8s'],
      defaultAspectRatio: '16:9',
      supportedAspectRatios: LANDSCAPE_PORTRAIT,
      defaultOutputQuality: '720p',
      supportedOutputQualities: ['720p'],
    },
    {
      id: 'kling-v4',
      name: 'Kling 4.0',
      workspaceType: 'ai-video',
      defaultDuration: '5s',
      supportedDurations: ['3s', '5s', '10s'],
      defaultAspectRatio: '16:9',
      supportedAspectRatios: LANDSCAPE_PORTRAIT_SQUARE,
      defaultOutputQuality: '720p',
      supportedOutputQualities: ['720p', '1080p'],
    },
    {
      id: 'kling-3',
      name: 'Kling 3.0',
      workspaceType: 'ai-video',
      defaultDuration: '5s',
      supportedDurations: ['5s', '8s', '10s'],
      defaultAspectRatio: '16:9',
      supportedAspectRatios: LANDSCAPE_PORTRAIT,
      defaultOutputQuality: '720p',
      supportedOutputQualities: ['720p', '1080p'],
      defaultSound: false,
      modelAliases: ['kling30'],
    },
    {
      id: 'kling-2.6',
      name: 'Kling 2.6',
      workspaceType: 'ai-video',
      defaultDuration: '5s',
      supportedDurations: ['5s', '10s'],
      defaultAspectRatio: '16:9',
      supportedAspectRatios: LANDSCAPE_PORTRAIT,
      defaultOutputQuality: '720p',
      supportedOutputQualities: ['720p', '1080p'],
      defaultSound: false,
      settingRules: [
        { when: 'sound-on', outputQualities: ['1080p'] },
        { when: 'last-frame', outputQualities: ['1080p'], sound: false },
      ],
    },
    {
      id: 'grok-imagine-video-1.5',
      name: 'Grok Imagine Video 1.5',
      workspaceType: 'ai-video',
      defaultDuration: '8s',
      supportedDurations: ['5s', '6s', '8s', '10s', '12s', '15s'],
      defaultAspectRatio: '16:9',
      supportedAspectRatios: LANDSCAPE_PORTRAIT_SQUARE,
      defaultOutputQuality: '480p',
      supportedOutputQualities: ['480p', '720p', '1080p'],
      defaultSound: true,
      settingRules: [
        {
          when: 'reference-or-last-frame',
          outputQualities: ['480p', '720p'],
        },
      ],
    },
    {
      id: 'kling-3-motion-control',
      name: 'Kling 3.0 Motion Control',
      workspaceType: 'ai-video',
      ...MOTION_CONTROL_OPTIONS,
      modelAliases: ['kling3motioncontrol', 'kling30motioncontrol'],
    },
    {
      id: 'kling-2.6-motion-control',
      name: 'Kling 2.6 Motion Control',
      workspaceType: 'ai-video',
      ...MOTION_CONTROL_OPTIONS,
      modelAliases: ['kling26motioncontrol'],
    },
  ];

const GENWAY_KEY_BY_MODEL_ID = new Map(
  GENWAY_MODELS.map((model) => [model.modelId, model.genwayKey])
);

/** The provider's own model key is an alias, so Agents may use either name. */
export const WORKSPACE_EFFECT_REGISTRY: readonly WorkspaceEffectRegistryEntry[] =
  WORKSPACE_EFFECT_REGISTRY_ENTRIES.map((entry) => {
    const genwayKey = GENWAY_KEY_BY_MODEL_ID.get(entry.id);
    return genwayKey && genwayKey !== entry.id
      ? { ...entry, modelAliases: [...(entry.modelAliases ?? []), genwayKey] }
      : entry;
  });

const WORKSPACE_EFFECT_REGISTRY_BY_ID = new Map(
  WORKSPACE_EFFECT_REGISTRY.map((entry) => [entry.id, entry])
);

const WORKSPACE_EFFECT_REGISTRY_BY_ALIAS = new Map(
  WORKSPACE_EFFECT_REGISTRY.flatMap((entry) =>
    (entry.modelAliases ?? []).map((alias) => [alias, entry] as const)
  )
);

export const getWorkspaceEffectRegistryEntry = (
  modelId: string
): WorkspaceEffectRegistryEntry | null =>
  WORKSPACE_EFFECT_REGISTRY_BY_ID.get(modelId) ??
  WORKSPACE_EFFECT_REGISTRY_BY_ALIAS.get(modelId) ??
  null;

export const getWorkspaceEffectRegistryEntryByEffectId = (
  effectId: number,
  providerId?: string
): WorkspaceEffectRegistryEntry | null => {
  const binding = getGenerationModelBindingByEffectId({ effectId, providerId });
  return binding ? getWorkspaceEffectRegistryEntry(binding.modelId) : null;
};

export const resolveWorkspaceEffectProviderModelVariant = ({
  modelId,
  variant,
}: {
  modelId: string;
  variant?: WorkspaceRegistryModelVariant | null;
}): string => {
  return resolveProviderUpstreamModel({ modelId, variant });
};

export const getWorkspaceEffectReferenceInputDefaults = ({
  modelId,
  referenceType,
}: {
  modelId: string;
  referenceType?: WorkspaceRegistryReferenceType | null;
}) => {
  const entry = getWorkspaceEffectRegistryEntry(modelId);
  if (!entry || !referenceType) {
    return null;
  }

  return entry.referenceInputDefaultsByType?.[referenceType] ?? null;
};

export const getWorkspaceEffectRegistryEntriesByType = (
  workspaceType: WorkspaceRegistryType
): WorkspaceEffectRegistryEntry[] =>
  WORKSPACE_EFFECT_REGISTRY.filter(
    (entry) => entry.workspaceType === workspaceType
  );
