import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createGenerationQueue,
  MAX_PARALLEL_GENERATIONS,
  type QueuedGenerationState,
} from './generation-queue';
import { createSubmitGate } from './group-generation';

/** Lets every promise that can settle now do so, without waiting for time. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

type Job = {
  accept: () => void;
  finish: (succeeded?: boolean) => void;
  refuse: () => void;
  cancel: () => void;
  crash: () => void;
  /** The tab stops following the job before the queue hears how it ended. */
  unfollow: () => void;
};

/** A queue whose jobs are accepted and ended by the test. */
const createHarness = ({
  limit,
  references = {},
  gate = createSubmitGate({ minIntervalMs: 0 }),
  maxSending,
}: {
  limit?: number;
  maxSending?: number;
  references?: Record<string, string[]>;
  gate?: ReturnType<typeof createSubmitGate>;
} = {}) => {
  const running = new Set<string>();
  const urls = new Map<string, string>();
  const jobs = new Map<string, Job>();
  const started: string[] = [];
  const timers: Array<{ ms: number; fire: () => void; isOff: boolean }> = [];
  let waiting: ReadonlyMap<string, QueuedGenerationState> = new Map();

  const queue = createGenerationQueue({
    limit,
    gate,
    maxSending,
    listReferences: (cardId) =>
      (references[cardId] ?? []).map((referenceId) => ({
        cardId: referenceId,
        url: urls.get(referenceId) ?? null,
        isRunning: running.has(referenceId),
      })),
    isRunning: (cardId) => running.has(cardId),
    countRunning: () => running.size,
    onChange: (next) => {
      waiting = next;
    },
    setTimer: (callback, ms) => {
      const timer = { ms, fire: callback, isOff: false };
      timers.push(timer);
      return () => {
        timer.isOff = true;
      };
    },
  });

  const add = (
    cardId: string,
    {
      weight = 1,
      canStart = () => true,
    }: { weight?: number; canStart?: () => boolean } = {}
  ) =>
    queue.add({
      cardId,
      weight,
      canStart,
      start: ({ onSubmitted }) => {
        running.add(cardId);
        started.push(cardId);
        return new Promise((resolve, reject) => {
          const end = () => {
            running.delete(cardId);
            queue.poke();
          };
          jobs.set(cardId, {
            accept: onSubmitted,
            finish: (succeeded = true) => {
              if (succeeded) urls.set(cardId, `/${cardId}-${started.length}`);
              end();
              resolve(succeeded ? 'succeeded' : 'failed');
            },
            refuse: () => {
              end();
              resolve('refused');
            },
            cancel: () => {
              end();
              resolve('cancelled');
            },
            crash: () => {
              end();
              reject(new Error('Unexpected.'));
            },
            unfollow: end,
          });
        });
      },
    });

  /** The provider takes every job that is sent, until no more are sent. */
  const acceptAll = async () => {
    await settle();
    for (let index = 0; index < started.length; index += 1) {
      jobs.get(started[index])?.accept();
      await settle();
    }
  };

  return {
    queue,
    add,
    acceptAll,
    started,
    running,
    urls,
    timers,
    job: (cardId: string) => jobs.get(cardId)!,
    waiting: () => Object.fromEntries(waiting),
  };
};

const names = (count: number) =>
  Array.from({ length: count }, (_, index) => `n${index + 1}`);

test('at most 20 jobs run, and each one that ends lets the next one in', async () => {
  const harness = createHarness();
  const results = names(23).map((cardId) => harness.add(cardId));
  await harness.acceptAll();

  assert.equal(MAX_PARALLEL_GENERATIONS, 20);
  assert.deepEqual(harness.started, names(20));
  assert.deepEqual(harness.waiting(), { n21: 'slot', n22: 'slot', n23: 'slot' });

  // Any job, not the whole batch.
  harness.job('n7').finish();
  await harness.acceptAll();
  assert.deepEqual(harness.started, names(21));

  harness.job('n3').finish(false);
  harness.job('n20').finish();
  await harness.acceptAll();
  assert.deepEqual(harness.started, names(23));
  assert.equal(harness.running.size, 20);
  assert.deepEqual(harness.waiting(), {});

  for (const cardId of names(23)) {
    if (harness.running.has(cardId)) harness.job(cardId).finish();
  }
  const outcomes = (await Promise.all(results)).map(({ outcome }) => outcome);
  assert.equal(outcomes.filter((outcome) => outcome === 'failed').length, 1);
});

