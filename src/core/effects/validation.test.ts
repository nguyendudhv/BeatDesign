import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getGenerationPromptConstraints,
  getGenerationPromptMaxChars,
} from './validation';

test('prompt limits follow the model, by workspace id or Genway key', () => {
  for (const [modelId, maxChars] of [
    ['seedance-2', 5000],
    ['veo-3.1-lite', 4000],
    ['kling-3', 2500],
    ['kling-3.0', 2500],
    ['kling-3-motion-control', 2500],
    ['kling-motion-control-3.0', 2500],
    ['grok-imagine-video-1.5', 5000],
  ] as const) {
    assert.deepEqual(
      getGenerationPromptConstraints({ modelId }),
      { required: true, maxChars },
      modelId
    );
  }
});

test('an unknown or missing model uses the workspace limit', () => {
  assert.equal(getGenerationPromptMaxChars({ modelId: 'veo-3.1' }), 5000);
  assert.equal(getGenerationPromptMaxChars({ modelId: undefined }), 5000);
});
