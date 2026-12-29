import assert from 'node:assert/strict';
import test from 'node:test';

import { GENWAY_MODELS } from '@/core/generation-providers/genway-models';

import { getWorkspaceEffectRegistryEntry } from './effect-registry';
import {
  getRetiredWorkspaceModel,
  getRetiredWorkspaceModelByEffectId,
} from './retired-models';

test('a removed model keeps its name through its id, alias, or stored effect id', () => {
  assert.equal(getRetiredWorkspaceModel('veo-3.1')?.name, 'Veo 3.1');
  assert.equal(getRetiredWorkspaceModel('veo31-lite')?.id, 'veo-3.1');
  assert.equal(getRetiredWorkspaceModelByEffectId(1)?.id, 'veo-3.1');
  assert.equal(getRetiredWorkspaceModelByEffectId(5)?.kind, 'image');
  assert.equal(getRetiredWorkspaceModel('unknown'), null);
  assert.equal(getRetiredWorkspaceModel(null), null);
});

test('no offered model shares an id or a stored effect id with a removed one', () => {
  for (const model of GENWAY_MODELS) {
    assert.equal(getRetiredWorkspaceModel(model.modelId), null, model.modelId);
    assert.equal(
      getRetiredWorkspaceModel(model.genwayKey),
      null,
      model.genwayKey
    );
    assert.equal(
      getRetiredWorkspaceModelByEffectId(model.effectId),
      null,
      model.modelId
    );
  }
  assert.equal(getWorkspaceEffectRegistryEntry('veo-3.1'), null);
});