test('one job is submitted at a time', async () => {
  const harness = createHarness();
  void harness.add('a');
  void harness.add('b');
  await settle();
  assert.deepEqual(harness.started, ['a']);

  harness.job('a').accept();
  await settle();
  assert.deepEqual(harness.started, ['a', 'b']);
});

test('several jobs can be submitted at once, up to the limit', async () => {
  const harness = createHarness({
    limit: 5,
    maxSending: 4,
    gate: { acquire: async () => () => {} },
  });
  for (const id of names(8)) void harness.add(id);
  await settle();

  // Four submits under way, none accepted yet.
  assert.equal(harness.started.length, 4);

  harness.job(harness.started[0]!).accept();
  await settle();
  // One more fills the limit; the accepted job still holds its slot.
  assert.equal(harness.started.length, 5);
});

test('jobs that were not sent from the queue take slots too', async () => {
  const harness = createHarness({ limit: 2 });
  harness.running.add('elsewhere');
  void harness.add('a');
  void harness.add('b');
  await harness.acceptAll();
  assert.deepEqual(harness.started, ['a']);

  harness.running.delete('elsewhere');
  harness.queue.poke();
  await harness.acceptAll();
  assert.deepEqual(harness.started, ['a', 'b']);
});

test('a node waits for the nodes it uses, in the queue or running elsewhere', async () => {
  const harness = createHarness({
    references: { video: ['image', 'outside'], sequel: ['video'] },
  });
  harness.running.add('outside');
  void harness.add('sequel');
  void harness.add('video');
  void harness.add('image');
  await harness.acceptAll();

  assert.deepEqual(harness.started, ['image']);
  assert.deepEqual(harness.waiting(), {
    sequel: 'reference',
    video: 'reference',
  });

  harness.job('image').finish();
  await harness.acceptAll();
  assert.deepEqual(harness.started, ['image']);

  harness.running.delete('outside');
  harness.urls.set('outside', '/outside');
  harness.queue.poke();
  await harness.acceptAll();
  assert.deepEqual(harness.started, ['image', 'video']);

  harness.job('video').finish();
  await harness.acceptAll();
  assert.deepEqual(harness.started, ['image', 'video', 'sequel']);
});

test('a reference without a result drops every node behind it', async () => {
  const harness = createHarness({
    references: { video: ['image'], sequel: ['video'] },
  });
  const image = harness.add('image');
  const video = harness.add('video');
  const sequel = harness.add('sequel');
  await harness.acceptAll();
  harness.job('image').finish(false);

  assert.deepEqual(await image, { outcome: 'failed' });
  assert.deepEqual(await video, { outcome: 'dropped', reason: 'reference' });
  assert.deepEqual(await sequel, { outcome: 'dropped', reason: 'reference' });
  assert.deepEqual(harness.started, ['image']);
  assert.deepEqual(harness.waiting(), {});
});

test('a node that uses nothing that is coming is dropped at once', async () => {
  const harness = createHarness({ references: { video: ['image'] } });

  assert.deepEqual(await harness.add('video'), {
    outcome: 'dropped',
    reason: 'reference',
  });
  assert.deepEqual(harness.started, []);
});

test('a reference that is generated again has to bring a new result', async () => {
  for (const succeeded of [true, false]) {
    const harness = createHarness({ references: { video: ['image'] } });
    harness.urls.set('image', '/old');
    harness.running.add('image');
    const video = harness.add('video');
    await harness.acceptAll();
    assert.deepEqual(harness.started, []);

    harness.running.delete('image');
    if (succeeded) harness.urls.set('image', '/new');
    harness.queue.poke();
    await harness.acceptAll();

    assert.deepEqual(harness.started, succeeded ? ['video'] : []);
    if (!succeeded) {
      assert.deepEqual(await video, {
        outcome: 'dropped',
        reason: 'reference',
      });
    }
  }
});

