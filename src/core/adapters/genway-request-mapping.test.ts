import assert from 'node:assert/strict';
import test from 'node:test';

import { GENWAY_MODELS } from '@/core/generation-providers/genway-models';

import {
  assertGenwayReferenceFile,
  buildGenwayJobRequest,
  normalizeGenwayJob,
} from './genway-adapter';

const image = (index: number) => `https://media.example.com/image-${index}.png`;
const clip = 'https://media.example.com/clip.mp4';
const sound = 'https://media.example.com/sound.mp3';

const build = (model: string, input: Record<string, unknown>) =>
  buildGenwayJobRequest({ model, input: { prompt: 'A paper boat', ...input } });

const roles = (model: string, input: Record<string, unknown>) =>
  build(model, input).references.map(({ role, url }) => [role, url]);

test('maps an image request to the Genway key, options and references', () => {
  assert.deepEqual(
    buildGenwayJobRequest({
      model: 'seedream-5-lite',
      input: {
        prompt: '  Editorial product photograph  ',
        aspect_ratio: '3:4',
        wmOutputQuality: '3K',
        image_urls: [image(1), image(2)],
      },
    }),
    {
      model: 'seedream-5.0-lite',
      prompt: { positive: 'Editorial product photograph' },
      references: [
        { role: 'reference', kind: 'image', url: image(1) },
        { role: 'reference', kind: 'image', url: image(2) },
      ],
      output: { aspect: '3:4', resolution: '3k' },
    }
  );
});

test('accepts either the workspace id or the upstream key', () => {
  assert.equal(build('kling-3', {}).model, 'kling-3.0');
  assert.equal(build('kling-3.0', {}).model, 'kling-3.0');
  assert.throws(() => build('veo-9', {}), /Unsupported Genway model/);
});

test('sends only the options a model lists', () => {
  const everything = {
    aspect_ratio: '1:1',
    wmDuration: '5s',
    wmOutputQuality: '1080p',
    quality: 'low',
    wmSound: false,
  };
  const keysFor: Record<string, string[]> = {
    'muse-image': ['aspect'],
    'gpt-image-2.6-flare': ['aspect', 'quality'],
    'grok-imagine-image-2.0': ['aspect', 'quality', 'resolution'],
    'kling-v4': ['aspect', 'durationS', 'resolution'],
    'kling-3': ['aspect', 'audio', 'durationS', 'resolution'],
  };
  for (const [model, keys] of Object.entries(keysFor)) {
    assert.deepEqual(Object.keys(build(model, everything).output).sort(), keys, model);
  }
  assert.equal(build('kling-3', everything).output.durationS, 5);
  assert.deepEqual(build('kling-3', {}).output, {});
});

test('every catalog model builds a text or motion request', () => {
  for (const spec of GENWAY_MODELS) {
    const input = spec.motionControl ? { image_urls: [image(1)], video_urls: [clip] } : {};
    assert.equal(build(spec.modelId, input).model, spec.genwayKey);
  }
});

test('frame-only models read images as first and last frame without an aspect', () => {
  const request = build('kling-v4', {
    aspect_ratio: '9:16',
    image_urls: [image(1), image(2)],
  });
  assert.deepEqual(
    request.references.map(({ role }) => role),
    ['first_frame', 'last_frame']
  );
  assert.equal(request.output.aspect, undefined);
  assert.throws(
    () => build('kling-v4', { image_urls: [image(1), image(2), image(3)] }),
    /at most a first and a last frame/
  );
});

test('Veo keeps the aspect next to a first frame because Genway still reads it', () => {
  const request = build('veo-3.1-lite', { aspect_ratio: '9:16', image_urls: [image(1)] });
  assert.equal(request.output.aspect, '9:16');
});

