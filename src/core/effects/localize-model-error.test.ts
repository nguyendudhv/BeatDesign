import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { buildGenwayJobRequest } from '@/core/adapters/genway-adapter';
import { validateGenerationModelInput } from '@/core/generation-providers/model-catalog';

import { localizeModelError } from './localize-model-error';
import { VIDEO_ANALYSIS_UNAVAILABLE_MESSAGE } from './video-analysis';

const t = (key: string, values?: Record<string, string | number>) =>
  values ? `${key} ${JSON.stringify(values)}` : key;

const getErrorMessage = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  assert.fail('Expected an error.');
};

test('local contract errors use translated messages', () => {
  assert.equal(
    localizeModelError('Connect a Genway API key before generating.', t),
    'messages.providerKeyRequired'
  );
  assert.equal(
    localizeModelError(VIDEO_ANALYSIS_UNAVAILABLE_MESSAGE, t),
    'messages.analysisUnavailable'
  );
});

test('errors raised by the model checks are recognized', () => {
  assert.equal(
    localizeModelError(
      getErrorMessage(() =>
        validateGenerationModelInput({
          modelId: 'seedance-2',
          input: { prompt: 'A boat', wmDuration: '7s' },
        })
      ),
      t
    ),
    'messages.unsupportedModelParameter'
  );
  assert.equal(
    localizeModelError(
      getErrorMessage(() =>
        buildGenwayJobRequest({
          model: 'muse-video',
          input: {
            prompt: 'Use @Image1 as the first frame.',
            image_urls: ['https://media.example.com/a.png'],
            video_urls: ['https://media.example.com/a.mp4'],
          },
        })
      ),
      t
    ),
    'messages.mixedModelReferences'
  );
});

test('refused option combinations are recognized', () => {
  for (const [modelId, input] of [
    ['kling-2.6', { wmSound: true, wmOutputQuality: '720p' }],
    [
      'grok-imagine-video-1.5',
      {
        wmOutputQuality: '1080p',
        image_urls: ['https://media.example.com/a.png'],
      },
    ],
  ] as const) {
    const message = getErrorMessage(() =>
      validateGenerationModelInput({
        modelId,
        input: { prompt: 'A boat', ...input },
      })
    );
    assert.equal(
      localizeModelError(message, t),
      'messages.unsupportedModelParameter',
      message
    );
  }
});

test('refused frame wording is recognized', () => {
  const cases = [
    [
      'seedance-2',
      '@Image3 as the first frame',
      1,
      'messages.frameImageMissing {"image":"@Image3"}',
    ],
    [
      'seedance-2',
      '@Image1 as the first frame, @Image2 as the first frame',
      2,
      'messages.duplicateFrame',
    ],
    ['muse-video', '@Image1 as the last frame', 1, 'messages.firstFrameOnly'],
    ['kling-3', 'A boat', 3, 'messages.tooManyFrames'],
    [
      'kling-3',
      '@Image1 as the last frame',
      1,
      'messages.lastFrameNeedsFirst',
    ],
    [
      'seedance-2',
      '@Image1 as the first frame',
      2,
      'messages.mixedFrameImages',
    ],
  ] as const;

  for (const [model, prompt, imageCount, expected] of cases) {
    const message = getErrorMessage(() =>
      buildGenwayJobRequest({
        model,
        input: {
          prompt,
          image_urls: Array.from(
            { length: imageCount },
            (_, index) => `https://media.example.com/${index}.png`
          ),
        },
      })
    );
    assert.equal(localizeModelError(message, t), expected, message);
  }
});

test('every translated model error has its text in each language', async () => {
  const source = await readFile(
    new URL('./localize-model-error.ts', import.meta.url),
    'utf8'
  );
  const keys = [...source.matchAll(/'messages\.(\w+)'/g)].map(([, key]) => key);
  assert.ok(keys.length > 0);
  for (const locale of ['en', 'zh', 'ja']) {
    const messages = JSON.parse(
      await readFile(
        new URL(`../../../messages/${locale}.json`, import.meta.url),
        'utf8'
      )
    ).AppShell.studio.messages;
    assert.deepEqual(
      keys.filter((key) => !messages[key]),
      [],
      locale
    );
  }
});

test('provider errors stay verbatim', () => {
  assert.equal(
    localizeModelError('Genway: insufficient balance', t),
    'Genway: insufficient balance'
  );
});