test('the longest chain of work is sent first', async () => {
  const harness = createHarness({
    limit: 1,
    references: { 'video-2': ['image'], 'video-3': ['video-2'] },
  });
  void harness.add('picture');
  void harness.add('video', { weight: 3 });
  void harness.add('video-2', { weight: 3 });
  void harness.add('video-3', { weight: 3 });
  void harness.add('image');
  await harness.acceptAll();

  for (let index = 0; index < 5; index += 1) {
    harness.job(harness.started[index]).finish();
    await harness.acceptAll();
  }

  // image starts 7 units of work, video-2 6, and the rest 3 or 1.
  assert.deepEqual(harness.started, [
    'image',
    'video-2',
    'video',
    'video-3',
    'picture',
  ]);
});

test('a job the provider has no slot for is sent again later', async () => {
  const harness = createHarness();
  const first = harness.add('a');
  await settle();
  harness.job('a').refuse();
  await settle();

  // Nothing of this tab runs, so only time can free a slot.
  assert.deepEqual(harness.waiting(), { a: 'slot' });
  assert.deepEqual(harness.started, ['a']);
  assert.equal(harness.timers[0].ms, 15_000);
  harness.timers[0].fire();
  await settle();
  assert.deepEqual(harness.started, ['a', 'a']);

  // It waits longer the next time.
  harness.job('a').refuse();
  await settle();
  assert.equal(harness.timers[1].ms, 30_000);
  harness.timers[1].fire();
  await settle();

  harness.job('a').accept();
  harness.job('a').finish();
  assert.deepEqual(await first, { outcome: 'succeeded' });
});

test('after a refusal, a job that ends lets the next one try at once', async () => {
  const harness = createHarness();
  void harness.add('a');
  void harness.add('b');
  await settle();
  harness.job('a').accept();
  await settle();
  harness.job('b').refuse();
  await settle();
  void harness.add('c');
  await settle();
  assert.deepEqual(harness.started, ['a', 'b']);

  harness.job('a').finish();
  await settle();
  // `b` keeps its place before `c`.
  assert.deepEqual(harness.started, ['a', 'b', 'b']);
  assert.equal(harness.timers[0].isOff, true);
});

test('a refused job does not drop the nodes that use it', async () => {
  const harness = createHarness({ references: { video: ['image'] } });
  void harness.add('image');
  void harness.add('video');
  await settle();
  harness.job('image').refuse();
  await settle();

  assert.deepEqual(harness.waiting(), { image: 'slot', video: 'reference' });
  harness.timers[0].fire();
  await settle();
  harness.job('image').accept();
  harness.job('image').finish();
  await harness.acceptAll();
  assert.deepEqual(harness.started, ['image', 'image', 'video']);
});

test('a crashed job counts as failed and lets the next one in', async () => {
  const harness = createHarness({ limit: 1 });
  const first = harness.add('a');
  void harness.add('b');
  await settle();
  harness.job('a').crash();

  assert.deepEqual(await first, { outcome: 'failed' });
  await settle();
  assert.deepEqual(harness.started, ['a', 'b']);
});

test('canStart is asked right before the submit', async () => {
  const taken = new Set<string>();
  const harness = createHarness();
  void harness.add('a');
  const second = harness.add('b', { canStart: () => !taken.has('b') });
  await settle();
  taken.add('b');
  harness.job('a').accept();

  assert.deepEqual(await second, { outcome: 'dropped', reason: 'changed' });
  assert.deepEqual(harness.started, ['a']);
});

test('adding a node twice keeps one of it', async () => {
  const harness = createHarness();
  const first = harness.add('a');
  const second = harness.add('a');
  await harness.acceptAll();
  harness.job('a').finish();

  assert.equal(first, second);
  assert.deepEqual(harness.started, ['a']);
});

