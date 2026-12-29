import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_GENWAY_BASE_URL,
  getBeatCanvasProviderPublicConfig,
  resolveBeatCanvasProviderId,
} from './provider-config';

test('Genway is the only BeatCanvas generation provider', () => {
  assert.equal(resolveBeatCanvasProviderId(undefined), 'genway');
  assert.equal(resolveBeatCanvasProviderId('beatapi'), 'genway');
  assert.deepEqual(getBeatCanvasProviderPublicConfig(undefined), {
    id: 'genway',
    label: 'Genway',
    isDefault: true,
    supports: ['image', 'video'],
  });
});

test('the provider endpoint is the production Genway API', () => {
  assert.equal(DEFAULT_GENWAY_BASE_URL, 'https://api.genway.io');
});
