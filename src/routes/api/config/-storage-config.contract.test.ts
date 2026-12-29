import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const configSource = readFileSync(new URL('./storage.ts', import.meta.url), 'utf8');
const uploadSource = readFileSync(
  new URL('../storage/upload.ts', import.meta.url),
  'utf8'
);
const managedSource = readFileSync(
  new URL(
    '../../../core/workspace-storage/managed-generation-input.ts',
    import.meta.url
  ),
  'utf8'
);

test('storage configuration keeps Genway default and local custom R2/S3 settings', () => {
  assert.match(configSource, /'genway' \| 's3'/);
  assert.match(configSource, /WORKSPACE_STORAGE_MODE/);
  assert.match(configSource, /R2_ENDPOINT/);
  assert.match(configSource, /R2_PUBLIC_URL/);
  assert.match(configSource, /managedEligible/);
  assert.match(configSource, /validateTrustedLocalJsonMutation/);
  assert.match(configSource, /isTrustedMediaUrl\(publicUrl\)/);
});

test('an upload needs a confirmed generation and a claimed slot', () => {
  assert.match(uploadSource, /generationIntentToken/);
  assert.match(uploadSource, /readRequestFormDataWithLimit/);
  assert.ok(
    uploadSource.indexOf('await claimGenerationUploadSlot') <
      uploadSource.indexOf('await uploadManagedGenerationInput')
  );
  assert.match(uploadSource, /completeGenerationUploadSlot/);
  assert.match(uploadSource, /releaseGenerationUploadSlot/);
});

test('browser and server uploads share one storage choice: Genway or the user bucket', () => {
  assert.match(uploadSource, /uploadManagedGenerationInput/);
  assert.match(managedSource, /=== 's3'/);
  assert.match(managedSource, /new S3Provider\(config\)/);
  assert.match(managedSource, /uploadGenwayInputFile/);
  for (const source of [uploadSource, managedSource]) {
    assert.doesNotMatch(source, /process\.env/);
  }
});
