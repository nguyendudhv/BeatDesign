import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGenwayJobRequest } from '@/core/adapters/genway-adapter';
import { validateGenerationModelInput } from '@/core/generation-providers/model-catalog';

import {
  EDITOR_REDO_MODEL_ID,
  EDITOR_REDO_PROMPT_MAX_CHARS,
  redoTimelineSelection,
} from './beatapi-redo';

type SubmittedGeneration = {
  modelId: string;
  prompt: string;
  parameters: Record<string, unknown>;
  references: unknown[];
};

const redo = async (
  overrides: Partial<Parameters<typeof redoTimelineSelection>[0]> = {}
) => {
  const statuses: string[] = [];
  let uploads = 0;
  let submitted: SubmittedGeneration | undefined;
  const result = await redoTimelineSelection({
    projectId: 'project-1',
    file: new File(['video'], 'selection.mp4', { type: 'video/mp4' }),
    prompt: '  Make the camera move slowly  ',
    durationSec: 5.4,
    width: 1080,
    height: 1920,
    onStatus: (status) => statuses.push(status),
    precheckEffectImpl: (async () => ({
      ok: true,
      status: 200,
      data: { uploadIntentToken: 'intent-1' },
    })) as never,
    uploadFileImpl: (async () => {
      uploads += 1;
      return { id: 'asset-selection' };
    }) as never,
    generateEffectImpl: (async (payload: {
      generation: SubmittedGeneration;
    }) => {
      submitted = payload.generation;
      return {
        ok: true,
        status: 200,
        data: { status: 'processing', wmTaskId: 'generation-1' },
      };
    }) as never,
    getEffectStatusImpl: (async () => ({
      ok: true,
      status: 200,
      data: {
        status: 'succeeded',
        output: {
          stored_result_url: '/api/app/projects/project-1/assets/asset-ai',
          assetIds: ['asset-ai'],
        },
      },
    })) as never,
    sleepImpl: async () => undefined,
    ...overrides,
  }).catch((error: Error) => error);
  return { result, statuses, uploads, submitted };
};

test('selection redo uploads one derived clip and returns a localized Take', async () => {
  const { result, statuses, uploads, submitted } = await redo();

  assert.ok(result && !(result instanceof Error));
  assert.equal(uploads, 1);
  assert.deepEqual(submitted?.references, [
    { assetId: 'asset-selection', role: 'source' },
  ]);
  assert.equal(result.resultUrl, '/api/app/projects/project-1/assets/asset-ai');
  assert.equal(result.assetId, 'asset-ai');
  assert.equal(result.generationId, 'generation-1');
  assert.deepEqual(statuses, [
    'validating',
    'submitting',
    'processing',
    'succeeded',
  ]);
});

test('selection redo names the clip and sends options the model accepts', async () => {
  const { submitted } = await redo();
  assert.ok(submitted);
  assert.equal(submitted.modelId, EDITOR_REDO_MODEL_ID);
  assert.match(submitted.prompt, /@Video1[\s\S]*Make the camera move slowly$/);

  const input = {
    prompt: submitted.prompt,
    ...submitted.parameters,
    video_urls: ['https://media.example.com/selection.mp4'],
  };
  validateGenerationModelInput({ modelId: submitted.modelId, input });
  assert.deepEqual(
    buildGenwayJobRequest({ model: submitted.modelId, input }),
    {
      model: 'muse-video',
      prompt: { positive: submitted.prompt },
      references: [
        {
          role: 'reference_video',
          kind: 'video',
          url: 'https://media.example.com/selection.mp4',
        },
      ],
      output: { aspect: '9:16', resolution: '720p', durationS: 5 },
    }
  );
});

test('a prompt that already names the clip is sent unchanged', async () => {
  const { submitted } = await redo({ prompt: 'Turn @Video1 into a sketch' });
  assert.equal(submitted?.prompt, 'Turn @Video1 into a sketch');
});

test('the longest prompt the panel accepts still fits with the clip name', async () => {
  const { submitted } = await redo({
    prompt: 'a'.repeat(EDITOR_REDO_PROMPT_MAX_CHARS),
  });
  assert.equal(submitted?.prompt.length, 5000);
});

test('a clip of unknown size uses the default aspect ratio', async () => {
  const { submitted } = await redo({ width: null, height: null });
  assert.equal(submitted?.parameters.aspect_ratio, '16:9');
});

test('a selection outside 4 to 10 seconds is refused before upload', async () => {
  for (const durationSec of [3.9, 10.1]) {
    const { result, uploads, submitted } = await redo({ durationSec });
    assert.ok(result instanceof Error);
    assert.match(result.message, /between 4 and 10 seconds/);
    assert.equal(uploads, 0);
    assert.equal(submitted, undefined);
  }
});

test('selection redo failure does not return or mutate a Take', async () => {
  const { result, submitted } = await redo({
    precheckEffectImpl: (async () => ({
      ok: false,
      status: 400,
      data: { error: 'Insufficient credits' },
    })) as never,
  });
  assert.ok(result instanceof Error);
  assert.match(result.message, /Insufficient credits/);
  assert.equal(submitted, undefined);
});

test('a long or briefly unreachable redo still returns its Take', async () => {
  let attempts = 0;
  const { result } = await redo({
    getEffectStatusImpl: (async () => {
      attempts += 1;
      if (attempts <= 300) {
        return { ok: true, status: 200, data: { status: 'processing' } };
      }
      if (attempts <= 320) return { ok: false, status: 500, data: {} };
      return {
        ok: true,
        status: 200,
        data: {
          status: 'succeeded',
          output: { stored_result_url: '/saved.mp4', assetIds: ['asset-ai'] },
        },
      };
    }) as never,
  });

  assert.ok(result && !(result instanceof Error));
  assert.equal(result.assetId, 'asset-ai');
});

test('closing the editor ends the wait without an error or a Take', async () => {
  let attempts = 0;
  const { result, statuses } = await redo({
    shouldStop: () => attempts >= 2,
    getEffectStatusImpl: (async () => {
      attempts += 1;
      return { ok: true, status: 200, data: { status: 'processing' } };
    }) as never,
  });

  assert.equal(result, null);
  assert.equal(statuses.includes('succeeded'), false);
});

test('a redo that Genway reports as failed gives its reason', async () => {
  const { result } = await redo({
    getEffectStatusImpl: (async () => ({
      ok: true,
      status: 200,
      data: { status: 'failed', error: 'Content was refused.' },
    })) as never,
  });
  assert.ok(result instanceof Error);
  assert.match(result.message, /Content was refused/);
});
