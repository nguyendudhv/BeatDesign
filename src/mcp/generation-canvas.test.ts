import assert from 'node:assert/strict';
import test from 'node:test';

import type { CanvasCard } from '@/core/beatcanvas/canvas-types';
import { buildTextCard } from '@/core/beatcanvas/text-nodes';
import { getGenerationModelDescriptor } from '@/core/generation-providers';
import { prepareCanvasGenerationSubmission } from './generation-canvas';

const video = (id: string, patch: object = {}) =>
  ({
    ...buildTextCard({ id, name: id }),
    kind: 'generation',
    type: 'video',
    modelId: 'muse-video',
    prompt: `Film ${id}`,
    duration: '10s',
    outputQuality: '720p',
    aspectRatio: '16:9',
    ...patch,
  }) as CanvasCard;

test('a video finished through MCP can be referenced by the next one', () => {
  // MCP keeps the file on the output card and only pins it on the node.
  const cards = [
    video('first', { pinnedOutputId: 'take' }),
    video('take', {
      kind: 'output',
      sourceConfigCardId: 'first',
      status: 'succeeded',
      assetId: 'asset-1',
      url: '/api/app/projects/p/assets/asset-1',
      generationSnapshot: { capturedAt: '2026-12-29T00:00:00.000Z' },
    }),
    video('second', { referenceCardIds: ['first'] }),
  ];

  const { request } = prepareCanvasGenerationSubmission({
    cards,
    sourceCardId: 'second',
    submitted: {
      mode: 'video',
      modelId: 'muse-video',
      prompt: 'Film second',
      references: [],
      parameters: {},
    },
    descriptor: getGenerationModelDescriptor('muse-video')!,
    outputCardId: 'next-take',
    generationRunId: 'run',
    capturedAt: '2026-12-29T01:00:00.000Z',
  });

  assert.deepEqual(
    request.references.map(({ assetId, role }) => ({ assetId, role })),
    [{ assetId: 'asset-1', role: 'source' }]
  );
});
