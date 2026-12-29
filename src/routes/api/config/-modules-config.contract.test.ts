import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-modules-test-'));
process.env.BEATDESIGN_DATA_DIR = directory;
execFileSync(
  process.execPath,
  [resolve('node_modules/drizzle-kit/bin.cjs'), 'push', '--force'],
  { env: process.env, stdio: 'pipe' }
);
const { closeSqliteDb } = await import('@/core/db/sqlite');
const { Route } = await import('./modules');
const { preflightAssetFirstGeneration } = await import(
  '@/core/generation-providers/submit'
);
const { GENERATION_REQUEST_VERSION } = await import(
  '@/core/commands/generation-contract'
);
const { getUsableGenerationModules } = await import(
  '@/core/generation-providers/generation-modules'
);

type Handler = (context: { request: Request }) => Promise<Response>;
const { GET, POST } = (
  Route.options as unknown as { server: { handlers: { GET: Handler; POST: Handler } } }
).server.handlers;

after(async () => {
  await closeSqliteDb();
  await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const url = 'http://127.0.0.1:3020/api/config/modules';
const save = (body: unknown, headers: Record<string, string> = {}) =>
  POST({
    request: new Request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: '127.0.0.1:3020',
        'x-beatapi-workspace-request': '1',
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  });
const read = async () =>
  (await (await GET({ request: new Request(url) })).json()).data;

const request = (
  mode: 'image' | 'video',
  modelId = mode === 'image' ? 'muse-image' : 'seedance-2.5'
) => ({
  version: GENERATION_REQUEST_VERSION,
  projectId: 'missing-project',
  sourceSurface: 'studio',
  mode,
  modelId,
  prompt: 'monkey',
  references: [],
  parameters: {},
});

test('every module is on before anything is saved', async () => {
  assert.deepEqual(await read(), { image: true, video: true, disabledModels: [] });
});

test('a module can be turned off and the other keeps its value', async () => {
  assert.equal((await save({ video: false })).status, 200);
  assert.deepEqual(await read(), { image: true, video: false, disabledModels: [] });
  assert.equal((await save({ image: false })).status, 200);
  assert.deepEqual(await read(), { image: false, video: false, disabledModels: [] });
});

test('a module that is off refuses new generations before anything else', async () => {
  await save({ image: true, video: false });
  await assert.rejects(
    preflightAssetFirstGeneration(request('video')),
    /Video generation is turned off/
  );
  // The module that stays on goes on to the usual checks.
  await assert.rejects(
    preflightAssetFirstGeneration(request('image')),
    /Project not found/
  );
});

test('a single model can be turned off and on again', async () => {
  await save({ image: true, video: true });
  await save({ models: { 'muse-image': false, 'seedance-2.5': false } });
  await save({ models: { 'seedance-2.5': true } });
  assert.deepEqual((await read()).disabledModels, ['muse-image']);

  await assert.rejects(
    preflightAssetFirstGeneration(request('image')),
    /Muse Image is turned off/
  );
  // Its neighbours in the same group keep working.
  await assert.rejects(
    preflightAssetFirstGeneration(request('image', 'nano-banana-pro')),
    /Project not found/
  );
});

test('a kind with every model off counts as off', () => {
  const models = { image: [{ id: 'a' }, { id: 'b' }], video: [{ id: 'c' }] };
  const settings = { image: true, video: true, disabledModels: ['a', 'c'] };
  assert.deepEqual(getUsableGenerationModules(settings, models), {
    image: true,
    video: false,
    disabledModels: ['a', 'c'],
  });
  assert.equal(
    getUsableGenerationModules({ ...settings, image: false }, models).image,
    false
  );
});

test('rejects unknown switches and models, and untrusted writes', async () => {
  for (const body of [
    {},
    { video: 'no' },
    { audio: true },
    { models: {} },
    { models: { 'not-a-model': false } },
    { models: { 'muse-image': 'off' } },
  ]) {
    assert.equal((await (await save(body)).json()).code, -1);
  }
  const foreign = await save({ image: false }, { 'x-beatapi-workspace-request': '' });
  assert.equal(foreign.status, 403);
});
