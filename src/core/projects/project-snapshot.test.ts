import assert from 'node:assert/strict';
import test from 'node:test';

import {
  normalizeProjectSnapshotDocument,
  hasProjectSnapshotVersionConflict,
  isDestructiveEmptyProjectSnapshot,
  ProjectSnapshotValidationError,
} from './project-snapshot';

test('requires the current base version before changing a saved snapshot', () => {
  assert.equal(
    hasProjectSnapshotVersionConflict({
      currentVersion: 4,
      baseVersion: 4,
      documentChanged: true,
    }),
    false
  );
  assert.equal(
    hasProjectSnapshotVersionConflict({
      currentVersion: 4,
      baseVersion: 3,
      documentChanged: true,
    }),
    true
  );
  assert.equal(
    hasProjectSnapshotVersionConflict({
      currentVersion: 4,
      baseVersion: undefined,
      documentChanged: true,
    }),
    true
  );
  assert.equal(
    hasProjectSnapshotVersionConflict({
      currentVersion: 4,
      baseVersion: 3,
      documentChanged: false,
    }),
    false
  );
});

test('detects only non-empty to empty snapshot replacement as destructive', () => {
  const empty = normalizeProjectSnapshotDocument({ version: 3, cards: [], frames: {} });
  const populated = normalizeProjectSnapshotDocument({
    version: 3,
    cards: [
      {
        id: 'asset-1',
        assetId: 'asset-1',
        kind: 'asset',
        type: 'image',
        name: 'Reference',
        url: '/api/app/projects/project-1/assets/asset-1',
        prompt: '',
        referenceCardIds: [],
        workflowTemplateId: null,
        status: 'succeeded',
        error: null,
        modelId: '',
        aspectRatio: '1:1',
        outputQuality: '1k',
        duration: '5s',
        mode: 'quality',
        variant: 'standard',
        quality: 'standard',
        sourceGenerationId: null,
      },
    ],
    frames: {},
  });

  assert.equal(
    isDestructiveEmptyProjectSnapshot({ previous: populated, next: empty }),
    true
  );
  assert.equal(
    isDestructiveEmptyProjectSnapshot({ previous: populated, next: populated }),
    false
  );
  assert.equal(
    isDestructiveEmptyProjectSnapshot({ previous: empty, next: empty }),
    false
  );
});

const snapshotWithCards = (count: number) => ({
  cards: Array.from({ length: count }, (_, index) => ({
    id: `card-${index}`,
    kind: 'asset',
    type: 'image',
    name: `Card ${index}`,
  })),
  frames: {},
});

test('holds as many cards as a large batch with its results needs', () => {
  assert.equal(
    normalizeProjectSnapshotDocument(snapshotWithCards(500)).cards.length,
    500
  );
});

test('rejects snapshots with an excessive number of cards', () => {
  assert.throws(
    () => normalizeProjectSnapshotDocument(snapshotWithCards(501)),
    ProjectSnapshotValidationError
  );
});

test('drops invalid card kinds and orphan frames', () => {
  assert.deepEqual(
    normalizeProjectSnapshotDocument({
      cards: [
        { id: 'bad', kind: 'script', type: 'image', name: 'Bad' },
        { id: 'good', kind: 'asset', type: 'image', name: 'Good' },
      ],
      frames: {
        good: { x: 0, y: 0, w: 100, h: 100 },
        orphan: { x: 0, y: 0, w: 100, h: 100 },
      },
    }).frames,
    { good: { x: 0, y: 0, w: 100, h: 100 } }
  );
});

test('keeps a valid canvas camera and drops an invalid one', () => {
  assert.deepEqual(
    normalizeProjectSnapshotDocument({
      cards: [],
      frames: {},
      camera: { x: 320, y: -180, z: 0.75 },
    }).camera,
    { x: 320, y: -180, z: 0.75 }
  );

  assert.equal(
    normalizeProjectSnapshotDocument({
      cards: [],
      frames: {},
      camera: { x: 0, y: 0, z: 0 },
    }).camera,
    undefined
  );
});

