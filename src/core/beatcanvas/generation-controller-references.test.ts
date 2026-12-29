import assert from 'node:assert/strict';
import test from 'node:test';

import type { EffectMetadata } from '@/core/effects/client-api';
import { getRegisteredEffectById } from '@/core/effects/registered-effects';
import { getWorkspaceModelsByType } from '@/core/effects/workspace-models';
import { getGenwayModelSpec } from '@/core/generation-providers/genway-models';

import type { CanvasCard, CanvasDraftCard } from './canvas-types';
import { buildGenerationEffectInput } from './generation-controller';

const makeCard = (overrides: Partial<CanvasCard>): CanvasCard =>
  ({
    id: 'card',
    kind: 'generation',
    type: 'video',
    name: 'Node',
    url: null,
    prompt: 'Follow the boat in @Video1.',
    referenceCardIds: [],
    workflowTemplateId: null,
    status: 'idle',
    error: null,
    modelId: 'muse-video',
    aspectRatio: '16:9',
    outputQuality: '720p',
    duration: '10s',
    mode: 'quality',
    variant: 'standard',
    quality: 'standard',
    sourceGenerationId: null,
    ...overrides,
  }) as CanvasCard;

const spec = getGenwayModelSpec('muse-video')!;

const build = (reference: CanvasCard) => {
  const draftCard = makeCard({
    id: 'target',
    referenceCardIds: [reference.id],
  }) as CanvasDraftCard;
  return buildGenerationEffectInput({
    draftCard,
    canvasCards: { target: draftCard, [reference.id]: reference },
    imageModels: getWorkspaceModelsByType('ai-image'),
    videoModels: getWorkspaceModelsByType('ai-video'),
    metadataMap: {
      [spec.modelId]: {
        inputSchema: getRegisteredEffectById(spec.effectId)?.inputSchema,
      } as EffectMetadata,
    },
    runtimeMessages: {} as never,
    translate: (key: string) => key,
  });
};

test('a video node without a result is not silently left out of the request', async () => {
  await assert.rejects(
    build(makeCard({ id: 'source' })),
    /messages\.videoReferencesPending/
  );
});

test('a video node with a result is accepted as a reference', async () => {
  await assert.doesNotReject(
    build(makeCard({ id: 'source', url: 'https://media.example.com/take.mp4' }))
  );
});

test('an image node without a result still blocks the request', async () => {
  await assert.rejects(
    build(makeCard({ id: 'source', type: 'image' })),
    /messages\.imageReferencesPending/
  );
});
