import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, afterEach, test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-genway-flow-test-'));
process.env.BEATDESIGN_DATA_DIR = directory;
execFileSync(
  process.execPath,
  [resolve('node_modules/drizzle-kit/bin.cjs'), 'push', '--force'],
  { env: process.env, stdio: 'pipe' }
);
// A submitted job starts a 20-second poller; it must not hold the process open.
const originalSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) =>
  originalSetTimeout(...args).unref()) as typeof setTimeout;

const { eq } = await import('drizzle-orm');
const { closeSqliteDb } = await import('@/core/db/sqlite');
const { db } = await import('@/core/db');
const { generationHistory } = await import('@/config/db/schema');
const { saveConfigs } = await import('@/modules/config/service');
const { createProject } = await import('@/core/projects/projects');
const {
  LOCAL_PROJECT_ASSET_BUCKET,
  LOCAL_PROJECT_ASSET_PROVIDER,
  persistLocalProjectAsset,
  resolveLocalProjectAssetPath,
} = await import('@/core/projects/local-project-assets');
const { getProjectAssetById, linkProjectAsset, listProjectAssets, recordUserAsset } =
  await import('@/core/workspace-lib/assets/user-assets');
const { getGenerationById } = await import('@/core/effects/record-generation');
const { OutputNotSavableError, persistEffectOutputIfNeeded } = await import(
  '@/core/effects/output-storage'
);
const { syncGeneration } = await import('@/core/effects/generation-sync');
const { createAssetFirstGenerationIntent, submitAssetFirstGeneration } = await import(
  './submit'
);
const { Route: UploadRoute } = await import('@/routes/api/storage/upload');
const { Route: DownloadRoute } = await import('@/routes/api/assets/download');

await saveConfigs({ GENWAY_API_KEY: 'gw-test-key-0123456789' });

