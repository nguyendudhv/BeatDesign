/**
 * Genway model facts shared by the catalog (UI limits) and the server adapter
 * (request mapping). Browser-safe: data only.
 * Source: docs/api-genway-reference.md, section "Models".
 *
 * Reference role mapping:
 * - frames only: an "@ImageN as the first|last frame" prompt directive selects
 *   the roles; with no directive, images in order are `first_frame`, then
 *   `last_frame`.
 * - frames and references: the directive selects the frame roles and must cover
 *   every attached image; with no directive every image is `reference`. The two
 *   sets are never mixed in one job.
 * - motion control: the image is `first_frame`, the video is `motion`.
 */
export type GenwayOutputKey =
  | 'aspect'
  | 'resolution'
  | 'durationS'
  /** Only listed when the model accepts both true and false. */
  | 'audio'
  | 'quality'
  | 'orientation';

export type GenwayModelSpec = {
  /** Stable BeatDesign model id. */
  modelId: string;
  /** Numeric id persisted in generation history. */
  effectId: number;
  /** Model key sent to Genway. */
  genwayKey: string;
  kind: 'image' | 'video';
  outputKeys: readonly GenwayOutputKey[];
  /** Images accepted with role `reference`; 0 means the role is not accepted. */
  maxReferenceImages: number;
  /** 0 = no frame roles, 1 = first frame, 2 = first and last frame. */
  frames: 0 | 1 | 2;
  maxReferenceVideos: number;
  maxReferenceAudios: number;
  motionControl?: boolean;
  /** Set when the model's limit is under the workspace default. */
  maxPromptChars?: number;
};

type SpecInput = Pick<
  GenwayModelSpec,
  'modelId' | 'effectId' | 'genwayKey' | 'outputKeys'
> &
  Partial<GenwayModelSpec>;

const spec = (kind: GenwayModelSpec['kind'], input: SpecInput): GenwayModelSpec => ({
  maxReferenceImages: 0,
  frames: 0,
  maxReferenceVideos: 0,
  maxReferenceAudios: 0,
  ...input,
  kind,
});

const image = (input: SpecInput) => spec('image', input);
const video = (input: SpecInput) => spec('video', input);

const SIZED = ['aspect', 'resolution'] as const;
const QUALITY_ONLY = ['aspect', 'quality'] as const;
const CLIP = ['aspect', 'durationS', 'resolution'] as const;
const CLIP_WITH_AUDIO = [...CLIP, 'audio'] as const;
const MOTION = ['durationS', 'resolution', 'audio', 'orientation'] as const;

export const GENWAY_MODELS: readonly GenwayModelSpec[] = [
  image({ modelId: 'muse-image', effectId: 41, genwayKey: 'muse-image', outputKeys: ['aspect'], maxReferenceImages: 10 }),
  image({ modelId: 'nano-banana-pro', effectId: 6, genwayKey: 'nano-banana-pro', outputKeys: SIZED, maxReferenceImages: 6 }),
  image({ modelId: 'nano-banana-2', effectId: 25, genwayKey: 'nano-banana-2', outputKeys: SIZED, maxReferenceImages: 10 }),
  image({ modelId: 'nano-banana-2-lite', effectId: 26, genwayKey: 'nano-banana-2-lite', outputKeys: SIZED, maxReferenceImages: 14 }),
  image({ modelId: 'grok-imagine-image-2.0', effectId: 23, genwayKey: 'grok-image-2.0', outputKeys: ['aspect', 'quality', 'resolution'], maxReferenceImages: 5 }),
  image({ modelId: 'seedream-4.5', effectId: 42, genwayKey: 'seedream-4.5', outputKeys: SIZED, maxReferenceImages: 14 }),
  image({ modelId: 'seedream-5-lite', effectId: 36, genwayKey: 'seedream-5.0-lite', outputKeys: SIZED, maxReferenceImages: 14 }),
  image({ modelId: 'seedream-5-pro', effectId: 16, genwayKey: 'seedream-5.0-pro', outputKeys: SIZED, maxReferenceImages: 10 }),
  image({ modelId: 'seedream-5.5', effectId: 43, genwayKey: 'seedream-5.5', outputKeys: SIZED, maxReferenceImages: 10 }),
  image({ modelId: 'gpt-image-2.6-sunburst', effectId: 44, genwayKey: 'gpt-image-2.6-sunburst', outputKeys: QUALITY_ONLY, maxReferenceImages: 16 }),
  image({ modelId: 'gpt-image-2.6-flare', effectId: 45, genwayKey: 'gpt-image-2.6-flare', outputKeys: QUALITY_ONLY, maxReferenceImages: 16 }),

  video({ modelId: 'muse-video', effectId: 46, genwayKey: 'muse-video', outputKeys: CLIP, maxReferenceImages: 20, frames: 1, maxReferenceVideos: 5, maxReferenceAudios: 5 }),
  video({ modelId: 'veo-3.1-lite', effectId: 47, genwayKey: 'veo-3.1-lite', outputKeys: CLIP, frames: 2, maxPromptChars: 4000 }),
  video({ modelId: 'grok-imagine-video-1.5', effectId: 24, genwayKey: 'grok-video-1.5', outputKeys: CLIP_WITH_AUDIO, maxReferenceImages: 7, frames: 2 }),
  video({ modelId: 'kling-v4', effectId: 40, genwayKey: 'kling-4.0', outputKeys: CLIP, frames: 2 }),
  video({ modelId: 'kling-3', effectId: 10, genwayKey: 'kling-3.0', outputKeys: CLIP_WITH_AUDIO, frames: 2, maxPromptChars: 2500 }),
  video({ modelId: 'kling-2.6', effectId: 48, genwayKey: 'kling-2.6', outputKeys: CLIP_WITH_AUDIO, frames: 2, maxPromptChars: 2500 }),
  video({ modelId: 'kling-3-motion-control', effectId: 20, genwayKey: 'kling-motion-control-3.0', outputKeys: MOTION, frames: 1, maxReferenceVideos: 1, motionControl: true, maxPromptChars: 2500 }),
  video({ modelId: 'kling-2.6-motion-control', effectId: 19, genwayKey: 'kling-motion-control-2.6', outputKeys: MOTION, frames: 1, maxReferenceVideos: 1, motionControl: true, maxPromptChars: 2500 }),
  video({ modelId: 'seedance-2.5', effectId: 18, genwayKey: 'seedance-2.5', outputKeys: CLIP, maxReferenceImages: 16, frames: 2 }),
  video({ modelId: 'seedance-2.5-flash', effectId: 49, genwayKey: 'seedance-2.5-flash', outputKeys: CLIP, maxReferenceImages: 10, frames: 2 }),
  video({ modelId: 'seedance-2', effectId: 9, genwayKey: 'seedance-2.0', outputKeys: CLIP, maxReferenceImages: 9, frames: 2 }),
  video({ modelId: 'seedance-2-fast', effectId: 21, genwayKey: 'seedance-2.0-fast', outputKeys: CLIP_WITH_AUDIO, maxReferenceImages: 9, frames: 2 }),
  video({ modelId: 'seedance-2-mini', effectId: 22, genwayKey: 'seedance-2.0-mini', outputKeys: CLIP_WITH_AUDIO, maxReferenceImages: 9, frames: 2 }),
];

/** Accepts either the BeatDesign model id or the Genway key. */
export const getGenwayModelSpec = (id: string): GenwayModelSpec | null =>
  GENWAY_MODELS.find((model) => model.modelId === id || model.genwayKey === id) ??
  null;
