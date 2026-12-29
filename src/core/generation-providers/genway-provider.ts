import { createServerOnlyFn } from '@tanstack/react-start';

import {
  assertGenwayReferenceFile,
  buildGenwayJobRequest,
  GenwayAdapter,
} from '@/core/adapters/genway-adapter';
import { requireGenwayApiKey } from '@/core/adapters/genway-client';

import type { GenerationProviderDefinition } from './contracts';
import { GENWAY_MODELS } from './genway-models';

export const GENWAY_PROVIDER_ID = 'genway';

export const genwayGenerationProvider: GenerationProviderDefinition = {
  id: GENWAY_PROVIDER_ID,
  label: 'Genway',
  supports: ['image', 'video'],
  modelBindings: GENWAY_MODELS.map((model) => ({
    modelId: model.modelId,
    effectId: model.effectId,
    upstreamModelId: model.genwayKey,
    uploadPath: `effects/${model.modelId.replaceAll('.', '-')}`,
    imageBucketName: 'image',
  })),
  createAdapter: createServerOnlyFn((effect) => new GenwayAdapter(effect)),
  assertConfigured: createServerOnlyFn(async () => {
    await requireGenwayApiKey();
  }),
  validateInput: createServerOnlyFn((effect, input) => {
    buildGenwayJobRequest({ model: effect.model, input });
  }),
  validateReferenceFile: createServerOnlyFn((effect, file) => {
    assertGenwayReferenceFile({ model: effect.model, file });
  }),
};
