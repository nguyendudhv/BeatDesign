import {
  GENWAY_MODELS,
  type GenwayModelSpec,
} from '@/core/generation-providers/genway-models';

import { getWorkspaceEffectRegistryEntry } from './effect-registry';

export type WorkspaceMediaCategory = 'image' | 'video' | 'audio';

export type WorkspaceMediaSlotKind =
  | 'reference-image'
  | 'first-frame'
  | 'last-frame'
  | 'reference-video'
  | 'motion'
  | 'source-video'
  | 'first-clip'
  | 'reference-audio'
  | 'driving-audio';

export type WorkspaceMediaSlot = {
  kind: WorkspaceMediaSlotKind;
};

export type WorkspaceMediaSection = {
  max: number;
  slots: WorkspaceMediaSlot[];
};

export type WorkspaceMediaSchema = {
  image: WorkspaceMediaSection;
  video: WorkspaceMediaSection;
  audio: WorkspaceMediaSection;
};

export type WorkspaceMediaSlotUrls = Array<string | null>;

const createSection = (slots: WorkspaceMediaSlot[]): WorkspaceMediaSection => ({
  max: slots.length,
  slots,
});

const repeatSlots = (
  kind: WorkspaceMediaSlotKind,
  count: number
): WorkspaceMediaSlot[] => Array.from({ length: count }, () => ({ kind }));

const FRAME_SLOTS: WorkspaceMediaSlot[] = [
  { kind: 'first-frame' },
  { kind: 'last-frame' },
];

/**
 * Models that take reference images also take frames through a prompt directive,
 * so their slots stay generic. Frame slots describe models that only take frames.
 */
const toMediaSchema = (model: GenwayModelSpec): WorkspaceMediaSchema => ({
  image: createSection(
    model.maxReferenceImages > 0
      ? repeatSlots('reference-image', model.maxReferenceImages)
      : FRAME_SLOTS.slice(0, model.frames)
  ),
  video: createSection(
    repeatSlots(
      model.motionControl ? 'motion' : 'reference-video',
      model.maxReferenceVideos
    )
  ),
  audio: createSection(
    repeatSlots('reference-audio', model.maxReferenceAudios)
  ),
});

const WORKSPACE_MEDIA_SCHEMAS = new Map(
  GENWAY_MODELS.map((model) => [model.modelId, toMediaSchema(model)])
);

export const isAppendMediaSection = (section: WorkspaceMediaSection) =>
  section.slots.length > 0 &&
  section.slots.every(
    (slot) =>
      slot.kind === 'reference-image' ||
      slot.kind === 'reference-video' ||
      slot.kind === 'reference-audio'
  );

export const appendItemsToAvailableSlots = <T>({
  current,
  incoming,
  limit,
}: {
  current: Array<T | null>;
  incoming: T[];
  limit: number;
}):
  | { ok: true; next: Array<T | null> }
  | { ok: false; next: Array<T | null>; availableSlots: number } => {
  const next = current.slice(0, limit);
  const availableSlots = Array.from({ length: limit }).filter(
    (_, index) => (next[index] ?? null) === null
  ).length;

  if (incoming.length === 0) {
    return { ok: true, next };
  }

  if (limit <= 0 || incoming.length > availableSlots) {
    return {
      ok: false,
      next,
      availableSlots,
    };
  }

  const openIndexes = Array.from({ length: limit }).flatMap((_, index) =>
    (next[index] ?? null) === null ? [index] : []
  );

  for (const [offset, item] of incoming.entries()) {
    const openIndex = openIndexes[offset];
    if (openIndex === undefined) {
      break;
    }
    next[openIndex] = item;
  }

  return { ok: true, next };
};

export const getWorkspaceMediaSchema = (
  modelId: string
): WorkspaceMediaSchema | null =>
  WORKSPACE_MEDIA_SCHEMAS.get(
    getWorkspaceEffectRegistryEntry(modelId)?.id ?? modelId
  ) ?? null;

const flattenUrls = (
  slots: WorkspaceMediaSlot[],
  values: WorkspaceMediaSlotUrls
): string[] =>
  slots.flatMap((_, index) => {
    const value = values[index];
    return typeof value === 'string' && value.trim() ? [value.trim()] : [];
  });

export const buildWorkspaceMediaInput = ({
  mediaSchema,
  imageSlotUrls,
  videoSlotUrls,
  audioSlotUrls,
}: {
  modelId: string;
  mediaSchema: WorkspaceMediaSchema;
  imageSlotUrls: WorkspaceMediaSlotUrls;
  videoSlotUrls: WorkspaceMediaSlotUrls;
  audioSlotUrls: WorkspaceMediaSlotUrls;
}) => {
  return {
    imageUrls: flattenUrls(mediaSchema.image.slots, imageSlotUrls),
    videoUrls: flattenUrls(mediaSchema.video.slots, videoSlotUrls),
    audioUrls: flattenUrls(mediaSchema.audio.slots, audioSlotUrls),
  };
};
