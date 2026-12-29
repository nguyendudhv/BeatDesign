import assert from 'node:assert/strict';
import test from 'node:test';

import { needsManagedGenerationReferenceUpload } from './reference-delivery';

test('uploads project files from disk even when a provider URL was recorded', () => {
  const generatedAsset = {
    publicUrl: '/api/app/projects/project-1/assets/asset-1',
    source: 'provider',
    metadata: { providerUrl: 'https://media.example.com/2026/11/10/result.png' },
  };
  assert.equal(needsManagedGenerationReferenceUpload(generatedAsset), true);
  assert.equal(
    needsManagedGenerationReferenceUpload({
      publicUrl: '/api/app/projects/project-1/assets/asset-2',
    }),
    true
  );
});

test('keeps an existing public asset URL without another upload', () => {
  assert.equal(
    needsManagedGenerationReferenceUpload({
      publicUrl: 'https://cdn.example.com/reference.png',
    }),
    false
  );
});

test('never treats a private or plain HTTP address as deliverable', () => {
  for (const publicUrl of [
    'http://cdn.example.com/reference.png',
    'http://127.0.0.1:3020/image.png',
    'https://192.168.1.10/image.png',
  ]) {
    assert.equal(needsManagedGenerationReferenceUpload({ publicUrl }), true, publicUrl);
  }
});
