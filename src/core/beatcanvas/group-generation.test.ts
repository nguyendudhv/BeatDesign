import assert from 'node:assert/strict';
import test from 'node:test';

import { UNCONFIRMED_SUBMIT_MESSAGE } from '@/core/effects/unconfirmed-submit';

import type { CanvasCard, CanvasCardStatus } from './canvas-types';
import {
  createSubmitGate,
  getGenerationInputKey,
  type GroupNodeOutcome,
  listGenerationChain,
  planGroupGeneration,
  runGroupGeneration,
} from './group-generation';
import { buildTextCard } from './text-nodes';

const makeCard = (id: string, patch: Partial<CanvasCard> = {}) =>
  ({
    ...buildTextCard({ id, name: id }),
    kind: 'generation',
    type: 'image',
    prompt: `Draw ${id}`,
    ...patch,
  }) as CanvasCard;

const makeOutput = (
  id: string,
  sourceConfigCardId: string,
  status: CanvasCardStatus
) => makeCard(id, { kind: 'output', sourceConfigCardId, status });

const makeAttempt = (id: string, capturedAt: string, patch: object) =>
  makeCard(id, {
    kind: 'output',
    sourceConfigCardId: 'a',
    generationSnapshot: { capturedAt },
    ...patch,
  } as Partial<CanvasCard>);

type PlanParams = Parameters<typeof planGroupGeneration>[0];

const plan = (
  cards: CanvasCard[],
  options: Partial<Omit<PlanParams, 'cards'>> = {}
) =>
  planGroupGeneration({
    cards: Object.fromEntries(cards.map((card) => [card.id, card])),
    memberCardIds: cards.map((card) => card.id),
    ...options,
  });

const node = (cardId: string, ...waitsFor: string[]) => ({ cardId, waitsFor });

