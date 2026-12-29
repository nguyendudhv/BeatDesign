import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, afterEach, test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-job-control-test-'));
process.env.BEATDESIGN_DATA_DIR = directory;
execFileSync(
  process.execPath,
  [resolve('node_modules/drizzle-kit/bin.cjs'), 'push', '--force'],
  { env: process.env, stdio: 'pipe' }
);

const { closeSqliteDb } = await import('@/core/db/sqlite');
const { saveConfigs } = await import('@/modules/config/service');
const { createProject } = await import('@/core/projects/projects');
const { getGenerationById, recordGeneration, updateGenerationById } =
  await import('@/core/effects/record-generation');
const { UNCONFIRMED_SUBMIT_MESSAGE } = await import(
  '@/core/effects/unconfirmed-submit'
);
const { cancelGenerationJob, findCanvasJob, UNANSWERED_SUBMIT_GRACE_MS } =
  await import('./canvas-job-control');

await saveConfigs({ GENWAY_API_KEY: 'gw-test-key-0123456789' });

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});
after(async () => {
  await closeSqliteDb();
  await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const createRunningJob = async ({
  projectId,
  sourceCardId = 'node-1',
  providerTaskId,
}: {
  projectId: string;
  sourceCardId?: string;
  providerTaskId?: string;
}) => {
  const wmTaskId = await recordGeneration({
    projectId,
    effectId: 6,
    status: 'pending',
    input: {
      prompt: 'A green sculpture',
      _source: { origin: 'ui', canvasSource: { sourceCardId } },
      _provider: { id: 'genway' },
    },
  });
  assert.ok(wmTaskId);
  if (providerTaskId) {
    await updateGenerationById({
      id: wmTaskId,
      status: 'processing',
      output: { providerTaskId },
    });
  }
  return wmTaskId;
};

/** Answers the cancel request of one Genway job. */
const answerCancel = (answer: () => Response) => {
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push(`${init?.method} ${String(input)}`);
    return answer();
  };
  return requests;
};

test('finds the job a node submitted, and no other one', async () => {
  const project = await createProject({ name: 'Find a job' });
  const other = await createProject({ name: 'Other project' });
  const since = new Date(Date.now() - 1_000);
  await createRunningJob({ projectId: other.id });
  await createRunningJob({ projectId: project.id, sourceCardId: 'node-2' });
  const first = await createRunningJob({ projectId: project.id });
  await new Promise((done) => setTimeout(done, 5));
  const between = new Date();
  const second = await createRunningJob({ projectId: project.id });
  const find = (window: { since: Date; until?: Date }) =>
    findCanvasJob({ projectId: project.id, sourceCardId: 'node-1', ...window });

  assert.deepEqual(await find({ since }), { wmTaskId: first });
  assert.deepEqual(await find({ since: between }), { wmTaskId: second });
  assert.equal(await find({ since: new Date(Date.now() + 60_000) }), null);
  assert.equal(
    await find({ since: new Date(since.getTime() - 60_000), until: since }),
    null
  );
});

test('cancelling stops the job on Genway and ends it here', async () => {
  const project = await createProject({ name: 'Cancel' });
  const wmTaskId = await createRunningJob({ projectId: project.id, providerTaskId: 'job-1' });
  const requests = answerCancel(() =>
    Response.json({ id: 'job-1', status: 'cancelled', outputs: [] }, { status: 201 })
  );

  const result = await cancelGenerationJob({ projectId: project.id, wmTaskId });

  assert.deepEqual(requests, ['POST https://api.genway.io/v1/jobs/job-1/cancel']);
  assert.ok(result.ok);
  assert.equal(result.status, 'failed');
  assert.match(String(result.error), /cancelled on Genway.*keeps its charge/);
  const saved = await getGenerationById({ id: wmTaskId });
  assert.equal(saved?.status, 'failed');
  assert.equal(saved?.providerTaskId, 'job-1');
});

test('a job that finished first is not marked cancelled', async () => {
  const project = await createProject({ name: 'Too late' });
  const wmTaskId = await createRunningJob({ projectId: project.id, providerTaskId: 'job-2' });
  answerCancel(() =>
    Response.json({
      id: 'job-2',
      status: 'succeeded',
      outputs: [{ id: 'out', kind: 'image', url: 'https://media.example.com/a.png' }],
    })
  );

  const result = await cancelGenerationJob({ projectId: project.id, wmTaskId });

  assert.ok(result.ok);
  assert.equal(result.status, 'succeeded');
  assert.equal((await getGenerationById({ id: wmTaskId }))?.status, 'processing');
});

test('a refused cancel leaves the paid job as it was', async () => {
  const project = await createProject({ name: 'Refused' });
  const wmTaskId = await createRunningJob({ projectId: project.id, providerTaskId: 'job-3' });
  answerCancel(() =>
    Response.json({ error: { code: 'internal_error' } }, { status: 500 })
  );

  await assert.rejects(
    cancelGenerationJob({ projectId: project.id, wmTaskId }),
    /internal error/
  );
  assert.equal((await getGenerationById({ id: wmTaskId }))?.status, 'processing');
});

test('a submission without a job id is only given up once no answer can come', async () => {
  const project = await createProject({ name: 'Unanswered' });
  const wmTaskId = await createRunningJob({ projectId: project.id });
  const requests = answerCancel(() => new Response(null, { status: 500 }));

  const early = await cancelGenerationJob({ projectId: project.id, wmTaskId });
  assert.equal(early.ok, false);
  assert.equal((await getGenerationById({ id: wmTaskId }))?.status, 'pending');

  const late = await cancelGenerationJob({
    projectId: project.id,
    wmTaskId,
    now: new Date(Date.now() + UNANSWERED_SUBMIT_GRACE_MS + 1_000),
  });
  assert.ok(late.ok);
  assert.equal(late.error, UNCONFIRMED_SUBMIT_MESSAGE);
  assert.equal((await getGenerationById({ id: wmTaskId }))?.status, 'failed');
  assert.deepEqual(requests, []);
});

test('a job of another project cannot be cancelled', async () => {
  const project = await createProject({ name: 'Owner' });
  const other = await createProject({ name: 'Stranger' });
  const wmTaskId = await createRunningJob({ projectId: project.id, providerTaskId: 'job-4' });
  const requests = answerCancel(() => new Response(null, { status: 500 }));

  const result = await cancelGenerationJob({ projectId: other.id, wmTaskId });

  assert.deepEqual(result, { ok: false, httpStatus: 404, error: 'Task not found' });
  assert.deepEqual(requests, []);
});
