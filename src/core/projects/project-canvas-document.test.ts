import assert from 'node:assert/strict';
import test from 'node:test';

import { canvasCardSchema } from '@/core/commands/schema';
import { createProjectSnapshotRestorePlan } from './project-canvas-document';
import { normalizeProjectSnapshotDocument } from './project-snapshot';

const draft = (prompt: string, extra: Record<string, unknown> = {}) => ({
  id: 'shape:draft',
  kind: 'generation',
  type: 'video',
  name: 'Video draft',
  prompt,
  referenceCardIds: [],
  status: 'idle',
  modelId: 'seedance-2',
  aspectRatio: '16:9',
  ...extra,
});

/** Keys in the order the browser builds them, not the order of the schema. */
const output = (id: string, prompt: string, capturedAt: string) => ({
  ...draft(prompt),
  id,
  kind: 'output',
  status: 'succeeded',
  url: '/result.mp4',
  referenceCardIds: ['shape:draft'],
  sourceConfigCardId: 'shape:draft',
  generationRunId: `run:${id}`,
  generationSnapshot: {
    type: 'video',
    generationMode: 'video',
    prompt,
    referenceCardIds: [],
    resolvedPrompt: prompt,
    textReferences: [
      { name: 'Note', cardId: 'shape:note', textRole: 'note', textContent: 'x' },
    ],
    workflowTemplateId: null,
    modelId: 'seedance-2',
    aspectRatio: '16:9',
    outputQuality: '1080p',
    duration: '5s',
    mode: 'quality',
    variant: 'standard',
    quality: 'standard',
    resultText: null,
    capturedAt,
  },
});

const documentOf = (cards: unknown[]) =>
  normalizeProjectSnapshotDocument({ version: 4, cards, frames: {} });

const restoredPrompt = (cards: unknown[]) =>
  createProjectSnapshotRestorePlan(documentOf(cards)).draftCards[0]?.card.prompt;

test('a saved canvas reads the same as the one the browser sent', () => {
  // The editor compares the two as text before it submits a generation.
  const sent = documentOf([
    draft('monkey'),
    output('output:one', 'monkey', '2026-01-01T00:00:00.000Z'),
  ]);
  const saved = documentOf(sent.cards.map((card) => canvasCardSchema.parse(card)));

  assert.equal(JSON.stringify(saved), JSON.stringify(sent));
});

test('an empty card shows the prompt of the result it displays', () => {
  const results = [
    output('output:old', 'first take', '2026-01-01T00:00:00.000Z'),
    output('output:new', 'second take', '2026-01-02T00:00:00.000Z'),
  ];

  assert.equal(
    restoredPrompt([draft('', { pinnedOutputId: 'output:old' }), ...results]),
    'first take'
  );
  assert.equal(restoredPrompt([draft(''), ...results]), 'second take');
});

test('a prompt being written is never replaced', () => {
  assert.equal(
    restoredPrompt([
      draft('next idea'),
      output('output:one', 'monkey', '2026-01-01T00:00:00.000Z'),
    ]),
    'next idea'
  );
});

test('a node gets the file of the result it displays, so it can be referenced', () => {
  const take = (id: string, assetId: string, capturedAt: string) => ({
    ...output(id, 'monkey', capturedAt),
    url: `/api/app/projects/p/assets/${assetId}`,
    assetId,
  });
  const restoredCard = (cards: unknown[]) =>
    createProjectSnapshotRestorePlan(documentOf(cards)).draftCards[0]!.card;

  const card = restoredCard([
    draft('monkey', { pinnedOutputId: 'output:old' }),
    take('output:old', 'first', '2026-01-01T00:00:00.000Z'),
    take('output:new', 'second', '2026-01-02T00:00:00.000Z'),
  ]);
  assert.equal(card.url, '/api/app/projects/p/assets/first');
  assert.equal(card.assetId, 'first');

  const failed = {
    ...take('output:bad', 'bad', '2026-01-01T00:00:00.000Z'),
    status: 'failed',
  };
  assert.equal(restoredCard([draft('monkey'), failed]).url, null);
});