/** Lets every promise that can settle now do so, without waiting for time. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('only image and video generation members are considered', () => {
  const { runnable, skipped } = plan([
    makeCard('image'),
    makeCard('video', { type: 'video' }),
    makeCard('analysis', { type: 'video', generationMode: 'analysis' }),
    makeCard('asset', { kind: 'asset', url: '/asset.png' }),
    makeOutput('output', 'other-card', 'failed'),
    buildTextCard({ id: 'text', name: 'Text', textContent: 'Hello' }),
  ]);

  assert.deepEqual(runnable, [node('image'), node('video')]);
  assert.deepEqual(skipped, []);
});

test('unknown and repeated member ids are ignored', () => {
  const { runnable } = plan([makeCard('a')], {
    memberCardIds: ['a', 'deleted', 'a'],
  });

  assert.deepEqual(runnable, [node('a')]);
});

test('a card that is generating is skipped as running', () => {
  const { runnable, skipped } = plan(
    [
      makeCard('pending', { status: 'pending' }),
      makeCard('processing', { status: 'processing' }),
      makeCard('by-output'),
      makeOutput('output', 'by-output', 'processing'),
      makeCard('by-activity'),
    ],
    { isRunning: (cardId) => cardId === 'by-activity' }
  );

  assert.deepEqual(runnable, []);
  assert.deepEqual(skipped, [
    { cardId: 'pending', reason: 'running' },
    { cardId: 'processing', reason: 'running' },
    { cardId: 'by-output', reason: 'running' },
    { cardId: 'by-activity', reason: 'running' },
  ]);
});

test('a card that has a result is skipped as succeeded', () => {
  const { runnable, skipped } = plan([
    makeCard('by-url', { url: '/a.png' }),
    makeCard('by-text', { resultText: 'Report' }),
    makeCard('by-output'),
    makeOutput('old', 'by-output', 'succeeded'),
    makeOutput('new', 'by-output', 'failed'),
  ]);

  assert.deepEqual(runnable, []);
  assert.deepEqual(skipped, [
    { cardId: 'by-url', reason: 'succeeded' },
    { cardId: 'by-text', reason: 'succeeded' },
    { cardId: 'by-output', reason: 'succeeded' },
  ]);
});

test('a card waiting in another group run is skipped as queued', () => {
  const { runnable, skipped } = plan([makeCard('a'), makeCard('b')], {
    isQueued: (cardId) => cardId === 'a',
  });

  assert.deepEqual(runnable, [node('b')]);
  assert.deepEqual(skipped, [{ cardId: 'a', reason: 'queued' }]);
});

test('a card without a usable prompt is skipped as blocked', () => {
  const { runnable, skipped } = plan(
    [
      makeCard('by-caller'),
      makeCard('no-prompt', { prompt: '  ' }),
      buildTextCard({ id: 'empty-text', name: 'Empty' }),
      makeCard('reads-empty-text', { referenceCardIds: ['empty-text'] }),
      buildTextCard({ id: 'script', name: 'Script', textContent: 'A boat' }),
      makeCard('reads-script', { prompt: '', referenceCardIds: ['script'] }),
    ],
    { isBlocked: (cardId) => cardId === 'by-caller' }
  );

  assert.deepEqual(runnable, [node('reads-script')]);
  assert.deepEqual(skipped, [
    { cardId: 'by-caller', reason: 'blocked' },
    { cardId: 'no-prompt', reason: 'blocked' },
    { cardId: 'reads-empty-text', reason: 'blocked' },
  ]);
});

test('the first matching reason wins', () => {
  const always = { isQueued: () => true, isBlocked: () => true };

  assert.deepEqual(
    plan([makeCard('a', { status: 'pending', url: '/a.png' })], always).skipped,
    [{ cardId: 'a', reason: 'running' }]
  );
  assert.deepEqual(plan([makeCard('a', { url: '/a.png' })], always).skipped, [
    { cardId: 'a', reason: 'succeeded' },
  ]);
  assert.deepEqual(plan([makeCard('a')], always).skipped, [
    { cardId: 'a', reason: 'queued' },
  ]);
});

test('a failed card can be submitted again', () => {
  const { runnable } = plan([
    makeCard('a', { status: 'failed', error: 'Refused.' }),
    makeCard('b'),
    makeOutput('b-output', 'b', 'failed'),
  ]);

  assert.deepEqual(runnable, [node('a'), node('b')]);
});

test('only the newest attempt decides whether a submit is unconfirmed', () => {
  const unconfirmed = {
    status: 'failed',
    error: `Provider: ${UNCONFIRMED_SUBMIT_MESSAGE}`,
  } as const;
  const refused = {
    status: 'failed',
    error: 'Provider: refused, see https://console.genway.io.',
  } as const;
  const planAttempts = (older: object, newer: object, card: object = {}) =>
    plan([
      makeCard('a', card),
      makeAttempt('newer', '2026-12-29T02:00:00.000Z', newer),
      makeAttempt('older', '2026-12-29T01:00:00.000Z', older),
      makeCard('uses-a', { referenceCardIds: ['a'] }),
    ]);

  assert.deepEqual(planAttempts(refused, unconfirmed), {
    runnable: [],
    skipped: [
      { cardId: 'a', reason: 'unconfirmed' },
      { cardId: 'uses-a', reason: 'missing_reference' },
    ],
  });
  assert.deepEqual(planAttempts(unconfirmed, refused).skipped, []);
  assert.deepEqual(
    planAttempts(refused, unconfirmed, { url: '/a.png' }).skipped,
    [{ cardId: 'a', reason: 'succeeded' }]
  );
});

test('a card is skipped when a card it needs has no result and is not submitted', () => {
  const { runnable, skipped } = plan(
    [
      makeCard('outside'),
      makeCard('needs-outside', { referenceCardIds: ['outside'] }),
      makeCard('needs-that', { referenceCardIds: ['needs-outside'] }),
      makeCard('running', { status: 'processing' }),
      makeCard('needs-running', { referenceCardIds: ['running'] }),
    ],
    {
      memberCardIds: ['needs-outside', 'needs-that', 'running', 'needs-running'],
    }
  );

  assert.deepEqual(runnable, []);
  assert.deepEqual(skipped, [
    { cardId: 'needs-outside', reason: 'missing_reference' },
    { cardId: 'needs-that', reason: 'missing_reference' },
    { cardId: 'running', reason: 'running' },
    { cardId: 'needs-running', reason: 'missing_reference' },
  ]);
});

test('finished cards, assets and deleted references need no waiting', () => {
  const { runnable } = plan(
    [
      makeCard('finished', { url: '/a.png' }),
      makeCard('asset', { kind: 'asset', url: '/b.png' }),
      makeCard('a', { referenceCardIds: ['finished', 'asset', 'deleted'] }),
    ],
    { memberCardIds: ['a'] }
  );

  assert.deepEqual(runnable, [node('a')]);
});

test('prerequisites come first and the rest keeps the member order', () => {
  const { runnable, skipped } = plan([
    makeCard('last', { type: 'video', referenceCardIds: ['middle', 'first'] }),
    makeCard('middle', { referenceCardIds: ['first', 'first'] }),
    makeCard('free'),
    makeCard('first'),
  ]);

  assert.deepEqual(runnable, [
    node('free'),
    node('first'),
    node('middle', 'first'),
    node('last', 'middle', 'first'),
  ]);
  assert.deepEqual(skipped, []);
});

test('cards that wait for each other are skipped with everything behind them', () => {
  const { runnable, skipped } = plan([
    makeCard('a', { referenceCardIds: ['b'] }),
    makeCard('b', { referenceCardIds: ['a'] }),
    makeCard('behind', { referenceCardIds: ['b'] }),
    makeCard('self', { referenceCardIds: ['self'] }),
    makeCard('free'),
  ]);

  assert.deepEqual(runnable, [node('free')]);
  assert.deepEqual(
    skipped,
    ['a', 'b', 'behind', 'self'].map((cardId) => ({
      cardId,
      reason: 'missing_reference',
    }))
  );
});

/** A gate on a clock that only moves when the gate sleeps or a test says so. */
const createTestGate = (minIntervalMs?: number) => {
  const clock = { time: 0 };
  const sleeps: number[] = [];
  const gate = createSubmitGate({
    minIntervalMs,
    now: () => clock.time,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock.time += ms;
    },
  });
  return { clock, gate, sleeps };
};

