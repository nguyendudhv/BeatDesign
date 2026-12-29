import assert from 'node:assert/strict';
import test from 'node:test';

import type { ProjectGenerationItem } from '@/core/effects/project-generations';

import { applyStudioHistoryItem } from './studio-draft';
import { getStudioModels, type StudioMedia } from './studio-runtime';

type ReusableItem = ProjectGenerationItem & { mediaType: StudioMedia };

const item = (
  overrides: Partial<ReusableItem> = {}
): ReusableItem => ({
  id: 'gen-1',
  status: 'succeeded',
  progress: null,
  prompt: 'A coastal village',
  modelId: 'nano-banana-2',
  modelName: 'Nano Banana 2',
  mediaType: 'image',
  resultUrl: 'https://media.example.com/out.png',
  resultText: null,
  paramsLabel: '9:16 · 1K',
  aspectRatio: '9:16',
  outputQuality: '1k',
  quality: null,
  sound: null,
  mode: null,
  duration: null,
  referenceImages: ['https://media.example.com/ref.png'],
  referenceVideos: [],
  error: null,
  createdAt: new Date().toISOString(),
  ...overrides,
});

const reuse = (overrides?: Partial<ReusableItem>) =>
  applyStudioHistoryItem({
    item: item(overrides),
    imageModels: getStudioModels('image'),
    videoModels: getStudioModels('video'),
  });

test('reuses a history item back into the studio composer draft', () => {
  const next = reuse();

  assert.equal(next.media, 'image');
  assert.equal(next.draft.prompt, 'A coastal village');
  assert.equal(next.draft.modelId, 'nano-banana-2');
  assert.equal(next.draft.aspectRatio, '9:16');
  assert.deepEqual(next.referenceUrls, ['https://media.example.com/ref.png']);
});

test('reuse carries the quality and sound of the earlier generation', () => {
  assert.equal(
    reuse({ modelId: 'gpt-image-2.6-flare', quality: 'high' }).draft.quality,
    'high'
  );
  assert.equal(
    reuse({
      mediaType: 'video',
      modelId: 'seedance-2-fast',
      outputQuality: '480p',
      sound: false,
    }).draft.sound,
    false
  );
});

test('reuse of a removed model starts a draft with accepted settings', () => {
  const { draft, media } = reuse({
    mediaType: 'video',
    modelId: 'veo-3.1',
    aspectRatio: 'adaptive',
    outputQuality: '4k',
    duration: '12s',
  });
  const model = getStudioModels('video').find(({ id }) => id === draft.modelId);

  assert.equal(media, 'video');
  assert.equal(draft.prompt, 'A coastal village');
  assert.ok(model?.supportedAspectRatios?.includes(draft.aspectRatio));
  assert.ok(model?.supportedOutputQualities?.includes(draft.outputQuality));
  assert.ok(model?.supportedDurations?.includes(draft.duration));
});
