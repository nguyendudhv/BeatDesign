import assert from 'node:assert/strict';
import test from 'node:test';

import { GENWAY_MODELS } from '@/core/generation-providers/genway-models';

import {
  findWorkspaceModelOption,
  getCanonicalWorkspaceModelId,
  getDefaultSelectableWorkspaceModel,
  getWorkspaceModelsByType,
  getWorkspaceModelSettingOptions,
} from './workspace-models';

const allModels = () => [
  ...getWorkspaceModelsByType('ai-image'),
  ...getWorkspaceModelsByType('ai-video'),
];

const getModel = (id: string) => {
  const model = findWorkspaceModelOption(allModels(), id);
  assert.ok(model, id);
  return model;
};

const getOptions = (
  modelId: string,
  input: { sound?: boolean; images?: number; prompt?: string } = {}
) =>
  getWorkspaceModelSettingOptions({
    model: getModel(modelId),
    sound: input.sound,
    imageReferenceCount: input.images ?? 0,
    prompt: input.prompt ?? 'A paper boat',
  });

test('the workspace offers exactly the Genway models', () => {
  for (const [type, kind] of [
    ['ai-image', 'image'],
    ['ai-video', 'video'],
  ] as const) {
    assert.deepEqual(
      getWorkspaceModelsByType(type)
        .map((model) => model.id)
        .sort(),
      GENWAY_MODELS.filter((model) => model.kind === kind)
        .map((model) => model.modelId)
        .sort()
    );
  }
});

test('Genway keys and earlier canvas ids resolve to the workspace model id', () => {
  for (const model of GENWAY_MODELS) {
    assert.equal(getCanonicalWorkspaceModelId(model.genwayKey), model.modelId);
    assert.equal(getModel(model.genwayKey).id, model.modelId);
  }
  for (const [alias, id] of [
    ['nanobananapro', 'nano-banana-pro'],
    ['nanobanana2', 'nano-banana-2'],
    ['nanobanana2lite', 'nano-banana-2-lite'],
    ['seedance20', 'seedance-2'],
    ['seedance20fast', 'seedance-2-fast'],
    ['seedance20mini', 'seedance-2-mini'],
    ['kling30', 'kling-3'],
    ['kling26motioncontrol', 'kling-2.6-motion-control'],
    ['kling30motioncontrol', 'kling-3-motion-control'],
  ] as const) {
    assert.equal(getCanonicalWorkspaceModelId(alias), id);
  }
});

test('a removed model never resolves to an offered one', () => {
  for (const id of ['veo-3.1', 'veo31', 'gpt-image-2', 'wan-3.0', 'nano-banana']) {
    assert.equal(findWorkspaceModelOption(allModels(), id), null, id);
  }
});

test('the default image and video models are offered', () => {
  assert.equal(
    getDefaultSelectableWorkspaceModel('ai-image')?.id,
    'nano-banana-pro'
  );
  assert.equal(getDefaultSelectableWorkspaceModel('ai-video')?.id, 'seedance-2');
});

test('every default is one of the options of its model', () => {
  for (const model of allModels()) {
    for (const [fallback, options] of [
      [model.defaultAspectRatio, model.supportedAspectRatios],
      [model.defaultDuration, model.supportedDurations],
      [model.defaultOutputQuality, model.supportedOutputQualities],
      [model.defaultQuality, model.qualityOptions],
      [model.defaultCharacterOrientation, model.characterOrientationOptions],
    ] as const) {
      assert.equal(
        fallback !== undefined,
        options !== undefined,
        `${model.id} has a default without options, or options without a default`
      );
      if (fallback) {
        assert.ok(
          (options as readonly string[]).includes(fallback),
          `${model.id}: ${fallback}`
        );
      }
    }
  }
});

test('option pickers list the values Genway documents', () => {
  const pick = (id: string) => {
    const model = getModel(id);
    return {
      aspect: model.supportedAspectRatios,
      resolution: model.supportedOutputQualities,
      duration: model.supportedDurations,
      quality: model.qualityOptions,
      sound: model.defaultSound,
    };
  };

  assert.deepEqual(pick('grok-imagine-image-2.0'), {
    aspect: ['auto', '1:1', '16:9', '9:16', '4:3'],
    resolution: ['1k', '2k'],
    duration: undefined,
    quality: ['auto', 'low', 'medium'],
    sound: undefined,
  });
  assert.deepEqual(pick('seedream-5-lite').resolution, ['2k', '3k', '4k']);
  assert.deepEqual(pick('kling-v4'), {
    aspect: ['16:9', '9:16', '1:1'],
    resolution: ['720p', '1080p'],
    duration: ['3s', '5s', '10s'],
    quality: undefined,
    sound: undefined,
  });
  assert.deepEqual(pick('grok-imagine-video-1.5'), {
    aspect: ['16:9', '9:16', '1:1'],
    resolution: ['480p', '720p', '1080p'],
    duration: ['5s', '6s', '8s', '10s', '12s', '15s'],
    quality: undefined,
    sound: true,
  });
  assert.deepEqual(pick('veo-3.1-lite').duration, ['8s']);
  // Genway's model list, not its API reference, which still says up to 30 s.
  assert.deepEqual(pick('muse-video').duration, [
    '4s', '5s', '6s', '7s', '8s', '9s', '10s',
  ]);
});

test('Kling 2.6 offers sound and resolution only in accepted combinations', () => {
  assert.deepEqual(getOptions('kling-2.6'), {
    outputQualities: ['720p', '1080p'],
    soundOptions: [true, false],
  });
  assert.deepEqual(
    getOptions('kling-2.6', { sound: true }).outputQualities,
    ['1080p']
  );
  assert.deepEqual(getOptions('kling-2.6', { images: 2 }), {
    outputQualities: ['1080p'],
    soundOptions: [false],
  });
});

test('Grok video offers 1080p only for text or a lone first frame', () => {
  const resolutions = (images: number, prompt?: string) =>
    getOptions('grok-imagine-video-1.5', { images, prompt }).outputQualities;

  assert.deepEqual(resolutions(0), ['480p', '720p', '1080p']);
  assert.deepEqual(resolutions(1), ['480p', '720p']);
  for (const prompt of [
    'Use @Image1 as the first frame.',
    '@image1 as first frame, slow pan',
  ]) {
    assert.deepEqual(resolutions(1, prompt), ['480p', '720p', '1080p']);
  }
  assert.deepEqual(resolutions(2, 'Use @Image1 as the first frame.'), [
    '480p',
    '720p',
  ]);
});

test('a sound choice appears only for models with an audio toggle', () => {
  for (const model of GENWAY_MODELS) {
    assert.equal(
      getOptions(model.modelId).soundOptions.length > 1,
      model.outputKeys.includes('audio'),
      model.modelId
    );
  }
});
