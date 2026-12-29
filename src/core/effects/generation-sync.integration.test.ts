import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-sync-test-'));
process.env.BEATDESIGN_DATA_DIR = directory;
execFileSync(
  process.execPath,
  [resolve('node_modules/drizzle-kit/bin.cjs'), 'push', '--force'],
  { env: process.env, stdio: 'pipe', windowsHide: true }
);

const { eq } = await import('drizzle-orm');
const { closeSqliteDb } = await import('@/core/db/sqlite');
const { db } = await import('@/core/db');
const { generationHistory } = await import('@/config/db/schema');
const { syncGeneration } = await import('./generation-sync');
const { getActiveGenerationProvider } = await import(
  '@/core/generation-providers/registry'
);
const { createProject } = await import('@/core/projects/projects');
const { Route } = await import('@/routes/api/effects/status');

const originalFetch = globalThis.fetch;
let remoteCalls = 0;
const refuseRemoteCalls = async () => {
  remoteCalls += 1;
  throw new Error('A removed provider must not be contacted.');
};
globalThis.fetch = refuseRemoteCalls;
const provider = getActiveGenerationProvider();
const originalCreateAdapter = provider.createAdapter;
after(async () => {
  globalThis.fetch = originalFetch;
  provider.createAdapter = originalCreateAdapter;
  await closeSqliteDb();
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 100,
  });
});

const readRow = async (id: string) =>
  (
    await (await db())
      .select()
      .from(generationHistory)
      .where(eq(generationHistory.id, id))
  )[0];

const getStatus = async (id: string) => {
  const handlers = Route.options.server?.handlers as unknown as {
    GET: (context: { request: Request }) => Promise<Response>;
  };
  const response = await handlers.GET({
    request: new Request(
      `http://localhost/api/effects/status?wmTaskId=${id}`
    ),
  });
  return { status: response.status, body: await response.json() };
};

const insertRow = async (id: string, status: string) =>
  (await db()).insert(generationHistory).values({
    id,
    // This numeric id now belongs to a Genway model as well.
    effectId: 9,
    status,
    providerTaskId: `task-${id}`,
    input: { _provider: { id: 'beatapi', modelId: 'seedance-2', effectId: 9 } },
    output: status === 'succeeded' ? { result_url: '/saved.mp4' } : null,
  });

test('a running task of a removed provider is reported without asking Genway', async () => {
  await insertRow('running', 'processing');
  const before = await readRow('running');

  const synced = await syncGeneration({ wmTaskId: 'running', effectId: 9 });
  assert.equal(synced.ok, false);
  assert.equal(!synced.ok && synced.status, 410);

  const { status, body } = await getStatus('running');
  assert.equal(status, 410);
  assert.match(body.error, /no longer available/);

  assert.equal(remoteCalls, 0);
  assert.deepEqual(await readRow('running'), before);
});

test('a finished task of a removed provider can still be read', async () => {
  await insertRow('finished', 'succeeded');

  const { status, body } = await getStatus('finished');
  assert.equal(status, 200);
  assert.equal(body.status, 'succeeded');
});

const OUTPUT_URL = 'https://media.example.com/result.png';

/** A Genway job that has finished; only saving its file is left. */
const insertFinishedJob = async (id: string) => {
  const project = await createProject({ name: id });
  await (await db()).insert(generationHistory).values({
    id,
    projectId: project.id,
    effectId: 6,
    status: 'processing',
    providerTaskId: `job-${id}`,
    input: {
      _provider: { id: 'genway', modelId: 'nano-banana-pro', effectId: 6 },
    },
  });
  provider.createAdapter = (() => ({
    checkStatus: async () => ({
      status: 'succeeded',
      output: { result_url: OUTPUT_URL },
    }),
  })) as unknown as typeof provider.createAdapter;
};

/** Polls twice, with the wait between two checks already over. */
const syncTwice = async (id: string) => {
  const results = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await (await db())
      .update(generationHistory)
      .set({ lastProviderSyncAt: new Date(0) })
      .where(eq(generationHistory.id, id));
    results.push(
      await syncGeneration({ wmTaskId: id, effectId: 6 }).catch(
        (error: Error) => error
      )
    );
  }
  return results;
};

test('a result too large to save ends the job after one download', async () => {
  await insertFinishedJob('too-large');
  let downloads = 0;
  globalThis.fetch = async () => {
    downloads += 1;
    return new Response('x', {
      headers: {
        'content-type': 'image/png',
        'content-length': String(51 * 1024 * 1024),
      },
    });
  };

  const [first] = await syncTwice('too-large');
  assert.ok(!(first instanceof Error) && first.ok);
  assert.equal(first.generation.status, 'failed');

  const row = await readRow('too-large');
  assert.equal(row.status, 'failed');
  assert.match(row.error ?? '', /larger than the 50 MB/);
  assert.ok(row.error?.includes(OUTPUT_URL));
  assert.equal(row.providerTaskId, 'job-too-large');
  assert.equal(downloads, 1);
});

test('a download that fails for now is tried again', async () => {
  await insertFinishedJob('retry');
  let downloads = 0;
  globalThis.fetch = async () => {
    downloads += 1;
    return new Response('busy', { status: 503 });
  };

  const results = await syncTwice('retry');
  assert.ok(results.every((result) => result instanceof Error));
  assert.equal(downloads, 2);
  const row = await readRow('retry');
  assert.equal(row.status, 'processing');
  // Downloading again is costly, so a failed save waits longer than a check.
  const heldFor = (row.lastProviderSyncAt?.getTime() ?? 0) - Date.now();
  assert.ok(heldFor > 10_000 && heldFor <= 15_000, `held for ${heldFor} ms`);
});
