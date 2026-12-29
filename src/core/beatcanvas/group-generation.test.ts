import assert from 'node:assert/strict';
import test from 'node:test';

import { UNCONFIRMED_SUBMIT_MESSAGE } from '@/core/effects/unconfirmed-submit';

import type { CanvasCard, CanvasCardStatus } from './canvas-types';
import {
  createSubmitGate,
  getGenerationInputKey,
  listGenerationChain,
  listQueueReferences,
  planGroupGeneration,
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

test('a card is skipped when a card it needs has no result and none is coming', () => {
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

  assert.deepEqual(runnable, [node('needs-running', 'running')]);
  assert.deepEqual(skipped, [
    { cardId: 'needs-outside', reason: 'missing_reference' },
    { cardId: 'needs-that', reason: 'missing_reference' },
    { cardId: 'running', reason: 'running' },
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

test('a node can use a result that is running or queued outside the run', () => {
  const video = makeCard('video', {
    type: 'video',
    referenceCardIds: ['image'],
  });
  const only = (
    image: CanvasCard,
    options: Partial<Omit<PlanParams, 'cards'>> = {}
  ) => plan([video, image], { memberCardIds: ['video'], ...options }).runnable;
  const idle = makeCard('image');

  assert.deepEqual(only(idle), []);
  assert.deepEqual(only(idle, { isQueued: (id) => id === 'image' }), [
    node('video', 'image'),
  ]);
  assert.deepEqual(only(idle, { isRunning: (id) => id === 'image' }), [
    node('video', 'image'),
  ]);
  assert.deepEqual(only(makeCard('image', { status: 'processing' })), [
    node('video', 'image'),
  ]);
});

test('the queue sees the generation nodes a node takes input from', () => {
  const cards = Object.fromEntries(
    [
      makeCard('done', { url: '/done.png' }),
      makeCard('busy'),
      makeOutput('busy-output', 'busy', 'pending'),
      // What undo leaves behind: still "processing", with no job anywhere.
      makeCard('undone', { status: 'processing', url: '/undone.png' }),
      makeCard('followed'),
      makeCard('asset', { kind: 'asset', url: '/a.png' }),
      makeCard('video', {
        type: 'video',
        referenceCardIds: [
          'done',
          'busy',
          'undone',
          'followed',
          'asset',
          'done',
          'gone',
        ],
      }),
    ].map((card) => [card.id, card])
  );

  assert.deepEqual(
    listQueueReferences('video', cards, (id) => id === 'followed'),
    [
      { cardId: 'done', url: '/done.png', isRunning: false },
      { cardId: 'busy', url: null, isRunning: true },
      { cardId: 'undone', url: '/undone.png', isRunning: false },
      { cardId: 'followed', url: null, isRunning: true },
    ]
  );
});

test('the composer adjusting a setting is not an edit, the user changing it is', () => {
  const keyFor = (duration: string) =>
    getGenerationInputKey('v', {
      v: makeCard('v', {
        type: 'video',
        modelId: 'muse-video',
        duration,
      } as Partial<CanvasCard>),
    });

  // 30s is not offered, so selecting the node turns it into the default.
  assert.equal(keyFor('30s'), keyFor('10s'));
  assert.notEqual(keyFor('6s'), keyFor('10s'));
});
