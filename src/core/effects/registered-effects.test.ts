import assert from 'node:assert/strict';
import test from 'node:test';

import { GENWAY_MODELS } from '@/core/generation-providers/genway-models';

import { getEffectById, getEffectsByIds } from './effects';
import { getRegisteredEffectById } from './registered-effects';
import { VIDEO_ANALYSIS_EFFECT_ID } from './video-analysis';

const getInputFields = (effectId: number) =>
  Object.keys(
    (getRegisteredEffectById(effectId)?.inputSchema ?? {}) as Record<
      string,
      unknown
    >
  ).sort();

const getValues = (effectId: number, field: string) =>
  (
    getRegisteredEffectById(effectId)?.inputSchema as Record<
      string,
      { values?: string[] }
    >
  )[field]?.values;

test('every Genway model resolves to its upstream key from the code registry', async () => {
  for (const model of GENWAY_MODELS) {
    const effect = await getEffectById(model.effectId);
    assert.equal(effect?.model, model.genwayKey);
    assert.equal(effect?.provider, 'genway');
    assert.equal(effect?.type, model.kind === 'image' ? 2 : 1, model.modelId);
  }
});

test('removed models and video analysis have no registered effect', async () => {
  for (const effectId of [1, 5, 12, 17, 27, 37, VIDEO_ANALYSIS_EFFECT_ID]) {
    assert.equal(await getEffectById(effectId), null, String(effectId));
  }
  const effects = await getEffectsByIds([6, 15, 17, 9, 6]);
  assert.deepEqual(effects.map((effect) => effect.model).sort(), [
    'nano-banana-pro',
    'seedance-2.0',
  ]);
});

test('input fields follow what each model accepts', () => {
  assert.deepEqual(getInputFields(9), [
    'aspect_ratio',
    'image_urls',
    'prompt',
    'wmDuration',
    'wmOutputQuality',
  ]);
  assert.deepEqual(getInputFields(46), [
    'aspect_ratio',
    'audio_urls',
    'image_urls',
    'prompt',
    'video_urls',
    'wmDuration',
    'wmOutputQuality',
  ]);
  assert.deepEqual(getInputFields(44), [
    'aspect_ratio',
    'image_urls',
    'prompt',
    'quality',
  ]);
});

test('a sound field exists only for models with an audio toggle', () => {
  const withSound = GENWAY_MODELS.filter(({ effectId }) =>
    getInputFields(effectId).includes('wmSound')
  ).map(({ modelId }) => modelId);

  assert.deepEqual(
    withSound,
    GENWAY_MODELS.filter(({ outputKeys }) => outputKeys.includes('audio')).map(
      ({ modelId }) => modelId
    )
  );
});

test('motion control reads its length from the clip and follows the video', () => {
  for (const effectId of [19, 20]) {
    const fields = getInputFields(effectId);
    for (const field of [
      'characterOrientation',
      'image_urls',
      'sourceVideoDurationSeconds',
      'video_urls',
      'wmSound',
    ]) {
      assert.ok(fields.includes(field), field);
    }
    assert.equal(fields.includes('wmDuration'), false);
    assert.equal(fields.includes('aspect_ratio'), false);
    assert.deepEqual(getValues(effectId, 'characterOrientation'), ['video']);
  }
});