test('models with both input sets use frames only for a complete prompt directive', () => {
  assert.deepEqual(roles('seedance-2', { image_urls: [image(1)] }), [['reference', image(1)]]);
  assert.deepEqual(
    roles('seedance-2', {
      prompt: 'Use @Image1 as the first frame.',
      image_urls: [image(1)],
    }),
    [['first_frame', image(1)]]
  );
  assert.deepEqual(
    roles('seedance-2', {
      prompt: '@Image2 as the first frame and @Image1 as the last frame',
      image_urls: [image(1), image(2)],
    }),
    [
      ['first_frame', image(2)],
      ['last_frame', image(1)],
    ]
  );
});

const FRAME_ONLY_MODELS = ['veo-3.1-lite', 'kling-v4', 'kling-3', 'kling-2.6'];
const FRAME_OR_REFERENCE_MODELS = GENWAY_MODELS.filter(
  ({ frames, maxReferenceImages }) => frames > 0 && maxReferenceImages > 0
).map(({ modelId }) => modelId);

test('frame-only models honour a directive for one of two images', () => {
  for (const model of FRAME_ONLY_MODELS) {
    const framesFor = (prompt: string) =>
      roles(model, {
        prompt,
        // Kling 2.6 takes a last frame only at 1080p.
        wmOutputQuality: '1080p',
        image_urls: [image(1), image(2)],
      });
    const secondOpens = [
      ['first_frame', image(2)],
      ['last_frame', image(1)],
    ];
    assert.deepEqual(framesFor('@Image2 as the first frame'), secondOpens, model);
    assert.deepEqual(framesFor('@Image1 as the last frame'), secondOpens, model);
    assert.deepEqual(
      framesFor('Use @Image1 as the first frame.'),
      [
        ['first_frame', image(1)],
        ['last_frame', image(2)],
      ],
      model
    );
  }
});

test('a frame directive counts with or without "the"', () => {
  const images = [image(1), image(2)];
  const reversed = [
    ['first_frame', image(2)],
    ['last_frame', image(1)],
  ];
  for (const prompt of ['@Image2 as first frame', '@Image1 as last frame']) {
    assert.deepEqual(roles('kling-v4', { prompt, image_urls: images }), reversed, prompt);
    assert.throws(
      () => build('seedance-2', { prompt, image_urls: images }),
      /cannot mix a first or last frame with other images/,
      prompt
    );
  }
  assert.deepEqual(
    roles('seedance-2', {
      prompt: '@Image2 as first frame and @Image1 as the last frame',
      image_urls: images,
    }),
    reversed
  );
});

test('a last frame without a first frame is refused', () => {
  for (const model of [...FRAME_ONLY_MODELS, 'seedance-2', 'grok-imagine-video-1.5']) {
    assert.throws(
      () => build(model, { prompt: '@Image1 as the last frame', image_urls: [image(1)] }),
      /last frame needs a first frame/,
      model
    );
  }
});

test('one image can open and close the clip when the prompt says so', () => {
  assert.deepEqual(
    roles('kling-v4', {
      prompt: '@Image1 as the first frame and @Image1 as the last frame',
      image_urls: [image(1)],
    }),
    [
      ['first_frame', image(1)],
      ['last_frame', image(1)],
    ]
  );
});

test('models with both input sets refuse a directive that leaves an image out', () => {
  assert.equal(FRAME_OR_REFERENCE_MODELS.length, 7);
  for (const model of FRAME_OR_REFERENCE_MODELS) {
    for (const images of [
      [image(1), image(2)],
      [image(1), image(2), image(3)],
    ]) {
      assert.throws(
        () => build(model, { prompt: '@Image1 as the first frame', image_urls: images }),
        /cannot mix a first or last frame with other images/,
        model
      );
      // Without a directive the same images stay plain references.
      assert.ok(roles(model, { image_urls: images }).every(([role]) => role === 'reference'));
    }
  }
});

