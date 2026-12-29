import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';

import { GENWAY_MODELS } from '@/core/generation-providers/genway-models';

import { getModelIconPathByModelId } from './model-icons';

test('all Kling models reuse the verified Kling SVG', () => {
  for (const modelId of [
    'kling-3',
    'kling-2.6-motion-control',
    'kling-3-motion-control',
  ]) {
    assert.equal(
      getModelIconPathByModelId(modelId),
      '/model-icons/kling-color.svg'
    );
  }
});

test('Grok Imagine image and video models reuse the Grok SVG', () => {
  for (const modelId of [
    'grok-imagine-image-2.0',
    'grok-imagine-video-1.5',
  ]) {
    assert.equal(getModelIconPathByModelId(modelId), '/model-icons/grok.svg');
  }
});

test('every offered model outside the Muse family has an icon file', () => {
  for (const { modelId, genwayKey } of GENWAY_MODELS) {
    const path = getModelIconPathByModelId(modelId);
    assert.equal(getModelIconPathByModelId(genwayKey), path, genwayKey);
    if (modelId.startsWith('muse-')) {
      assert.equal(path, null, modelId);
      continue;
    }
    assert.ok(path, modelId);
    assert.ok(
      existsSync(new URL(`../../../public${path}`, import.meta.url)),
      path
    );
  }
});

test('saved results of removed models keep their icon', () => {
  assert.equal(
    getModelIconPathByModelId('veo-3.1'),
    '/model-icons/google-color.svg'
  );
  assert.equal(
    getModelIconPathByModelId('nano-banana'),
    '/model-icons/nanobanana-color.svg'
  );
  assert.equal(getModelIconPathByModelId('unknown-model'), null);
});
