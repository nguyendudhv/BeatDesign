import assert from 'node:assert/strict';
import test from 'node:test';

import { getWorkspaceModelsByType } from '@/core/effects/workspace-models';

import type { CanvasCard, CanvasDraftCard } from './canvas-types';
import { buildGenerationEffectInput } from './generation-controller';

const makeCard = (overrides: Partial<CanvasCard>): CanvasCard =>
  ({
    id: 'card',
    kind: 'asset',
    type: 'video',
    name: 'Source video',
    url: 'https://media.example.com/source.mp4',
    prompt: '',
    referenceCardIds: [],
    workflowTemplateId: null,
    status: 'succeeded',
    error: null,
    modelId: '',
    aspectRatio: '16:9',
    outputQuality: '720p',
    duration: '5s',
    mode: 'quality',
    variant: 'standard',
    quality: 'standard',
    sourceGenerationId: null,
    ...overrides,
  }) as CanvasCard;

test('a saved analysis card cannot be submitted and is not turned into a video request', async () => {
  const video = makeCard({ id: 'video-1' });
  const draft = makeCard({
    id: 'draft-1',
    kind: 'generation',
    generationMode: 'analysis',
    analysisDepth: 'deep',
    name: 'Analyze',
    url: null,
    prompt: 'Return timestamps for every action change.',
    referenceCardIds: [video.id],
    modelId: 'video-analysis',
    status: 'idle',
  }) as CanvasDraftCard;

  await assert.rejects(
    buildGenerationEffectInput({
      draftCard: draft,
      canvasCards: { [video.id]: video },
      imageModels: getWorkspaceModelsByType('ai-image'),
      videoModels: getWorkspaceModelsByType('ai-video'),
      metadataMap: {},
      runtimeMessages: {
        missingVideoUrl: 'missing',
        readVideoDurationFailed: 'duration',
        videoMetadataLoadFailed: 'metadata',
      },
      translate: (key) => key,
    }),
    { message: 'messages.analysisUnavailable' }
  );
});
