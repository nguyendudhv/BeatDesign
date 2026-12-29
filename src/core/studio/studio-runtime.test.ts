import assert from 'node:assert/strict';
import test from 'node:test';

import { GENWAY_MODELS } from '@/core/generation-providers/genway-models';

import {
  buildStudioEffectInput,
  getStudioModels,
} from './studio-runtime';

test('builds a text-to-image request from the shared effects registry', () => {
  const model = getStudioModels('image').find((item) => item.id === 'nano-banana-2');
  assert.ok(model);
  assert.deepEqual(
    buildStudioEffectInput({
      media: 'image',
      model,
      prompt: 'A premium perfume product shot',
      aspectRatio: '1:1',
    }),
    {
      prompt: 'A premium perfume product shot',
      aspect_ratio: '1:1',
      wmOutputQuality: '1k',
    }
  );
});

test('builds a text-to-video request without inventing a second backend', () => {
  const model = getStudioModels('video')[0];
  assert.ok(model);
  const input = buildStudioEffectInput({
    media: 'video',
    model,
    prompt: 'Slow cinematic camera move',
    aspectRatio: '16:9',
  });
  assert.equal(input.prompt, 'Slow cinematic camera move');
  assert.equal(input.generationType, undefined);
});

test('passes the chosen resolution and duration through the shared studio input', () => {
  const model = getStudioModels('video').find((item) => item.id === 'kling-v4');
  assert.ok(model);
  assert.deepEqual(
    buildStudioEffectInput({
      media: 'video',
      model,
      prompt: 'Coastal sunrise',
      aspectRatio: '1:1',
      outputQuality: '1080p',
      duration: '10s',
    }),
    {
      prompt: 'Coastal sunrise',
      aspect_ratio: '1:1',
      wmDuration: '10s',
      wmOutputQuality: '1080p',
    }
  );
});

test('Studio lists every model that works without a video input', () => {
  const ids = getStudioModels('video').map((model) => model.id);
  assert.deepEqual(
    GENWAY_MODELS.filter(
      ({ kind, modelId }) => kind === 'video' && !ids.includes(modelId)
    ).map(({ modelId }) => modelId),
    ['kling-3-motion-control', 'kling-2.6-motion-control']
  );
});