const originalFetch = globalThis.fetch;
const originalWarn = console.warn;
const originalError = console.error;
afterEach(() => {
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
  console.error = originalError;
});
after(async () => {
  globalThis.setTimeout = originalSetTimeout;
  await closeSqliteDb();
  await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const OUTPUT_URL = 'https://media.example.com/2026/11/10/result.png';
const EXPIRED_URL = 'https://media.example.com/2026/01/01/expired.png';

/** The poller waits between checks; tests move the last check into the past. */
const checkAgain = async (generationId: string, effectId: number) => {
  await (await db())
    .update(generationHistory)
    .set({ lastProviderSyncAt: new Date(0) })
    .where(eq(generationHistory.id, generationId));
  return syncGeneration({ wmTaskId: generationId, effectId });
};

const createLocalAsset = async (
  projectId: string,
  mimeType = 'image/png',
  content = 'local picture'
) => {
  const persisted = await persistLocalProjectAsset({
    projectId,
    filename: mimeType === 'image/png' ? 'earlier-result.png' : 'earlier-result.webp',
    mimeType,
    bytes: new TextEncoder().encode(content),
  });
  const assetId = await recordUserAsset({
    id: persisted.assetId,
    type: 'image',
    source: 'provider',
    storageProvider: LOCAL_PROJECT_ASSET_PROVIDER,
    bucket: LOCAL_PROJECT_ASSET_BUCKET,
    objectKey: persisted.objectKey,
    publicUrl: persisted.publicUrl,
    filename: persisted.filename,
    mimeType,
    metadata: { providerUrl: EXPIRED_URL },
  });
  await linkProjectAsset({ projectId, assetId, role: 'generated' });
  return assetId;
};

test('a generated project asset goes to Genway from disk and the result comes back to disk', async () => {
  const project = await createProject({ name: 'Genway flow' });
  const assetId = await createLocalAsset(project.id);
  const uploaded: string[] = [];
  const submits: Array<{ key: string | null; body: Record<string, unknown> }> = [];
  let status = 'running';
  let offline = false;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    assert.notEqual(url, EXPIRED_URL, 'a provider output URL must not be reused');
    if (offline) throw new TypeError('fetch failed');
    if (url === 'https://api.genway.io/v1/uploads') {
      uploaded.push(await ((init?.body as FormData).get('file') as File).text());
      return Response.json({
        id: 'upload-1',
        kind: 'image',
        url: 'https://media.example.com/uploads/upload-1.png',
      });
    }
    if (url === 'https://api.genway.io/v1/jobs') {
      submits.push({
        key: new Headers(init?.headers).get('idempotency-key'),
        body: JSON.parse(String(init?.body)),
      });
      return Response.json({ id: 'job-1', status: 'queued', outputs: [] }, { status: 201 });
    }
    if (url === 'https://api.genway.io/v1/jobs/job-1') {
      return Response.json({
        id: 'job-1',
        status,
        outputs:
          status === 'succeeded' ? [{ id: 'out-1', kind: 'image', url: OUTPUT_URL }] : [],
      });
    }
    if (url === OUTPUT_URL) {
      return new Response('result picture', { headers: { 'content-type': 'image/png' } });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const submitted = await submitAssetFirstGeneration({
    origin: 'ui',
    generation: {
      version: 2,
      projectId: project.id,
      modelId: 'nano-banana-pro',
      mode: 'image',
      prompt: 'A green sculpture',
      references: [{ assetId, role: 'reference' }],
      parameters: { aspect_ratio: '1:1', wmOutputQuality: '2k' },
    },
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  assert.equal(submitted.body.status, 'pending');
  const generationId = String(submitted.body.wmTaskId);
  assert.deepEqual(uploaded, ['local picture']);
  assert.deepEqual(submits, [
    {
      key: generationId,
      body: {
        model: 'nano-banana-pro',
        prompt: { positive: 'A green sculpture' },
        references: [{ role: 'reference', uploadId: 'upload-1' }],
        output: { aspect: '1:1', resolution: '2k' },
      },
    },
  ]);

  const effectId = 6;
  assert.equal((await getGenerationById({ id: generationId }))?.providerTaskId, 'job-1');
  console.warn = () => undefined;
  offline = true;
  await checkAgain(generationId, effectId);
  const interrupted = await getGenerationById({ id: generationId });
  assert.equal(interrupted?.status, 'processing');
  assert.equal(interrupted?.providerTaskId, 'job-1');

  offline = false;
  status = 'succeeded';
  const finished = await checkAgain(generationId, effectId);
  assert.ok(finished.ok);
  assert.equal(finished.generation.status, 'succeeded');
  const resultAssetId = (await getGenerationById({ id: generationId }))?.resultAssetId;
  assert.ok(resultAssetId);
  const result = await getProjectAssetById({ projectId: project.id, assetId: resultAssetId });
  assert.ok(result);
  assert.equal(result.storageProvider, LOCAL_PROJECT_ASSET_PROVIDER);
  assert.equal(
    await readFile(resolveLocalProjectAssetPath({ objectKey: result.objectKey }), 'utf8'),
    'result picture'
  );
  assert.ok((await listProjectAssets({ projectId: project.id })).length >= 2);
});

test('a picture used by several generations is uploaded once, until one is refused', async () => {
  const project = await createProject({ name: 'Shared reference' });
  const assetId = await createLocalAsset(project.id, 'image/png', 'a shared picture');
  let uploads = 0;
  let isRefusing = false;
  const sentUploadIds: unknown[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://api.genway.io/v1/uploads') {
      uploads += 1;
      return Response.json({
        id: `shared-${uploads}`,
        kind: 'image',
        url: `https://media.example.com/uploads/shared-${uploads}.png`,
      });
    }
    if (url === 'https://api.genway.io/v1/jobs') {
      sentUploadIds.push(JSON.parse(String(init?.body)).references[0].uploadId);
      return isRefusing
        ? Response.json({ error: { code: 'invalid_request' } }, { status: 400 })
        : Response.json(
            { id: `shared-job-${sentUploadIds.length}`, status: 'queued', outputs: [] },
            { status: 201 }
          );
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  console.warn = () => undefined;
  console.error = () => undefined;
  const submit = () =>
    submitAssetFirstGeneration({
      origin: 'ui',
      generation: {
        version: 2,
        projectId: project.id,
        modelId: 'nano-banana-pro',
        mode: 'image',
        prompt: 'A green sculpture',
        references: [{ assetId, role: 'reference' }],
        parameters: {},
      },
    });

  await submit();
  await submit();
  assert.equal(uploads, 1);
  assert.deepEqual(sentUploadIds, ['shared-1', 'shared-1']);

  // A refused job may mean the stored copy is unusable, so it is stored anew.
  isRefusing = true;
  await submit();
  isRefusing = false;
  await submit();
  assert.equal(uploads, 2);
  assert.deepEqual(sentUploadIds, ['shared-1', 'shared-1', 'shared-1', 'shared-2']);
});

test('a local error after a paid submit leaves the job running', async () => {
  const project = await createProject({ name: 'Paid job' });
  let mediaAvailable = false;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url === OUTPUT_URL) {
      return mediaAvailable
        ? new Response('late picture', { headers: { 'content-type': 'image/png' } })
        : new Response('busy', { status: 503 });
    }
    // A replayed submit can answer with a job that already ended.
    return Response.json({
      id: 'job-2',
      status: 'succeeded',
      outputs: [{ id: 'out-2', kind: 'image', url: OUTPUT_URL }],
    });
  };
  console.error = () => undefined;
  const submitted = await submitAssetFirstGeneration({
    origin: 'mcp',
    generation: {
      version: 2,
      projectId: project.id,
      modelId: 'nano-banana-pro',
      mode: 'image',
      prompt: 'A green sculpture',
      references: [],
      parameters: {},
    },
  });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.status, 'processing');
  const generationId = String(submitted.body.wmTaskId);
  const stored = await getGenerationById({ id: generationId });
  assert.equal(stored?.status, 'processing');
  assert.equal(stored?.providerTaskId, 'job-2');

  mediaAvailable = true;
  await checkAgain(generationId, 6);
  assert.equal((await getGenerationById({ id: generationId }))?.status, 'succeeded');
});

test('a result over the local limit is reported as unsavable, with its address', async () => {
  const project = await createProject({ name: 'Oversized result' });
  await (await db()).insert(generationHistory).values({
    id: 'oversized-1',
    projectId: project.id,
    effectId: 6,
    status: 'processing',
  });
  const save = () =>
    persistEffectOutputIfNeeded({
      output: { result_url: OUTPUT_URL },
      wmTaskId: 'oversized-1',
      effectId: 6,
      effectType: 2,
    });
  globalThis.fetch = async () =>
    new Response('x', { headers: { 'content-length': String(51 * 1024 * 1024) } });
  await assert.rejects(save, (error: unknown) => {
    assert.ok(error instanceof OutputNotSavableError);
    assert.match(error.message, /larger than the 50 MB/);
    assert.ok(error.message.includes(OUTPUT_URL));
    return true;
  });

  // A failed download can still work later, so it is not reported that way.
  globalThis.fetch = async () => new Response('busy', { status: 503 });
  await assert.rejects(
    save,
    (error: unknown) => error instanceof Error && !(error instanceof OutputNotSavableError)
  );
});

test('a paid job with an unsavable file ends once, keeping its id and address', async () => {
  const project = await createProject({ name: 'Oversized paid job' });
  let downloads = 0;
  globalThis.fetch = async (input) => {
    if (String(input) === OUTPUT_URL) {
      downloads += 1;
      return new Response('x', { headers: { 'content-length': String(51 * 1024 * 1024) } });
    }
    const finished = String(input).endsWith('/v1/jobs/job-3');
    return Response.json({
      id: 'job-3',
      status: finished ? 'succeeded' : 'queued',
      outputs: finished ? [{ id: 'out-3', kind: 'image', url: OUTPUT_URL }] : [],
    });
  };
  const submitted = await submitAssetFirstGeneration({
    origin: 'ui',
    generation: {
      version: 2,
      projectId: project.id,
      modelId: 'nano-banana-pro',
      mode: 'image',
      prompt: 'A green sculpture',
      references: [],
      parameters: {},
    },
  });
  assert.equal(submitted.body.status, 'pending');
  const generationId = String(submitted.body.wmTaskId);

  await checkAgain(generationId, 6);
  await checkAgain(generationId, 6);
  const stored = await getGenerationById({ id: generationId });
  assert.equal(stored?.status, 'failed');
  assert.equal(stored?.providerTaskId, 'job-3');
  assert.match(stored?.error ?? '', /larger than the 50 MB/);
  assert.ok(stored?.error?.includes(OUTPUT_URL));
  assert.equal(downloads, 1);
});

test('precheck refuses a picture format the model cannot read', async () => {
  const project = await createProject({ name: 'WebP frame' });
  const assetId = await createLocalAsset(project.id, 'image/webp');
  globalThis.fetch = async () => assert.fail('precheck must not contact Genway');
  const precheck = (modelId: string) =>
    createAssetFirstGenerationIntent({
      version: 2,
      projectId: project.id,
      modelId,
      mode: 'video',
      prompt: 'The boat drifts away',
      references: [{ assetId, role: 'reference' }],
      parameters: {},
    });
  await assert.rejects(precheck('kling-3'), /accepts only JPEG and PNG pictures/);
  assert.ok(await precheck('seedance-2'));
});

test('precheck refuses a frame directive that cannot be followed', async () => {
  const project = await createProject({ name: 'Frame directives' });
  const first = await createLocalAsset(project.id);
  const second = await createLocalAsset(project.id, 'image/webp');
  globalThis.fetch = async () => assert.fail('precheck must not contact Genway');
  const precheck = (modelId: string, prompt: string, assetIds: string[]) =>
    createAssetFirstGenerationIntent({
      version: 2,
      projectId: project.id,
      modelId,
      mode: 'video',
      prompt,
      references: assetIds.map((assetId) => ({ assetId, role: 'reference' as const })),
      parameters: {},
    });
  await assert.rejects(
    precheck('kling-3', '@Image1 as the last frame', [first]),
    /last frame needs a first frame/
  );
  await assert.rejects(
    precheck('seedance-2', '@Image1 as the first frame', [first, second]),
    /cannot mix a first or last frame with other images/
  );
  assert.ok(
    await precheck('seedance-2', '@Image2 as the first frame, @Image1 as the last frame', [
      first,
      second,
    ])
  );
});

test('the download route serves only media Genway recorded for a generation', async () => {
  const project = await createProject({ name: 'Downloads' });
  const { GET } = (
    DownloadRoute.options as unknown as {
      server: { handlers: { GET: (context: { request: Request }) => Promise<Response> } };
    }
  ).server.handlers;
  const download = async (id: string, providerId: string, url: string) => {
    await (await db()).insert(generationHistory).values({
      id,
      projectId: project.id,
      effectId: 6,
      status: 'succeeded',
      input: { _provider: { id: providerId } },
      output: { result_url: url },
    });
    return GET({
      request: new Request(
        `http://127.0.0.1:3020/api/assets/download?taskId=${id}&url=https://attacker.example/x`
      ),
    });
  };

  const requested: string[] = [];
  let answer = () =>
    new Response('picture', { headers: { 'content-type': 'image/png' } });
  globalThis.fetch = async (input) => {
    requested.push(String(input));
    return answer();
  };
  const allowed = await download('download-1', 'genway', OUTPUT_URL);
  assert.equal(allowed.status, 200);
  assert.equal(await allowed.text(), 'picture');
  assert.deepEqual(requested, [OUTPUT_URL]);

  requested.length = 0;
  assert.equal((await download('download-2', 'beatapi', OUTPUT_URL)).status, 403);
  assert.equal(
    (await download('download-3', 'genway', 'https://192.168.1.1/admin.png')).status,
    403
  );
  assert.deepEqual(requested, []);

  answer = () => new Response('<html>', { headers: { 'content-type': 'text/html' } });
  assert.equal((await download('download-4', 'genway', OUTPUT_URL)).status, 502);
  answer = () =>
    new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:3020/' } });
  assert.equal((await download('download-5', 'genway', OUTPUT_URL)).status, 502);
});

test('the upload route takes one supported file per confirmed generation slot', async () => {
  const project = await createProject({ name: 'Browser upload' });
  const assetId = await createLocalAsset(project.id);
  const intent = await createAssetFirstGenerationIntent({
    version: 2,
    projectId: project.id,
    modelId: 'nano-banana-pro',
    mode: 'image',
    prompt: 'A green sculpture',
    references: [{ assetId, role: 'reference' }],
    parameters: {},
  });
  const { POST } = (
    UploadRoute.options as unknown as {
      server: { handlers: { POST: (context: { request: Request }) => Promise<Response> } };
    }
  ).server.handlers;
  const upload = (file: File, headerIntent: string = intent) => {
    const form = new FormData();
    form.set('file', file);
    form.set('projectId', project.id);
    form.set('generationIntentToken', intent);
    return POST({
      request: new Request('http://127.0.0.1:3020/api/storage/upload', {
        method: 'POST',
        headers: {
          'x-beatapi-project-id': project.id,
          'x-beatapi-generation-intent': headerIntent,
        },
        body: form,
      }),
    });
  };

  let sent = 0;
  let accept = false;
  globalThis.fetch = async (input) => {
    assert.equal(String(input), 'https://api.genway.io/v1/uploads');
    sent += 1;
    return accept
      ? Response.json({
          id: 'upload-9',
          kind: 'image',
          url: 'https://media.example.com/uploads/upload-9.png',
        })
      : Response.json({ error: { code: 'unsupported_format' } }, { status: 400 });
  };
  console.error = () => undefined;
  const picture = new File(['picture'], 'a.png', { type: 'image/png' });
  assert.equal((await upload(picture, 'another-intent')).status, 403);
  assert.equal(
    (await upload(new File(['clip'], 'a.webm', { type: 'video/webm' }))).status,
    415
  );
  assert.equal(sent, 0);

  // A refused file gives its slot back, so the same generation can retry.
  assert.equal((await upload(picture)).status, 400);
  accept = true;
  const stored = await upload(picture);
  assert.equal(stored.status, 200);
  assert.deepEqual(await stored.json(), {
    url: 'https://media.example.com/uploads/upload-9.png',
    key: 'upload-9',
    provider: 'genway',
  });
  assert.equal((await upload(picture)).status, 403);
  assert.equal(sent, 2);
});