test('the gate lets the next one in only after a release, in order', async () => {
  const { gate } = createTestGate(0);
  const entered: string[] = [];
  const enter = async (name: string) => {
    const release = await gate.acquire();
    entered.push(name);
    return release;
  };

  const first = enter('first');
  const second = enter('second');
  const third = enter('third');
  await settle();
  assert.deepEqual(entered, ['first']);

  const releaseFirst = await first;
  releaseFirst();
  releaseFirst();
  await settle();
  assert.deepEqual(entered, ['first', 'second']);

  // A late second call must not let someone in while another one is inside.
  releaseFirst();
  await settle();
  assert.deepEqual(entered, ['first', 'second']);

  (await second)();
  await third;
  assert.deepEqual(entered, ['first', 'second', 'third']);
});

test('the gate keeps a pause after each release', async () => {
  const { clock, gate, sleeps } = createTestGate();

  const releaseFirst = await gate.acquire();
  assert.deepEqual(sleeps, []);
  clock.time = 900;
  releaseFirst();

  const releaseSecond = await gate.acquire();
  assert.deepEqual(sleeps, [600]);
  releaseSecond();
  clock.time += 250;

  const releaseThird = await gate.acquire();
  assert.deepEqual(sleeps, [600, 350]);
  releaseThird();
  clock.time += 600;

  await gate.acquire();
  assert.deepEqual(sleeps, [600, 350]);
});

type RunParams = Parameters<typeof runGroupGeneration>[0];

/** A group run whose jobs are submitted and finished by the test. */
const startRun = (
  runnable: RunParams['runnable'],
  overrides: Partial<RunParams> = {}
) => {
  const submitted: string[] = [];
  const dequeued: string[] = [];
  const jobs: Record<
    string,
    {
      accept: () => void;
      finish: (succeeded: boolean) => void;
      drop: () => void;
      crash: (error: Error) => void;
    }
  > = {};
  const done = runGroupGeneration({
    runnable,
    gate: createTestGate().gate,
    canStart: () => true,
    run: (cardId, { onSubmitted }) => {
      submitted.push(cardId);
      return new Promise<GroupNodeOutcome>((resolve, reject) => {
        jobs[cardId] = {
          accept: onSubmitted,
          finish: (succeeded) => resolve(succeeded ? 'succeeded' : 'failed'),
          drop: () => resolve('dropped'),
          crash: reject,
        };
      });
    },
    onDequeued: (cardId) => dequeued.push(cardId),
    ...overrides,
  });
  return { dequeued, done, jobs, submitted };
};

test('the next node is submitted once the previous submit is accepted', async () => {
  const { dequeued, done, jobs, submitted } = startRun([node('a'), node('b')]);
  await settle();
  assert.deepEqual(submitted, ['a']);
  assert.deepEqual(dequeued, []);

  jobs.a.accept();
  await settle();
  assert.deepEqual(submitted, ['a', 'b']);
  assert.deepEqual(dequeued, ['a']);

  jobs.b.accept();
  jobs.b.finish(true);
  jobs.a.finish(true);
  assert.deepEqual(await done, {
    succeeded: ['a', 'b'],
    failed: [],
    dropped: [],
  });
  assert.deepEqual(dequeued, ['a', 'b']);
});