test('persists Canvas video analysis mode, depth, and text output', () => {
  const normalized = normalizeProjectSnapshotDocument({
    version: 3,
    cards: [
      {
        id: 'analysis-1',
        kind: 'generation',
        type: 'video',
        generationMode: 'analysis',
        analysisDepth: 'deep',
        name: 'Analyze',
        url: null,
        resultText: '00:00 The subject enters frame.',
        prompt: 'Return timestamps.',
        referenceCardIds: ['video-1'],
        workflowTemplateId: null,
        status: 'idle',
        error: null,
        modelId: 'video-analysis',
        aspectRatio: '16:9',
        outputQuality: '720p',
        duration: '5s',
        mode: 'quality',
        variant: 'standard',
        quality: 'standard',
        sourceGenerationId: null,
      },
    ],
    frames: {},
  });

  assert.equal(normalized.cards[0]?.generationMode, 'analysis');
  assert.equal(normalized.cards[0]?.analysisDepth, 'deep');
  assert.equal(
    normalized.cards[0]?.resultText,
    '00:00 The subject enters frame.'
  );
});

test('persists Audio Asset and Timeline nodes across Canvas reloads', () => {
  const normalized = normalizeProjectSnapshotDocument({
    version: 3,
    cards: [
      {
        id: 'audio-1',
        kind: 'asset',
        type: 'audio',
        name: 'Background music',
        url: '/api/app/projects/project-1/assets/audio-1',
        audioRole: 'music',
        durationSec: 5,
      },
      {
        id: 'timeline:one',
        kind: 'asset',
        type: 'timeline',
        name: 'Timeline 1',
        url: null,
        timelineId: 'one',
        durationSec: 4,
        clipCount: 2,
      },
    ],
    frames: {
      'audio-1': { x: 0, y: 0, w: 320, h: 104 },
      'timeline:one': { x: 380, y: 0, w: 360, h: 220 },
    },
  });

  assert.equal(normalized.cards[0]?.type, 'audio');
  assert.equal(normalized.cards[0]?.audioRole, 'music');
  assert.equal(normalized.cards[1]?.type, 'timeline');
  assert.equal(normalized.cards[1]?.clipCount, 2);
  assert.ok(normalized.frames['timeline:one']);
});

test('keeps removed models, their settings and the sound choice of saved cards', () => {
  const settings = {
    modelId: 'veo-3.1',
    aspectRatio: 'adaptive',
    outputQuality: '4k',
    duration: '12s',
    mode: 'lite',
    variant: 'standard',
    quality: 'standard',
    sound: false,
  };
  const base = {
    type: 'video',
    name: 'Saved',
    url: null,
    prompt: 'A saved prompt',
    referenceCardIds: [],
    workflowTemplateId: null,
    status: 'idle',
    error: null,
    sourceGenerationId: null,
    ...settings,
  };
  const { cards } = normalizeProjectSnapshotDocument({
    version: 3,
    cards: [
      { ...base, id: 'draft-1', kind: 'generation' },
      {
        ...base,
        id: 'output-1',
        kind: 'output',
        sourceConfigCardId: 'draft-1',
        generationRunId: 'run-1',
        generationSnapshot: {
          type: 'video',
          prompt: 'A saved prompt',
          referenceCardIds: [],
          workflowTemplateId: null,
          capturedAt: '2026-08-24T00:00:00.000Z',
          ...settings,
        },
      },
    ],
    frames: {},
  });
  const pickSettings = (value: object | undefined) =>
    Object.fromEntries(
      Object.entries(value ?? {}).filter(([key]) => key in settings)
    );

  assert.deepEqual(pickSettings(cards[0]), settings);
  const output = cards[1];
  assert.ok(output?.kind === 'output');
  assert.deepEqual(pickSettings(output.generationSnapshot), settings);
});
