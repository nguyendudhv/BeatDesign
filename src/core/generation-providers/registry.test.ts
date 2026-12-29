import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { GENWAY_MODELS } from './genway-models';
import {
  getActiveGenerationProvider,
  getGenerationModelBinding,
  getGenerationModelDescriptor,
  getGenerationProvider,
  listGenerationModelDescriptors,
  validateGenerationModelInput,
} from './index';

test('Genway is the default provider behind stable logical model ids', () => {
  const provider = getActiveGenerationProvider();
  const binding = getGenerationModelBinding({ modelId: 'seedance-2' });

  assert.equal(provider.id, 'genway');
  assert.deepEqual(provider.supports, ['image', 'video']);
  assert.equal(binding?.effectId, 9);
  assert.equal(binding?.upstreamModelId, 'seedance-2.0');
  assert.equal(getGenerationProvider('beatapi'), null);
});

test('every Genway model is discoverable, and nothing else is', () => {
  assert.deepEqual(
    listGenerationModelDescriptors().map(({ id, kind }) => [id, kind]),
    GENWAY_MODELS.map(({ modelId, kind }) => [modelId, kind])
  );
});

test('model discovery exposes parameters and references without upstream keys', () => {
  const seedance = getGenerationModelDescriptor('seedance-2');

  assert.equal(seedance?.providerId, 'genway');
  assert.equal(seedance?.kind, 'video');
  assert.ok(seedance?.parameterSchema);
  assert.ok(seedance?.referenceSchema);
  assert.equal(JSON.stringify(seedance).includes('seedance-2.0'), false);
  assert.equal('effectId' in (seedance ?? {}), false);
  assert.equal('api' in (seedance ?? {}), false);
});

test('a Genway key names the same model as its workspace id', () => {
  assert.equal(getGenerationModelDescriptor('kling-3.0')?.id, 'kling-3');
  const { binding } = validateGenerationModelInput({
    modelId: 'kling-3.0',
    input: { prompt: 'A paper boat' },
  });
  assert.equal(binding.modelId, 'kling-3');
});

test('the default parameters of every model pass the provider mapping', async () => {
  const { buildGenwayJobRequest } = await import('@/core/adapters/genway-adapter');
  const references = {
    image_urls: ['https://media.example.com/a.png'],
    video_urls: ['https://media.example.com/a.mp4'],
  };
  for (const model of listGenerationModelDescriptors()) {
    const spec = GENWAY_MODELS.find(({ modelId }) => modelId === model.id);
    const request = buildGenwayJobRequest({
      model: model.id,
      input: {
        prompt: 'A paper boat',
        ...model.defaultParameters,
        ...(spec?.motionControl ? references : {}),
      },
    });
    assert.equal(request.model, spec?.genwayKey);
  }
});

test('the product catalog no longer owns provider ids or upload paths', () => {
  const source = readFileSync(
    new URL('../effects/effect-registry.ts', import.meta.url),
    'utf8'
  );

  assert.doesNotMatch(source, /^\s+effectId:\s*\d/m);
  assert.doesNotMatch(source, /^\s+uploadPath:\s*['"]/m);
  assert.doesNotMatch(source, /^\s+imageBucketName:\s*['"]/m);
});
