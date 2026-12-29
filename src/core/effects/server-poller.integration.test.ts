import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, afterEach, test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-poller-test-'));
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
const { saveConfigs } = await import('@/modules/config/service');
const { createProject } = await import('@/core/projects/projects');
const { EFFECTS_POLL_INTERVAL_MS } = await import('./runtime-config');
const { listProjectGenerations } = await import('./project-generations');
const { resumeUnfinishedGenerations, startBackendPollingForGeneration } =
  await import('./server-poller');

await saveConfigs({ GENWAY_API_KEY: 'gw-test-key-0123456789' });
const project = await createProject({ name: 'Restart' });

const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;
const originalWarn = console.warn;

/** Waits between two checks are queued here, so a test decides when they end. */
let dueChecks: Array<() => unknown> = [];
let releasedWaits = 0;
globalThis.setTimeout = ((
  callback: () => unknown,
  ms?: number,
  ...args: unknown[]
) => {
  if (ms !== EFFECTS_POLL_INTERVAL_MS) {
    return originalSetTimeout(callback, ms, ...args);
  }
  dueChecks.push(callback);
  return {
    unref: () => {
      releasedWaits += 1;
    },
  };
}) as unknown as typeof setTimeout;

const runDueChecks = async () => {
  const checks = dueChecks;
  dueChecks = [];
  await (await db())
    .update(generationHistory)
    .set({ lastProviderSyncAt: new Date(0) });
  await Promise.all(checks.map((check) => check()));
};

afterEach(async () => {
  dueChecks = [];
  releasedWaits = 0;
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
  await (await db()).delete(generationHistory);
});
after(async () => {
  globalThis.setTimeout = originalSetTimeout;
  await closeSqliteDb();
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 100,
  });
});

const insertRow = async (
  id: string,
  {
    status = 'processing',
    providerId = 'genway',
    jobId = `job-${id}`,
  }: { status?: string; providerId?: string; jobId?: string | null } = {}
) =>
  (await db()).insert(generationHistory).values({
    id,
    projectId: project.id,
    effectId: 6,
    status,
    providerTaskId: jobId,
    input: {
      _provider: { id: providerId, modelId: 'nano-banana-pro', effectId: 6 },
    },
  });

const readStatus = async (id: string) =>
  (
    await (await db())
      .select({ status: generationHistory.status })
      .from(generationHistory)
      .where(eq(generationHistory.id, id))
  )[0]?.status;

const recordGenway = (reply: (url: string) => Response) => {
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    return reply(url);
  };
  return requests;
};

const JOBS = 'https://api.genway.io/v1/jobs';

test('a running job is picked up after a restart and its file is saved', async () => {
  await insertRow('video');
  const requests = recordGenway((url) =>
    url.startsWith(JOBS)
      ? Response.json({
          id: 'job-video',
          status: 'succeeded',
          outputs: [
            { id: 'out', kind: 'image', url: 'https://media.example.com/a.png' },
          ],
        })
      : new Response('picture', { headers: { 'content-type': 'image/png' } })
  );

  await resumeUnfinishedGenerations();
  await runDueChecks();

  assert.equal(await readStatus('video'), 'succeeded');
  assert.deepEqual(requests, [
    `GET ${JOBS}/job-video`,
    'GET https://media.example.com/a.png',
  ]);
  assert.equal(dueChecks.length, 0);
});

test('only unfinished Genway jobs with a job id are checked', async () => {
  await insertRow('running');
  await insertRow('done', { status: 'succeeded' });
  await insertRow('refused', { status: 'failed' });
  await insertRow('unconfirmed', { status: 'pending', jobId: null });
  await insertRow('old-provider', { providerId: 'beatapi' });
  const requests = recordGenway(() =>
    Response.json({ id: 'job-running', status: 'running', outputs: [] })
  );

  await resumeUnfinishedGenerations();
  await runDueChecks();

  assert.deepEqual(requests, [`GET ${JOBS}/job-running`]);
  assert.equal(await readStatus('unconfirmed'), 'pending');
  assert.equal(await readStatus('old-provider'), 'processing');
  assert.equal(dueChecks.length, 1, 'the running job is checked again later');
  recordGenway(() =>
    Response.json({ id: 'job-running', status: 'cancelled', outputs: [] })
  );
  await runDueChecks();
});

test('resuming twice checks each job once', async () => {
  await insertRow('twice');
  const requests = recordGenway(() =>
    Response.json({ id: 'job-twice', status: 'cancelled', outputs: [] })
  );

  await resumeUnfinishedGenerations();
  await resumeUnfinishedGenerations();
  await runDueChecks();

  assert.deepEqual(requests, [`GET ${JOBS}/job-twice`]);
});

test('one job that cannot be checked does not hold up the others', async () => {
  console.warn = () => {};
  await insertRow('a-unreachable');
  await insertRow('b-finished');
  recordGenway((url) =>
    url.endsWith('job-a-unreachable')
      ? new Response('down', { status: 502 })
      : Response.json({ id: 'job-b', status: 'cancelled', outputs: [] })
  );

  await resumeUnfinishedGenerations();
  await runDueChecks();

  assert.equal(await readStatus('a-unreachable'), 'processing');
  assert.equal(await readStatus('b-finished'), 'failed');
});

test('listing generations picks up jobs whose server process is gone', async () => {
  await insertRow('left-behind');
  const requests = recordGenway(() =>
    Response.json({ id: 'job-left-behind', status: 'cancelled', outputs: [] })
  );

  const [listed] = await listProjectGenerations(project.id);
  await listProjectGenerations(project.id);
  assert.equal(listed.status, 'processing');
  await runDueChecks();

  assert.deepEqual(requests, [`GET ${JOBS}/job-left-behind`]);
  assert.equal(await readStatus('left-behind'), 'failed');
});

test('only a job submitted by this process keeps it from exiting', async () => {
  await insertRow('resumed');
  await insertRow('submitted');
  recordGenway(() =>
    Response.json({ id: 'job', status: 'cancelled', outputs: [] })
  );

  startBackendPollingForGeneration({ wmTaskId: 'submitted', effectId: 6 });
  await resumeUnfinishedGenerations();

  assert.equal(dueChecks.length, 2);
  assert.equal(releasedWaits, 1);
  await runDueChecks();
});

test('a running job lists the progress Genway last reported', async () => {
  console.warn = () => {};
  await insertRow('progress');
  const readProgress = async () =>
    (await listProjectGenerations(project.id))[0].progress;
  assert.equal(await readProgress(), null);

  recordGenway(() =>
    Response.json({
      id: 'job-progress',
      status: 'running',
      progress: 43,
      outputs: [],
    })
  );
  await runDueChecks();
  assert.equal(await readProgress(), 43);

  recordGenway(() => new Response('down', { status: 502 }));
  await runDueChecks();
  assert.equal(await readProgress(), 43);

  recordGenway(() =>
    Response.json({
      id: 'job-progress',
      status: 'cancelled',
      progress: 60,
      outputs: [],
    })
  );
  await runDueChecks();
  assert.equal(await readProgress(), null);
});
