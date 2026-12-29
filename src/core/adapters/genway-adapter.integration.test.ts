import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, afterEach, test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-genway-test-'));
process.env.BEATDESIGN_DATA_DIR = directory;
execFileSync(
  process.execPath,
  [resolve('node_modules/drizzle-kit/bin.cjs'), 'push', '--force'],
  { env: process.env, stdio: 'pipe' }
);
const { closeSqliteDb } = await import('@/core/db/sqlite');
const { saveConfigs } = await import('@/modules/config/service');
const { recordUserAsset } = await import('@/core/workspace-lib/assets/user-assets');
const { getRegisteredEffectById } = await import('@/core/effects/registered-effects');
const { GenwayAdapter } = await import('./genway-adapter');
const { GenwayUnreachableError, genwayRequest } = await import('./genway-client');

const API_KEY = 'gw-test-key-0123456789';
const originalFetch = globalThis.fetch;
const originalWarn = console.warn;
afterEach(() => {
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
});
after(async () => {
  await closeSqliteDb();
  await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

type Call = { path: string; key: string | null; body: string };
type Answer = Response | Error;

const refuse = (status: number, code: string, params: Record<string, unknown> = {}) =>
  Response.json({ error: { code, params } }, { status });
const queued = () =>
  Response.json(
    { id: 'job-1', status: 'queued', progress: 0, outputs: [], usage: { credits: 5 } },
    { status: 201 }
  );

const stubFetch = (answer: (call: Call, url: string) => Answer) => {
  const calls: Call[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const call = {
      path: url.replace('https://api.genway.io', ''),
      key: new Headers(init?.headers).get('idempotency-key'),
      body: typeof init?.body === 'string' ? init.body : '',
    };
    calls.push(call);
    const result = answer(call, url);
    if (result instanceof Error) throw result;
    return result;
  };
  return calls;
};

const stubSubmits = (answers: Answer[]) => {
  let index = 0;
  return stubFetch(() => answers[Math.min(index++, answers.length - 1)]);
};

const createAdapter = (effectId = 6) => {
  const effect = getRegisteredEffectById(effectId);
  assert.ok(effect);
  const waits: number[] = [];
  const adapter = new GenwayAdapter(effect, {
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  return { adapter, waits };
};

const input = { prompt: 'A paper boat', aspect_ratio: '1:1', wmOutputQuality: '1k' };

test('needs a key before it contacts Genway', async () => {
  const calls = stubSubmits([queued()]);
  const result = await createAdapter().adapter.createGeneration(input);
  assert.deepEqual(result, {
    status: 'failed',
    error: 'Connect a Genway API key before generating.',
  });
  assert.equal(calls.length, 0);
  await saveConfigs({ GENWAY_API_KEY: API_KEY });
});

test('submits once with the idempotency key of the generation', async () => {
  const calls = stubSubmits([queued()]);
  const result = await createAdapter().adapter.createGeneration(input, {
    idempotencyKey: 'generation-1',
  });
  assert.equal(result.status, 'pending');
  assert.equal((result.output as { taskId: string }).taskId, 'job-1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/v1/jobs');
  assert.equal(calls[0].key, 'generation-1');
  assert.deepEqual(JSON.parse(calls[0].body), {
    model: 'nano-banana-pro',
    prompt: { positive: 'A paper boat' },
    output: { aspect: '1:1', resolution: '1k' },
  });
});

test('repeats an unconfirmed submit with the same key and body', async () => {
  const calls = stubSubmits([
    new TypeError('fetch failed'),
    refuse(409, 'idempotency_in_progress'),
    refuse(500, 'internal_error'),
    new Response('created, but truncated', { status: 201 }),
    queued(),
  ]);
  const { adapter, waits } = createAdapter();
  const result = await adapter.createGeneration(input, { idempotencyKey: 'generation-2' });
  assert.equal(result.status, 'pending');
  assert.equal(calls.length, 5);
  assert.equal(waits.length, 4);
  assert.deepEqual([...new Set(calls.map(({ key }) => key))], ['generation-2']);
  assert.equal(new Set(calls.map(({ body }) => body)).size, 1);
});

test('warns about a possible charge when a submit stays unconfirmed', async () => {
  const calls = stubSubmits([new TypeError('fetch failed')]);
  const result = await createAdapter().adapter.createGeneration(input);
  assert.equal(result.status, 'failed');
  assert.match(result.error ?? '', /may still have been created and charged/);
  assert.equal(calls.length, 6);
});

test('only a definite "no free slot" asks for the job to be sent again', async () => {
  for (const [answers, refusal] of [
    [[refuse(429, 'too_many_in_flight', { max: 20 })], 'at_capacity'],
    [Array.from({ length: 6 }, () => refuse(429, 'too_many_jobs')), 'at_capacity'],
    // An earlier attempt may have created the job, so it must not be repeated.
    [[refuse(500, 'internal_error'), refuse(429, 'too_many_in_flight')], undefined],
    [[refuse(503, 'maintenance')], undefined],
  ] as const) {
    stubSubmits([...answers]);
    const result = await createAdapter().adapter.createGeneration(input);
    assert.equal(result.status, 'failed');
    assert.equal(result.refusal, refusal);
  }
});

test('a refusal after an unanswered attempt still warns about a possible charge', async () => {
  for (const unanswered of [
    () => new TypeError('fetch failed'),
    () => refuse(500, 'internal_error'),
    () => refuse(409, 'idempotency_in_progress'),
    () => new Response('created, but truncated', { status: 201 }),
  ]) {
    for (const refusal of [
      () => refuse(503, 'maintenance'),
      () => refuse(429, 'too_many_in_flight', { max: 100 }),
      () => refuse(401, 'invalid_api_key'),
      () => refuse(400, 'insufficient_credits', { required: 200, balance: 120 }),
    ]) {
      const calls = stubSubmits([unanswered(), refusal()]);
      const result = await createAdapter().adapter.createGeneration(input);
      assert.equal(result.status, 'failed');
      assert.match(result.error ?? '', /may still have been created and charged/);
      assert.doesNotMatch(result.error ?? '', /nothing was charged/i);
      assert.equal(calls.length, 2);
    }
  }
});

test('a refusal after throttling alone is shown as it is', async () => {
  stubSubmits([refuse(429, 'rate_limited'), refuse(503, 'maintenance')]);
  const result = await createAdapter().adapter.createGeneration(input);
  assert.match(result.error ?? '', /Nothing was charged/);
});

test('does not repeat a refusal and explains it', async () => {
  for (const [answer, message] of [
    [
      refuse(400, 'insufficient_credits', { required: 200, balance: 120 }),
      /needs 200 and the balance is 120/,
    ],
    [refuse(503, 'model_unavailable'), /unavailable on Genway right now/],
    [refuse(429, 'too_many_in_flight', { max: 100 }), /limit: 100/],
    [refuse(401, 'invalid_api_key'), /did not accept the API key/],
    [refuse(400, 'some_new_code'), /refused the request \(some_new_code\)/],
  ] as const) {
    const calls = stubSubmits([answer]);
    const result = await createAdapter().adapter.createGeneration(input);
    assert.equal(result.status, 'failed');
    assert.match(result.error ?? '', message);
    assert.equal(calls.length, 1);
  }
});

const knownUrl = 'https://media.example.com/uploads/known.png';

test('reuses a recorded Genway upload instead of sending the file again', async () => {
  await recordUserAsset({
    type: 'image',
    source: 'upload',
    storageProvider: 'genway',
    bucket: 'genway',
    objectKey: 'upload-known',
    publicUrl: knownUrl,
  });
  const calls = stubSubmits([queued()]);
  await createAdapter().adapter.createGeneration({ ...input, image_urls: [knownUrl] });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].body).references, [
    { role: 'reference', uploadId: 'upload-known' },
  ]);
});

test('imports a reference that Genway does not have yet', async () => {
  const calls = stubFetch(({ path }, url) => {
    if (url.startsWith('https://bucket.example.com/')) {
      return new Response('picture', { headers: { 'content-type': 'image/png' } });
    }
    return path === '/v1/uploads'
      ? Response.json({ id: 'upload-new', kind: 'image', url: knownUrl })
      : queued();
  });
  await createAdapter().adapter.createGeneration({
    ...input,
    image_urls: ['https://bucket.example.com/workspace/images/a.png'],
  });
  assert.deepEqual(JSON.parse(calls.at(-1)?.body ?? '{}').references, [
    { role: 'reference', uploadId: 'upload-new' },
  ]);
});

test('uploads again under a new key when a recorded upload is gone', async () => {
  const calls = stubFetch(({ path, body }, url) => {
    if (url === knownUrl) {
      return new Response('picture', { headers: { 'content-type': 'image/png' } });
    }
    if (path === '/v1/uploads') {
      return Response.json({ id: 'upload-fresh', kind: 'image', url: knownUrl });
    }
    return body.includes('upload-known')
      ? refuse(400, 'reference_not_found', { role: 'reference' })
      : queued();
  });
  const result = await createAdapter().adapter.createGeneration(
    { ...input, image_urls: [knownUrl] },
    { idempotencyKey: 'generation-3' }
  );
  assert.equal(result.status, 'pending');
  const submits = calls.filter(({ path }) => path === '/v1/jobs');
  assert.deepEqual(
    submits.map(({ key }) => key),
    ['generation-3', 'generation-3:reupload']
  );
  assert.match(submits[1].body, /upload-fresh/);
});

test('never submits under a new key while the first submit is unconfirmed', async () => {
  let submits = 0;
  const calls = stubFetch(({ path }, url) => {
    if (url === knownUrl) {
      return new Response('picture', { headers: { 'content-type': 'image/png' } });
    }
    if (path === '/v1/uploads') {
      return Response.json({ id: 'upload-fresh', kind: 'image', url: knownUrl });
    }
    submits += 1;
    if (submits === 1) return new TypeError('fetch failed');
    return submits === 2 ? refuse(400, 'reference_not_found') : queued();
  });
  const result = await createAdapter().adapter.createGeneration(
    { ...input, image_urls: [knownUrl] },
    { idempotencyKey: 'generation-4' }
  );
  assert.deepEqual(
    calls.filter(({ path }) => path === '/v1/jobs').map(({ key }) => key),
    ['generation-4', 'generation-4']
  );
  assert.equal(result.status, 'failed');
  assert.match(result.error ?? '', /may still have been created and charged/);
});

test('a status check that cannot be answered leaves a paid job running', async () => {
  console.warn = () => undefined;
  for (const answer of [
    new TypeError('fetch failed'),
    refuse(429, 'rate_limited'),
    refuse(500, 'internal_error'),
    new Response('<html>bad gateway</html>', { status: 502 }),
    new Response('<html>captive portal</html>', { status: 200 }),
    // A replaced key says nothing about the job.
    refuse(401, 'invalid_api_key'),
    // Only Genway's own code means the job is gone.
    new Response('not found', { status: 404 }),
  ]) {
    stubSubmits([answer]);
    assert.deepEqual(await createAdapter().adapter.checkStatus('job-1'), {
      status: 'processing',
    });
  }
});

test('a status check ends a job only on an answer from Genway', async () => {
  const calls = stubSubmits([
    Response.json({ id: 'job-1', status: 'failed', error: { code: 'generation_failed' } }),
  ]);
  const failed = await createAdapter().adapter.checkStatus('job-1');
  assert.equal(calls[0].path, '/v1/jobs/job-1');
  assert.equal(failed.status, 'failed');
  assert.match(failed.error ?? '', /credits were returned/);

  stubSubmits([refuse(404, 'job_not_found')]);
  const missing = await createAdapter().adapter.checkStatus('job-1');
  assert.equal(missing.status, 'failed');
  assert.match(missing.error ?? '', /no such job/);
});

test('never repeats the API key in an error or a log', async () => {
  const logs: string[] = [];
  console.warn = (...values: unknown[]) => {
    logs.push(values.map(String).join(' '));
  };
  stubSubmits([
    new TypeError(`Headers.append: "Bearer ${API_KEY}" is an invalid header value.`),
  ]);
  const { adapter } = createAdapter();
  const submitted = await adapter.createGeneration(input);
  await adapter.checkStatus('job-1');
  assert.equal(JSON.stringify(submitted).includes(API_KEY), false);
  assert.equal(logs.length, 1);
  assert.equal(logs.join('\n').includes(API_KEY), false);

  const error = await genwayRequest({ apiKey: API_KEY, path: '/v1/me' }).catch(
    (cause: unknown) => cause
  );
  assert.ok(error instanceof GenwayUnreachableError);
  assert.equal(error.cause, undefined);
});