test('a refused or crashed submit counts as failed and lets the others go on', async () => {
  const { dequeued, done, jobs, submitted } = startRun([
    node('refused'),
    node('crashed'),
    node('fine'),
  ]);
  await settle();
  jobs.refused.finish(false);
  await settle();
  jobs.crashed.crash(new Error('Unexpected.'));
  await settle();
  assert.deepEqual(submitted, ['refused', 'crashed', 'fine']);
  jobs.fine.accept();
  jobs.fine.finish(true);

  assert.deepEqual(await done, {
    succeeded: ['fine'],
    failed: ['refused', 'crashed'],
    dropped: [],
  });
  assert.deepEqual(dequeued, ['refused', 'crashed', 'fine']);
});

test('a node waits for its prerequisite without holding up the others', async () => {
  const { dequeued, done, jobs, submitted } = startRun([
    node('image'),
    node('video', 'image'),
    node('free'),
  ]);
  await settle();
  jobs.image.accept();
  await settle();
  jobs.free.accept();
  await settle();
  assert.deepEqual(submitted, ['image', 'free']);
  assert.deepEqual(dequeued, ['image', 'free']);

  jobs.image.finish(true);
  await settle();
  assert.deepEqual(submitted, ['image', 'free', 'video']);
  jobs.video.finish(true);
  jobs.free.finish(true);

  assert.deepEqual(await done, {
    succeeded: ['image', 'video', 'free'],
    failed: [],
    dropped: [],
  });
});

test('a failed prerequisite drops every node behind it', async () => {
  const { dequeued, done, jobs, submitted } = startRun([
    node('image'),
    node('video', 'image'),
    node('sequel', 'video'),
  ]);
  await settle();
  jobs.image.accept();
  jobs.image.finish(false);

  assert.deepEqual(await done, {
    succeeded: [],
    failed: ['image'],
    dropped: ['video', 'sequel'],
  });
  assert.deepEqual(submitted, ['image']);
  assert.deepEqual(dequeued, ['image', 'video', 'sequel']);
});

test('a node whose prerequisite is not part of the run is dropped', async () => {
  const { done, submitted } = startRun([node('video', 'image')]);

  assert.deepEqual((await done).dropped, ['video']);
  assert.deepEqual(submitted, []);
});

test('canStart is asked right before the submit and can drop the node', async () => {
  const taken = new Set<string>();
  const { dequeued, done, jobs, submitted } = startRun(
    [node('a'), node('b'), node('c')],
    { canStart: (cardId) => !taken.has(cardId) }
  );
  await settle();
  taken.add('b');
  jobs.a.accept();
  jobs.a.finish(true);
  await settle();
  jobs.c.finish(true);

  assert.deepEqual(await done, {
    succeeded: ['a', 'c'],
    failed: [],
    dropped: ['b'],
  });
  assert.deepEqual(submitted, ['a', 'c']);
  assert.deepEqual(dequeued, ['a', 'b', 'c']);
});

test('a node that is withdrawn during its submit counts as dropped', async () => {
  const { dequeued, done, jobs, submitted } = startRun([
    node('a'),
    node('uses-a', 'a'),
    node('b'),
  ]);
  await settle();
  jobs.a.drop();
  await settle();
  jobs.b.finish(true);

  assert.deepEqual(await done, {
    succeeded: ['b'],
    failed: [],
    dropped: ['a', 'uses-a'],
  });
  assert.deepEqual(submitted, ['a', 'b']);
  assert.deepEqual([...dequeued].sort(), ['a', 'b', 'uses-a']);
});

test('stopping drops the nodes that are not submitted yet', async () => {
  let stopped = false;
  const { dequeued, done, jobs, submitted } = startRun(
    [node('a'), node('b'), node('after-a', 'a')],
    { shouldStop: () => stopped }
  );
  await settle();
  stopped = true;
  jobs.a.accept();
  jobs.a.finish(true);

  assert.deepEqual(await done, {
    succeeded: ['a'],
    failed: [],
    dropped: ['b', 'after-a'],
  });
  assert.deepEqual(submitted, ['a']);
  assert.deepEqual([...dequeued].sort(), ['a', 'after-a', 'b']);
});

test('two group runs on one gate never submit at the same time', async () => {
  const { gate, sleeps } = createTestGate();
  const left = startRun([node('a'), node('b')], { gate });
  const right = startRun([node('c')], { gate });
  await settle();
  assert.deepEqual([...left.submitted, ...right.submitted], ['a']);

  left.jobs.a.finish(true);
  await settle();
  assert.deepEqual(right.submitted, []);
  left.jobs.b.finish(true);
  await settle();
  right.jobs.c.finish(true);

  await Promise.all([left.done, right.done]);
  assert.deepEqual(right.submitted, ['c']);
  assert.deepEqual(sleeps, [600, 600]);
});