test('a directive that cannot be followed is refused', () => {
  const images = [image(1), image(2)];
  for (const model of ['kling-v4', 'seedance-2']) {
    assert.throws(
      () => build(model, { prompt: '@Image3 as the first frame', image_urls: images }),
      /@Image3 .* is not attached/
    );
    assert.throws(
      () => build(model, { prompt: '@Image1 as the first frame' }),
      /@Image1 .* is not attached/
    );
    assert.throws(
      () =>
        build(model, {
          prompt: '@Image1 as the first frame, @Image2 as the first frame',
          image_urls: images,
        }),
      /more than one first frame/
    );
  }
  assert.throws(
    () => build('muse-video', { prompt: '@Image1 as the last frame', image_urls: [image(1)] }),
    /supports a first frame only/
  );
  // Image models have no frames, so the same words are ordinary prompt text.
  assert.deepEqual(
    roles('nano-banana-pro', { prompt: '@Image1 as the last frame', image_urls: images }).map(
      ([role]) => role
    ),
    ['reference', 'reference']
  );
});

test('muse-video combines images, clips and sounds but never with a frame', () => {
  assert.deepEqual(
    roles('muse-video', { image_urls: [image(1)], video_urls: [clip], audio_urls: [sound] }),
    [
      ['reference', image(1)],
      ['reference_video', clip],
      ['audio', sound],
    ]
  );
  assert.throws(
    () =>
      build('muse-video', {
        prompt: '@Image1 as the first frame',
        image_urls: [image(1)],
        audio_urls: [sound],
      }),
    /cannot be combined with reference video or audio/
  );
  assert.throws(
    () =>
      build('muse-video', {
        prompt: '@Image1 as the first frame, @Image2 as the last frame',
        image_urls: [image(1), image(2)],
      }),
    /supports a first frame only/
  );
});

test('refuses references over the model limit before anything is uploaded', () => {
  const images = Array.from({ length: 6 }, (_, index) => image(index));
  assert.throws(() => build('grok-imagine-image-2.0', { image_urls: images }), /at most 5 reference images/);
  assert.throws(() => build('seedance-2', { video_urls: [clip] }), /does not support reference videos/);
  assert.throws(() => build('kling-3', { audio_urls: [sound] }), /does not support reference audio/);
});

test('motion control maps the image and clip and leaves the length to the clip', () => {
  const input = { image_urls: [image(1)], video_urls: [clip] };
  assert.deepEqual(
    build('kling-3-motion-control', {
      ...input,
      wmDuration: '5s',
      wmOutputQuality: '720p',
      wmSound: true,
      sourceVideoDurationSeconds: 12,
    }),
    {
      model: 'kling-motion-control-3.0',
      prompt: { positive: 'A paper boat' },
      references: [
        { role: 'first_frame', kind: 'image', url: image(1) },
        { role: 'motion', kind: 'video', url: clip },
      ],
      output: { resolution: '720p', audio: true, orientation: 'video' },
    }
  );
  assert.throws(() => build('kling-3-motion-control', { video_urls: [clip] }), /exactly one image/);
  assert.throws(() => build('kling-3-motion-control', { image_urls: [image(1)] }), /exactly one motion video/);
  assert.throws(
    () => build('kling-3-motion-control', { ...input, sourceVideoDurationSeconds: 31 }),
    /between 3 and 30 seconds/
  );
  assert.throws(
    () => build('kling-3-motion-control', { ...input, characterOrientation: 'image' }),
    /only the video character orientation/
  );
});

test('refuses the Kling 2.6 and Grok combinations Genway cannot make', () => {
  const frames = { image_urls: [image(1), image(2)] };
  assert.throws(
    () => build('kling-2.6', { wmSound: true, wmOutputQuality: '720p' }),
    /^Error: Unsupported wmOutputQuality for model kling-2\.6: 720p\. Sound needs 1080p/
  );
  assert.throws(
    () => build('kling-2.6', { wmSound: true }),
    /Unsupported wmOutputQuality for model kling-2\.6: 720p \(default\)/
  );
  assert.throws(
    () => build('kling-2.6', { ...frames, wmOutputQuality: '720p' }),
    /Unsupported wmOutputQuality for model kling-2\.6: 720p\. A last frame/
  );
  assert.throws(
    () => build('kling-2.6', { ...frames, wmOutputQuality: '1080p', wmSound: true }),
    /Unsupported wmSound for model kling-2\.6: true/
  );
  assert.equal(build('kling-2.6', { ...frames, wmOutputQuality: '1080p' }).output.resolution, '1080p');

  assert.throws(
    () => build('grok-imagine-video-1.5', { image_urls: [image(1)], wmOutputQuality: '1080p' }),
    /Unsupported wmOutputQuality for model grok-imagine-video-1\.5: 1080p/
  );
  assert.deepEqual(
    build('grok-imagine-video-1.5', {
      prompt: '@Image1 as the first frame',
      image_urls: [image(1)],
      wmOutputQuality: '1080p',
    }).references.map(({ role }) => role),
    ['first_frame']
  );
});

