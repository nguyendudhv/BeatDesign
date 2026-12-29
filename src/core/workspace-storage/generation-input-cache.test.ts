import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createUploadCache,
  REUSE_UPLOAD_FOR_MS,
} from './generation-input-cache';

const createHarness = () => {
  let time = 0;
  let sent = 0;
  const cache = createUploadCache<{ url: string }>(() => time);
  const upload = (key: string) =>
    cache.reuse(key, async () => ({ url: `/${key}-${(sent += 1)}` }));
  return {
    cache,
    upload,
    sent: () => sent,
    wait: (ms: number) => {
      time += ms;
    },
  };
};

test('a file is stored once, also when it is asked for while on its way', async () => {
  const harness = createHarness();
  const [first, second] = await Promise.all([
    harness.upload('a'),
    harness.upload('a'),
  ]);
  assert.equal(first.url, second.url);
  assert.equal((await harness.upload('a')).url, first.url);
  await harness.upload('b');
  assert.equal(harness.sent(), 2);
});

test('a copy is not reused for longer than the set time', async () => {
  const harness = createHarness();
  await harness.upload('a');
  harness.wait(REUSE_UPLOAD_FOR_MS - 1);
  await harness.upload('a');
  assert.equal(harness.sent(), 1);
  harness.wait(1);
  await harness.upload('a');
  assert.equal(harness.sent(), 2);
});

test('a failed upload is tried again', async () => {
  const harness = createHarness();
  await assert.rejects(
    harness.cache.reuse('a', async () => {
      throw new Error('offline');
    }),
    /offline/
  );
  await harness.upload('a');
  assert.equal(harness.sent(), 1);
});

test('a forgotten copy is stored anew', async () => {
  const harness = createHarness();
  const first = await harness.upload('a');
  await harness.upload('b');
  harness.cache.forget([first.url]);
  await harness.upload('a');
  await harness.upload('b');
  assert.equal(harness.sent(), 3);
});
