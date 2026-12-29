import assert from 'node:assert/strict';
import test from 'node:test';

import type { getEffectStatus } from './client-api';
import { waitForGenerationResult } from './wait-for-generation';

type StatusReply = Awaited<ReturnType<typeof getEffectStatus>>;

const ok = (status: string, extra: object = {}) =>
  ({ ok: true, status: 200, data: { status, ...extra } }) as StatusReply;
const refused = (status: number, error?: string) =>
  ({ ok: false, status, data: { error } }) as StatusReply;

const waitWith = async (
  reply: (attempt: number) => StatusReply,
  shouldStop?: (attempt: number) => boolean
) => {
  let attempts = 0;
  const result = await waitForGenerationResult({
    wmTaskId: 'generation-1',
    sleepImpl: async () => undefined,
    shouldStop: shouldStop && (() => shouldStop(attempts)),
    getEffectStatusImpl: async () => {
      attempts += 1;
      return reply(attempts);
    },
  });
  return { result, attempts };
};

test('a render that takes hours is waited for until it finishes', async () => {
  const { result, attempts } = await waitWith((attempt) =>
    attempt <= 2_000
      ? ok('processing')
      : ok('succeeded', { output: { resultUrl: '/saved.mp4' } })
  );

  assert.deepEqual(result, {
    outcome: 'succeeded',
    output: { resultUrl: '/saved.mp4' },
  });
  assert.equal(attempts, 2_001);
});

test('a local server that is down for a while does not end the wait', async () => {
  const { result } = await waitWith((attempt) => {
    if (attempt <= 50) throw new TypeError('fetch failed');
    if (attempt <= 100) return refused(503);
    if (attempt <= 101) return refused(429);
    return ok('succeeded', { output: 'done' });
  });

  assert.deepEqual(result, { outcome: 'succeeded', output: 'done' });
});

test('only a final answer ends the wait as failed', async () => {
  const failed = await waitWith(() => ok('failed', { error: 'Refused.' }));
  assert.deepEqual(failed.result, { outcome: 'failed', error: 'Refused.' });

  for (const status of [400, 404, 410]) {
    const { result, attempts } = await waitWith(() => refused(status, 'Gone.'));
    assert.deepEqual(result, { outcome: 'unreadable', error: 'Gone.' });
    assert.equal(attempts, 1);
  }
});

test('a caller can stop waiting without an outcome for the task', async () => {
  const { result, attempts } = await waitWith(
    () => ok('processing'),
    (attempt) => attempt >= 3
  );
  assert.deepEqual(result, { outcome: 'stopped' });
  assert.equal(attempts, 3);
});

test('each check passes on the progress the provider reported', async () => {
  const seen: unknown[] = [];
  const outputs = [{ progress: 0 }, { progress: 43 }, {}, { progress: 100 }];
  let attempt = 0;
  await waitForGenerationResult({
    wmTaskId: 'generation-1',
    sleepImpl: async () => undefined,
    onStatus: (status, progress) => seen.push([status, progress]),
    getEffectStatusImpl: async () => {
      const output = outputs[attempt];
      attempt += 1;
      return ok(attempt === outputs.length ? 'succeeded' : 'processing', {
        output,
      });
    },
  });
  assert.deepEqual(seen, [
    ['processing', 0],
    ['processing', 43],
    ['processing', null],
    ['succeeded', 100],
  ]);
});

test('a hidden page is only polled while something waits for the job', async () => {
  const globals = globalThis as { document?: unknown };
  globals.document = { visibilityState: 'hidden' };
  try {
    for (const [isWaitedFor, expected] of [
      [false, 0],
      [true, 1],
    ] as const) {
      let checks = 0;
      let rounds = 0;
      await waitForGenerationResult({
        wmTaskId: 'generation-1',
        sleepImpl: async () => {
          rounds += 1;
        },
        shouldStop: () => rounds >= 3 || checks > 0,
        pollWhileHidden: () => isWaitedFor,
        getEffectStatusImpl: async () => {
          checks += 1;
          return ok('succeeded');
        },
      });
      assert.equal(checks, expected);
    }
  } finally {
    delete globals.document;
  }
});
