import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyEditorOperations,
  type EditorOperation,
} from '@/core/commands/editor-commands';

import { planTimelineOperations, type TimelineEntry } from './scheduled-clips';
import {
  createTimelineDocument,
  type TimelineDocument,
} from './timeline-document';

const entry = (
  id: string,
  patch: Partial<TimelineEntry> = {}
): TimelineEntry => ({
  cardId: id,
  assetId: `asset-${id}`,
  name: id,
  sourceType: 'video',
  sourceDuration: 10,
  ...patch,
});

const empty = () =>
  createTimelineDocument({ projectId: 'p', name: 'Timeline' });

/** Runs the plan through the same command code the server uses. */
const add = (
  document: TimelineDocument,
  entries: TimelineEntry[],
  batchId = 'batch'
) => {
  const plan = planTimelineOperations({ document, entries, batchId });
  const operations = plan.operations.map((operation: EditorOperation) =>
    operation.type === 'add_clip'
      ? { ...operation, sourceUrl: `/media/${operation.assetId}` }
      : operation
  );
  const next = operations.length
    ? applyEditorOperations(document, operations).document
    : document;
  return { ...plan, document: next };
};

const clips = (document: TimelineDocument) =>
  document.tracks
    .filter((track) => track.kind === 'video')
    .flatMap((track) => track.clips)
    .sort((left, right) => left.startTime - right.startTime)
    .map(
      (clip) => `${clip.name} ${clip.startTime}+${clip.duration}`
    );

test('clips land on their seconds, leaving room for the ones not made yet', () => {
  const later = add(empty(), [
    entry('02A', { index: 4, startTime: 30, endTime: 40 }),
    entry('01A', { index: 1, startTime: 0, endTime: 10 }),
  ]);
  assert.deepEqual(clips(later.document), ['01A 0+10', '02A 30+10']);

  const filled = add(later.document, [
    entry('01A', { startTime: 0, endTime: 10 }),
    entry('01B', { startTime: 10, endTime: 20 }),
  ]);
  assert.equal(filled.alreadyPlaced, 1);
  assert.deepEqual(clips(filled.document), [
    '01A 0+10',
    '01B 10+10',
    '02A 30+10',
  ]);
});

test('footage longer than its place is cut, shorter footage leaves a gap', () => {
  const result = add(empty(), [
    entry('long', { startTime: 0, endTime: 4 }),
    entry('short', { startTime: 4, endTime: 20, sourceDuration: 5 }),
  ]);
  assert.deepEqual(clips(result.document), ['long 0+4', 'short 4+5']);
});

test('a taken place is reported instead of covered', () => {
  const first = add(empty(), [entry('a', { startTime: 0, endTime: 10 })]);
  const second = add(first.document, [
    entry('b', { startTime: 5, endTime: 15 }),
    entry('c', { startTime: 20, endTime: 30 }),
    entry('d', { startTime: 20, endTime: 30 }),
  ]);
  assert.deepEqual(second.occupied.sort(), ['b', 'd']);
  assert.deepEqual(clips(second.document), ['a 0+10', 'c 20+10']);
});

test('a new take replaces its clip and two nodes can swap places', () => {
  const first = add(empty(), [
    entry('a', { startTime: 0, endTime: 10 }),
    entry('b', { startTime: 10, endTime: 20 }),
  ]);
  const retaken = add(first.document, [
    entry('a', { startTime: 0, endTime: 10, assetId: 'take-2', name: 'a2' }),
  ]);
  assert.deepEqual(clips(retaken.document), ['a2 0+10', 'b 10+10']);

  const swapped = add(first.document, [
    entry('a', { startTime: 10, endTime: 20 }),
    entry('b', { startTime: 0, endTime: 10 }),
  ]);
  assert.deepEqual(clips(swapped.document), ['b 0+10', 'a 10+10']);
});

test('a node that cannot move keeps its clip, and that place stays taken', () => {
  const first = add(empty(), [
    entry('a', { startTime: 0, endTime: 10 }),
    entry('b', { startTime: 10, endTime: 20 }),
    entry('wall', { startTime: 40, endTime: 50 }),
  ]);
  const result = add(first.document, [
    entry('a', { startTime: 10, endTime: 20 }),
    entry('b', { startTime: 40, endTime: 50 }),
  ]);
  assert.deepEqual(result.occupied.sort(), ['a', 'b']);
  assert.deepEqual(clips(result.document), ['a 0+10', 'b 10+10', 'wall 40+10']);
});

test('clips without a time follow the others in index order', () => {
  const result = add(empty(), [
    entry('second', { index: 2 }),
    entry('unnumbered'),
    entry('timed', { startTime: 0, endTime: 10 }),
    entry('first', { index: 1 }),
  ]);
  assert.deepEqual(clips(result.document), [
    'timed 0+10',
    'first 10+10',
    'second 20+10',
    'unnumbered 30+10',
  ]);
});
