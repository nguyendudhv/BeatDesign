import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGenwayJobRequest } from '@/core/adapters/genway-adapter';
import type { EffectMetadata } from '@/core/effects/client-api';
import { getRegisteredEffectById } from '@/core/effects/registered-effects';
import { getWorkspaceModelsByType } from '@/core/effects/workspace-models';
import { getGenwayModelSpec } from '@/core/generation-providers/genway-models';

import type { CanvasCard, CanvasDraftCard } from './canvas-types';
import {
  buildGenerationEffectInput,
  getSelectableModel,
} from './generation-controller';

const MODEL_ID = 'kling-3-motion-control';

const makeCard = (overrides: Partial<CanvasCard>): CanvasCard =>
  ({
    id: 'card',
    kind: 'asset',
    type: 'image',
    name: 'Character',
    url: 'https://media.example.com/character.png',
    prompt: '',
    referenceCardIds: [],
    workflowTemplateId: null,
    status: 'succeeded',
    error: null,
    modelId: '',
    aspectRatio: '16:9',
    outputQuality: '720p',
    duration: '5s',
    mode: 'quality',
    variant: 'standard',
    quality: 'standard',
    sourceGenerationId: null,
    ...overrides,
  }) as CanvasCard;

const image = makeCard({ id: 'image-1' });
const secondImage = makeCard({ id: 'image-2' });
const video = makeCard({
  id: 'video-1',
  type: 'video',
  url: 'https://media.example.com/motion.mp4',
});

const build = (
  overrides: Partial<
    Pick<
      CanvasDraftCard,
      'referenceCardIds' | 'sound' | 'characterOrientation'
    >
  >,
  modelId = MODEL_ID
) => {
  const spec = getGenwayModelSpec(modelId);
  const metadata = spec
    ? {
        [spec.modelId]: {
          inputSchema: getRegisteredEffectById(spec.effectId)?.inputSchema,
        } as EffectMetadata,
      }
    : {};
  return buildGenerationEffectInput({
    draftCard: makeCard({
      id: 'draft-1',
      kind: 'generation',
      type: 'video',
      name: 'Draft',
      url: null,
      prompt: 'Follow the dance.',
      modelId,
      status: 'idle',
      ...overrides,
    }) as CanvasDraftCard,
    canvasCards: {
      [image.id]: image,
      [secondImage.id]: secondImage,
      [video.id]: video,
    },
    imageModels: getWorkspaceModelsByType('ai-image'),
    videoModels: getWorkspaceModelsByType('ai-video'),
    metadataMap: metadata,
    runtimeMessages: {
      missingVideoUrl: 'missing',
      readVideoDurationFailed: 'duration',
      videoMetadataLoadFailed: 'metadata',
    },
    translate: (key) => key,
    loadVideoDurationSecondsImpl: async () => 6,
  });
};

test('a card with a removed model never selects a different one', async () => {
  const models = getWorkspaceModelsByType('ai-video');
  for (const id of ['happyhorse-1.0', 'veo-3.1', 'wan-3.0']) {
    assert.equal(getSelectableModel(models, id), null);
    await assert.rejects(build({}, id), { message: 'messages.retiredModel' });
  }
});

test('Motion Control sends one image, one clip and the measured clip length', async () => {
  const { input, modelId } = await build({
    referenceCardIds: [video.id, image.id],
    sound: false,
    characterOrientation: 'video',
  });

  assert.equal(modelId, MODEL_ID);
  assert.equal(input.sourceVideoDurationSeconds, 6);
  assert.equal(input.wmSound, false);
  assert.equal('wmDuration' in input, false);
  assert.deepEqual(buildGenwayJobRequest({ model: modelId, input }), {
    model: 'kling-motion-control-3.0',
    prompt: { positive: 'Follow the dance.' },
    references: [
      { role: 'first_frame', kind: 'image', url: image.url },
      { role: 'motion', kind: 'video', url: video.url },
    ],
    output: { resolution: '720p', audio: false, orientation: 'video' },
  });
});

test('Motion Control refuses any other set of references before upload', async () => {
  for (const referenceCardIds of [
    [],
    [image.id],
    [video.id],
    [image.id, secondImage.id],
    [image.id, secondImage.id, video.id],
  ]) {
    await assert.rejects(build({ referenceCardIds }), {
      message: 'messages.motionControlReferences',
    });
  }
});
