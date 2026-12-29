import assert from 'node:assert/strict';
import test from 'node:test';

import { UNCONFIRMED_SUBMIT_MESSAGE } from '@/core/effects/unconfirmed-submit';

import type { CanvasDraftCard, CanvasOutputCard } from './canvas-types';
import {
  pollGenerationUntilComplete,
  runDraftGeneration,
} from './generation-controller';
import { buildTextCard } from './text-nodes';

const statusLabels = {
  idle: 'Idle',
  pending: 'Pending',
  processing: 'Processing',
  succeeded: 'Succeeded',
  failed: 'Failed',
};

test('retries transient status failures and returns the eventual output', async () => {
  let attempts = 0;
  let sleeps = 0;
  const output = { resultUrl: '/api/app/projects/p/assets/video-1' };

  const result = await pollGenerationUntilComplete({
    wmTaskId: 'generation-1',
    modelId: 'seedance-2',
    statusLabels,
    translate: (key) => key,
    pollIntervalMs: 1,
    sleepImpl: async () => {
      sleeps += 1;
    },
    getEffectStatusImpl: async () => {
      attempts += 1;
      if (attempts <= 2) {
        return {
          ok: false,
          status: 500,
          data: { error: 'Failed to query task status.' },
        };
      }
      return {
        ok: true,
        status: 200,
        data: { status: 'succeeded', output },
      };
    },
  });

  assert.deepEqual(result, output);
  assert.equal(attempts, 3);
  assert.equal(sleeps, 2);
});

test('does not retry a permanent status request error', async () => {
  let attempts = 0;

  await assert.rejects(
    () =>
      pollGenerationUntilComplete({
        wmTaskId: 'missing-generation',
        modelId: 'seedance-2',
        statusLabels,
        translate: (key) => key,
        sleepImpl: async () => undefined,
        getEffectStatusImpl: async () => {
          attempts += 1;
          return {
            ok: false,
            status: 404,
            data: { error: 'Generation not found.' },
          };
        },
      }),
    /Generation not found/
  );
  assert.equal(attempts, 1);
});

/** Submits a Canvas draft whose job is accepted, then polls it. */
const generateAndPoll = async ({
  getStatus,
  shouldStop,
  refusal,
  answer,
}: {
  getStatus: (attempt: number) => unknown;
  /** The error the precheck answers with, before anything is sent. */
  refusal?: string;
  /** What the submit answers with or throws; an accepted job by default. */
  answer?: unknown;
  shouldStop?: (attempt: number) => boolean;
}) => {
  let draft = {
    ...buildTextCard({ id: 'draft-1', name: 'Draft' }),
    kind: 'generation',
    type: 'video',
    prompt: 'A paper boat',
    modelId: 'seedance-2',
  } as CanvasDraftCard;
  let output: Partial<CanvasOutputCard> = {};
  let attempts = 0;
  const errors: string[] = [];
  const progress: Array<number | null> = [];
  /** The saved task id and the number of status checks at each call. */
  const submits: unknown[] = [];

  const completed = await runDraftGeneration({
    draftId: draft.id,
    getCurrentCard: () => draft,
    buildEffectInput: async () =>
      ({
        modelId: 'seedance-2',
        model: { id: 'seedance-2', name: 'Seedance 2.0' },
        input: { prompt: 'A paper boat' },
      }) as never,
    updateDraftCard: (_, patch) => {
      draft = { ...draft, ...patch } as CanvasDraftCard;
    },
    createGenerationOutput: () => 'output-1',
    updateGenerationOutput: (_, patch) => {
      output = { ...output, ...patch };
    },
    completeGenerationOutput: ({ url }) => {
      output = { ...output, status: 'succeeded', url: url ?? null };
      return 'output-1';
    },
    setStatusMessage: () => {},
    setErrorMessage: (message) => {
      if (message) errors.push(message);
    },
    getStatusLabel: (value) => value,
    translate: (key) => key,
    notifySuccess: () => {},
    notifyError: (message) => errors.push(message),
    precheckEffectImpl: (async () =>
      refusal
        ? { ok: false, status: 400, data: { error: refusal } }
        : {
            ok: true,
            status: 200,
            data: { uploadIntentToken: 'intent-1' },
          }) as never,
    generateEffectImpl: (async () => {
      if (answer instanceof Error) throw answer;
      return (
        answer ?? {
          ok: true,
          status: 200,
          data: {
            status: 'processing',
            wmTaskId: 'generation-1',
            output: { progress: 0 },
          },
        }
      );
    }) as never,
    onProgress: (value) => progress.push(value),
    onSubmitted: () => submits.push([output.sourceGenerationId, attempts]),
    pollEffectUntilCompleteImpl: (params) =>
      pollGenerationUntilComplete({
        ...params,
        statusLabels,
        translate: (key) => key,
        sleepImpl: async () => undefined,
        shouldStop: shouldStop && (() => shouldStop(attempts)),
        getEffectStatusImpl: (async () => {
          attempts += 1;
          return getStatus(attempts);
        }) as never,
      }),
  });
  return { completed, draft, output, errors, progress, submits };
};