test('a waiting node can be taken out, a sent one cannot', async () => {
  const harness = createHarness({ limit: 1 });
  void harness.add('a');
  const second = harness.add('b');
  await harness.acceptAll();

  assert.equal(harness.queue.remove('a'), false);
  assert.equal(harness.queue.remove('b'), true);
  assert.equal(harness.queue.remove('b'), false);
  assert.deepEqual(await second, { outcome: 'dropped', reason: 'removed' });

  harness.job('a').finish();
  await harness.acceptAll();
  assert.deepEqual(harness.started, ['a']);
  assert.deepEqual(harness.waiting(), {});
});

test('stopping drops what is not sent and leaves running jobs alone', async () => {
  const harness = createHarness({ limit: 1 });
  const first = harness.add('a');
  const second = harness.add('b');
  await harness.acceptAll();
  harness.queue.stop();

  assert.deepEqual(await second, { outcome: 'dropped', reason: 'stopped' });
  assert.deepEqual(harness.waiting(), {});
  harness.job('a').finish();
  assert.deepEqual(await first, { outcome: 'succeeded' });
  assert.deepEqual(harness.started, ['a']);
});

test('a refused job the user cancelled is not sent again', async () => {
  const harness = createHarness();
  const first = harness.add('a');
  await settle();
  harness.job('a').cancel();

  assert.deepEqual(await first, { outcome: 'dropped', reason: 'removed' });
  await settle();
  assert.deepEqual(harness.started, ['a']);
  assert.equal(harness.timers.length, 0);
});

test('a job that is not followed for a moment keeps its slot and holds nothing up', async () => {
  const harness = createHarness({ limit: 2 });
  void harness.add('a');
  await harness.acceptAll();
  harness.job('a').unfollow();
  void harness.add('b');
  void harness.add('c');
  await harness.acceptAll();

  assert.deepEqual(harness.started, ['a', 'b']);
  assert.deepEqual(harness.waiting(), { c: 'slot' });
});

test('a node added while its reference is being settled still gets the result', async () => {
  const harness = createHarness({ references: { video: ['image'] } });
  void harness.add('image');
  await harness.acceptAll();
  // The result is on the node, but the queue has not been told yet.
  harness.urls.set('image', '/image');
  harness.job('image').unfollow();
  void harness.add('video');
  await settle();
  assert.deepEqual(harness.waiting(), { video: 'reference' });

  harness.job('image').finish();
  await harness.acceptAll();
  assert.deepEqual(harness.started, ['image', 'video']);
});

test('nodes that use each other do not wait for one another for ever', async () => {
  const harness = createHarness({
    limit: 1,
    references: { a: ['b'], b: ['a'] },
  });
  harness.urls.set('a', '/a');
  harness.urls.set('b', '/b');
  harness.running.add('elsewhere');
  void harness.add('a');
  void harness.add('b');
  await settle();

  harness.running.delete('elsewhere');
  harness.queue.poke();
  await harness.acceptAll();
  assert.deepEqual(harness.started, ['a']);

  harness.job('a').finish();
  await harness.acceptAll();
  assert.deepEqual(harness.started, ['a', 'b']);
});

test('the limit is checked again after the wait for a turn', async () => {
  let takeTurn = () => {};
  const harness = createHarness({
    limit: 1,
    gate: {
      acquire: () =>
        new Promise((resolve) => {
          takeTurn = () => resolve(() => {});
        }),
    },
  });
  void harness.add('a');
  await settle();
  // Another job starts, for example over MCP.
  harness.running.add('elsewhere');
  takeTurn();
  await settle();
  assert.deepEqual(harness.started, []);
  assert.deepEqual(harness.waiting(), { a: 'slot' });

  harness.running.delete('elsewhere');
  harness.queue.poke();
  await settle();
  takeTurn();
  await settle();
  assert.deepEqual(harness.started, ['a']);
});