const keyCards = {
  still: makeCard('still'),
  clip: makeCard('clip', { type: 'video' }),
  script: buildTextCard({ id: 'script', name: 'Script', textContent: 'Act 1' }),
  shot: makeCard('shot', {
    type: 'video',
    modelId: 'seedance-2',
    referenceCardIds: ['script', 'still'],
  }),
};
const keyWith = (
  patches: Partial<Record<keyof typeof keyCards, Partial<CanvasCard>>>
) =>
  getGenerationInputKey(
    'shot',
    Object.fromEntries(
      Object.entries(keyCards).map(([id, card]) => [
        id,
        { ...card, ...patches[id as keyof typeof keyCards] } as CanvasCard,
      ])
    )
  );

test('the input key changes with everything the user decides', () => {
  const changes: Array<Parameters<typeof keyWith>[0]> = [
    { shot: { type: 'image' } },
    { shot: { modelId: 'veo-3.1' } },
    { shot: { prompt: 'Something else' } },
    { shot: { aspectRatio: '9:16' } },
    { shot: { outputQuality: '1080p' } },
    { shot: { duration: '10s' } },
    { shot: { language: 'en' } as Partial<CanvasCard> },
    { shot: { mode: 'fast' } as Partial<CanvasCard> },
    { shot: { variant: 'pro' } as Partial<CanvasCard> },
    { shot: { quality: 'high' } as Partial<CanvasCard> },
    { shot: { sound: true } },
    { shot: { characterOrientation: 'image' } },
    { shot: { backgroundSource: 'input_image' } },
    { shot: { referenceCardIds: ['script'] } },
    { shot: { referenceCardIds: ['still', 'script'] } },
    { script: { textContent: 'Act 2' } },
    { script: { name: 'Renamed' } },
  ];

  const keys = changes.map(keyWith);
  assert.equal(new Set([keyWith({}), ...keys]).size, changes.length + 1);
});

test('the input key ignores results and progress', () => {
  for (const change of [
    { still: { url: '/still.png', assetId: 'asset', pinnedOutputId: 'take' } },
    { still: { status: 'processing' } as Partial<CanvasCard> },
    { shot: { status: 'pending', error: 'Refused.' } as Partial<CanvasCard> },
  ]) {
    assert.equal(keyWith(change), keyWith({}));
  }
  assert.equal(getGenerationInputKey('deleted', keyCards), null);
});

test('an aspect ratio taken from the referenced clip is not a decision', () => {
  const motion = { modelId: 'kling-3-motion-control' };

  assert.equal(
    keyWith({ shot: { ...motion, aspectRatio: '9:16' } }),
    keyWith({ shot: { ...motion, aspectRatio: '16:9' } })
  );
});

const byId = (...cards: CanvasCard[]) =>
  Object.fromEntries(cards.map((card) => [card.id, card]));

test('a chain lists what a node still waits for, prerequisites first', () => {
  const cards = byId(
    makeCard('sheet', { url: '/sheet.png' }),
    makeCard('one', { type: 'video', referenceCardIds: ['sheet'] }),
    makeCard('two', { type: 'video', referenceCardIds: ['sheet', 'one'] }),
    makeCard('three', { type: 'video', referenceCardIds: ['two', 'sheet'] })
  );

  assert.deepEqual(listGenerationChain('three', cards), ['one', 'two', 'three']);
  assert.deepEqual(listGenerationChain('one', cards), ['one']);
});

test('a chain ends at a loop and ignores references that are not media', () => {
  const cards = byId(
    makeCard('report', { type: 'text' }),
    makeCard('a', { referenceCardIds: ['b', 'report'] }),
    makeCard('b', { referenceCardIds: ['a'] })
  );

  assert.deepEqual(listGenerationChain('a', cards), ['b', 'a']);
});

test('the node the user asked for runs again although it has a result', () => {
  const cards = [
    makeCard('one', { type: 'video' }),
    makeCard('two', {
      type: 'video',
      url: '/two.mp4',
      referenceCardIds: ['one'],
    }),
  ];

  assert.deepEqual(plan(cards).runnable, [node('one')]);
  assert.deepEqual(plan(cards, { requestedCardId: 'two' }).runnable, [
    node('one'),
    node('two', 'one'),
  ]);
});