test('rejects unknown parameters, bad values and an empty prompt', () => {
  assert.throws(() => build('kling-3', { seed: 7, mode: 'fast' }), /Unsupported model parameters: seed, mode/);
  assert.throws(() => build('kling-3', { wmDuration: 'long' }), /Unsupported duration/);
  assert.throws(() => build('kling-3', { image_urls: ['nope'] }), /Invalid model parameter image_urls/);
  assert.throws(() => build('kling-3', { prompt: '   ' }), /Prompt is required/);
});

const job = (fields: Record<string, unknown>) =>
  normalizeGenwayJob({ id: 'job-1', progress: 0, usage: { credits: 2 }, ...fields }, 'job-1');

test('normalizes running and finished jobs', () => {
  assert.equal(job({ status: 'queued' }).status, 'pending');
  assert.equal(job({ status: 'running' }).status, 'processing');
  assert.equal(job({ status: 'something-new' }).status, 'processing');

  const url = 'https://media.example.com/2026/11/10/result.mp4';
  assert.deepEqual(
    job({ status: 'succeeded', progress: 100, outputs: [{ id: 'out-1', kind: 'video', url }] }),
    {
      status: 'succeeded',
      output: {
        taskId: 'job-1',
        provider: 'genway',
        progress: 100,
        usage: { credits: 2 },
        result_url: url,
        resultUrls: [url],
        video_urls: [url],
      },
    }
  );
});

test('ends a job with a readable reason only on a final answer', () => {
  const blocked = job({ status: 'failed', error: { code: 'blocked', params: {} } });
  assert.equal(blocked.status, 'failed');
  assert.match(blocked.error ?? '', /content policy/);
  assert.match(job({ status: 'cancelled' }).error ?? '', /keeps its charge/);
  assert.match(job({ status: 'succeeded', outputs: [], expired: true }).error ?? '', /retention period/);
  const deadLink = { kind: 'image', url: 'https://media.example.com/dead.png' };
  assert.equal(
    job({ status: 'succeeded', outputs: [deadLink], expired: true }).status,
    'failed'
  );
  assert.match(
    job({
      status: 'succeeded',
      outputs: [{ kind: 'image', url: 'http://127.0.0.1/result.png' }],
    }).error ?? '',
    /untrusted media address/
  );
});

test('refuses reference files the model cannot read before upload', () => {
  const check = (model: string, mimeType: string, filename: string, sizeBytes = 10) =>
    assertGenwayReferenceFile({ model, file: { mimeType, filename, sizeBytes } });

  assert.throws(
    () => check('kling-3.0', 'image/webp', 'still.webp'),
    /kling-3 accepts only JPEG and PNG pictures/
  );
  assert.throws(() => check('veo-3.1-lite', 'image/webp', 'still.webp'), /JPEG and PNG/);
  check('kling-3.0', 'image/png', 'still.png');
  check('seedance-2.0', 'image/webp', 'still.webp');
  assert.throws(() => check('muse-video', 'audio/aac', 'voice.aac'), /MP3 and WAV sounds/);
  assert.throws(
    () => check('muse-video', 'video/mp4', 'long.mp4', 101 * 1024 * 1024),
    /larger than the 100 MB limit/
  );
});
