import assert from 'node:assert/strict';
import test from 'node:test';

import { GENWAY_MODELS } from '@/core/generation-providers/genway-models';

import { getWorkspaceMediaSchema } from './workspace-media';

const getSlots = (modelId: string) => {
  const schema = getWorkspaceMediaSchema(modelId);
  assert.ok(schema, modelId);
  return {
    image: schema.image.slots.map((slot) => slot.kind),
    video: schema.video.slots.map((slot) => slot.kind),
    audio: schema.audio.slots.map((slot) => slot.kind),
  };
};

test('reference limits come from the model facts', () => {
  for (const model of GENWAY_MODELS) {
    const schema = getWorkspaceMediaSchema(model.modelId);
    assert.equal(
      schema?.image.max,
      model.maxReferenceImages || model.frames,
      model.modelId
    );
    assert.equal(schema?.video.max, model.maxReferenceVideos, model.modelId);
    assert.equal(schema?.audio.max, model.maxReferenceAudios, model.modelId);
  }
});

test('models without reference images expose first and last frame slots', () => {
  for (const modelId of ['veo-3.1-lite', 'kling-v4', 'kling-3', 'kling-2.6']) {
    assert.deepEqual(getSlots(modelId), {
      image: ['first-frame', 'last-frame'],
      video: [],
      audio: [],
    });
  }
});

test('motion control takes one image and one motion video', () => {
  for (const modelId of ['kling-3-motion-control', 'kling-2.6-motion-control']) {
    assert.deepEqual(getSlots(modelId), {
      image: ['first-frame'],
      video: ['motion'],
      audio: [],
    });
  }
});

test('models that also take references keep generic image slots', () => {
  const { image } = getSlots('seedance-2');
  assert.equal(image.length, 9);
  assert.ok(image.every((kind) => kind === 'reference-image'));
});

test('an unknown model has no media schema', () => {
  assert.equal(getWorkspaceMediaSchema('veo-3.1'), null);
});
