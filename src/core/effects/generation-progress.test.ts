import assert from 'node:assert/strict';
import test from 'node:test';

import { readGenerationProgress } from './generation-progress';

test('progress is exactly the number the provider reported', () => {
  for (const progress of [0, 7, 43, 100]) {
    assert.equal(readGenerationProgress({ progress }), progress);
  }
});

test('anything else means that no progress is known', () => {
  for (const output of [
    null,
    undefined,
    'text',
    {},
    { progress: null },
    { progress: '40' },
    { progress: Number.NaN },
    { progress: -1 },
    { progress: 101 },
  ]) {
    assert.equal(readGenerationProgress(output), null);
  }
});
