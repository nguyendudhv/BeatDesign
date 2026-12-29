import assert from 'node:assert/strict';
import test from 'node:test';

import { applyCanvasOperations } from '@/core/commands/canvas-commands';
import { canvasCardSchema, canvasOperationSchema } from '@/core/commands/schema';
import {
  createEmptyProjectSnapshot,
  normalizeProjectSnapshotCard,
} from '@/core/projects/project-snapshot';

import {
  formatCardSchedule,
  formatScheduleTime,
  parseScheduleTime,
} from './card-schedule';
import { buildTextCard } from './text-nodes';

const node = {
  ...buildTextCard({ id: 'v1', name: '01A' }),
  kind: 'generation' as const,
  type: 'video' as const,
  prompt: 'A mother ibex on the dam wall',
};

test('times are read as seconds, minutes or hours and written back', () => {
  assert.equal(parseScheduleTime('90'), 90);
  assert.equal(parseScheduleTime(' 1:30.5 '), 90.5);
  assert.equal(parseScheduleTime('1:02:03'), 3723);
  assert.equal(parseScheduleTime(''), null);
  for (const bad of ['-1', '1:75', '1:5.5:00', 'ten', '0:10s']) {
    assert.equal(parseScheduleTime(bad), undefined, bad);
  }
  assert.equal(formatScheduleTime(0), '0:00');
  assert.equal(formatScheduleTime(590.5), '9:50.5');
  assert.equal(formatScheduleTime(3723), '1:02:03');
  assert.equal(
    formatCardSchedule({ index: 1, startTime: 0, endTime: 10 }),
    '#1 · 0:00–0:10'
  );
  assert.equal(formatCardSchedule({}), '');
});

test('a saved card keeps a valid schedule and gains no empty keys', () => {
  const kept = normalizeProjectSnapshotCard({
    ...node,
    index: 3,
    startTime: 20,
    endTime: 30,
  });
  assert.deepEqual(
    [kept?.index, kept?.startTime, kept?.endTime],
    [3, 20, 30]
  );
  const dropped = normalizeProjectSnapshotCard({
    ...node,
    index: null,
    startTime: 20,
    endTime: 5,
  });
  assert.equal('index' in dropped!, false);
  assert.equal(dropped?.startTime, 20);
  assert.equal('endTime' in dropped!, false);
  // What an Agent reads back from the Canvas is accepted when it sends it again.
  assert.equal(canvasCardSchema.parse(kept).startTime, 20);
});

test('an Agent sets a schedule without resending the card', () => {
  const source = { ...createEmptyProjectSnapshot(), cards: [node] };
  const apply = (document: typeof source, patch: object) =>
    applyCanvasOperations(document, [
      canvasOperationSchema.parse({
        type: 'set_card_schedule',
        cardId: 'v1',
        ...patch,
      }),
    ] as never).document as typeof source;

  const timed = apply(source, { index: 1, startTime: 0, endTime: 10 });
  assert.equal(timed.cards[0]?.prompt, node.prompt);
  assert.equal(formatCardSchedule(timed.cards[0]!), '#1 · 0:00–0:10');

  const moved = apply(timed, { startTime: 5 });
  assert.equal(formatCardSchedule(moved.cards[0]!), '#1 · 0:05–0:10');

  const cleared = apply(moved, {
    index: null,
    startTime: null,
    endTime: null,
  });
  assert.equal(formatCardSchedule(cleared.cards[0]!), '');
  assert.equal('startTime' in cleared.cards[0]!, false);

  assert.throws(() => apply(source, { endTime: 10 }), /an end needs a start/);
  assert.throws(
    () => apply(timed, { startTime: 30 }),
    /endTime is not valid/
  );
});