test('a Canvas render longer than ten minutes still lands on its card', async () => {
  const { completed, draft, output, errors } = await generateAndPoll({
    getStatus: (attempt) => ({
      ok: true,
      status: 200,
      data:
        attempt <= 500
          ? { status: 'processing' }
          : { status: 'succeeded', output: { resultUrl: '/saved.mp4' } },
    }),
  });

  assert.equal(completed, true);
  assert.equal(output.status, 'succeeded');
  assert.equal(output.url, '/saved.mp4');
  assert.equal(draft.status, 'idle');
  assert.deepEqual(errors, []);
});

test('leaving Canvas keeps a running job resumable instead of failing it', async () => {
  const { completed, draft, output, errors } = await generateAndPoll({
    getStatus: () => ({ ok: true, status: 200, data: { status: 'processing' } }),
    shouldStop: (attempt) => attempt >= 3,
  });

  assert.equal(completed, false);
  assert.equal(output.status, 'processing');
  assert.equal(output.sourceGenerationId, 'generation-1');
  assert.equal(output.error, null);
  assert.equal(draft.status, 'processing');
  assert.deepEqual(errors, []);
});

test('a job Genway reports as failed is still marked failed on Canvas', async () => {
  const { draft, output, errors } = await generateAndPoll({
    getStatus: () => ({
      ok: true,
      status: 200,
      data: { status: 'failed', error: 'Content was refused.' },
    }),
  });

  assert.equal(output.status, 'failed');
  assert.match(output.error ?? '', /Content was refused/);
  assert.equal(draft.status, 'idle');
  assert.ok(errors.length > 0);
});

test('a refused Canvas request is explained in the workspace language', async () => {
  const { output, errors } = await generateAndPoll({
    refusal: 'A last frame needs a first frame on kling-3',
    getStatus: () => assert.fail('Nothing was submitted.'),
  });

  assert.equal(output.status, 'failed');
  assert.match(output.error ?? '', /messages\.lastFrameNeedsFirst$/);
  assert.match(errors.at(-1) ?? '', /messages\.lastFrameNeedsFirst$/);
});

test('Canvas passes on the reported progress and keeps it out of the cards', async () => {
  const { draft, output, progress } = await generateAndPoll({
    getStatus: (attempt) => ({
      ok: true,
      status: 200,
      data:
        attempt === 1
          ? { status: 'processing', output: { progress: 43 } }
          : {
              status: 'succeeded',
              output: { progress: 100, resultUrl: '/saved.mp4' },
            },
    }),
  });

  assert.deepEqual(progress, [0, 43, 100]);
  assert.equal('progress' in draft, false);
  assert.equal('progress' in output, false);
});

test('an accepted submit is announced once, with its task id and before polling', async () => {
  const { completed, submits } = await generateAndPoll({
    getStatus: (attempt) => ({
      ok: true,
      status: 200,
      data:
        attempt <= 3
          ? { status: 'processing' }
          : { status: 'succeeded', output: { resultUrl: '/saved.mp4' } },
    }),
  });

  assert.equal(completed, true);
  assert.deepEqual(submits, [['generation-1', 0]]);
});

test('a job that finishes with its submit is announced as well', async () => {
  const { completed, submits } = await generateAndPoll({
    answer: {
      ok: true,
      status: 200,
      data: {
        status: 'succeeded',
        wmTaskId: 'generation-1',
        output: { resultUrl: '/saved.mp4' },
      },
    },
    getStatus: () => assert.fail('There is nothing to poll.'),
  });

  assert.equal(completed, true);
  assert.deepEqual(submits, [['generation-1', 0]]);
});

test('a submit that is not accepted is never announced', async () => {
  for (const params of [
    { refusal: 'Invalid request.' },
    { answer: { ok: false, status: 502, data: { error: 'Genway is down.' } } },
    { answer: { ok: true, status: 200, data: { status: 'failed' } } },
  ]) {
    const { completed, output, submits } = await generateAndPoll({
      ...params,
      getStatus: () => assert.fail('Nothing was submitted.'),
    });

    assert.equal(completed, false);
    assert.equal(output.status, 'failed');
    assert.deepEqual(submits, []);
  }
});

test('a submit without a readable answer is reported as possibly charged', async () => {
  for (const answer of [
    new TypeError('Failed to fetch'),
    // The connection broke while the answer was being read.
    { ok: true, status: 200, data: {} },
  ]) {
    const { completed, draft, output, submits } = await generateAndPoll({
      answer,
      getStatus: () => assert.fail('There is no task id to ask about.'),
    });

    assert.equal(completed, false);
    assert.equal(output.status, 'failed');
    assert.ok(output.error?.includes(UNCONFIRMED_SUBMIT_MESSAGE), output.error ?? '');
    assert.equal(draft.status, 'idle');
    assert.deepEqual(submits, []);
  }
});

test('an error the server returns for a submit stays an ordinary failure', async () => {
  for (const [answer, message] of [
    [{ ok: false, status: 409, data: { error: 'Already submitted.' } }, /Already submitted\./],
    [{ ok: false, status: 502, data: {} }, /generationRequestFailed/],
    [{ ok: true, status: 200, data: { status: 'failed', error: 'Refused.' } }, /Refused\./],
  ] as const) {
    const { output } = await generateAndPoll({
      answer,
      getStatus: () => assert.fail('Nothing was submitted.'),
    });

    assert.equal(output.status, 'failed');
    assert.match(output.error ?? '', message);
    assert.equal(output.error?.includes(UNCONFIRMED_SUBMIT_MESSAGE), false);
  }
});
