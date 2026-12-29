import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-generation-mcp-'));
process.env.BEATDESIGN_DATA_DIR = directory;
execFileSync(
  process.execPath,
  [resolve('node_modules/drizzle-kit/bin.cjs'), 'push', '--force'],
  { env: process.env, stdio: 'pipe', windowsHide: true }
);

// A submitted job starts a poller; it must not hold the process open.
const originalSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) =>
  originalSetTimeout(...args).unref()) as typeof setTimeout;

const { closeSqliteDb } = await import('@/core/db/sqlite');
const { getActiveGenerationProvider } = await import(
  '@/core/generation-providers/registry'
);
const { GENWAY_MODELS } = await import(
  '@/core/generation-providers/genway-models'
);
const { createProject, loadProjectWithLatestSnapshot } = await import(
  '@/core/projects/projects'
);
const {
  LOCAL_PROJECT_ASSET_BUCKET,
  LOCAL_PROJECT_ASSET_PROVIDER,
  persistLocalProjectAsset,
} = await import('@/core/projects/local-project-assets');
const { linkProjectAsset, recordUserAsset } = await import(
  '@/core/workspace-lib/assets/user-assets'
);
const { saveConfigs } = await import('@/modules/config/service');
const { startBeatDesignMcpHttpServer } = await import('./http-server');

await saveConfigs({ GENWAY_API_KEY: 'gw-test-key-0123456789' });

const provider = getActiveGenerationProvider();
const createGenwayAdapter = provider.createAdapter;
let adaptersCreated = 0;
provider.createAdapter = () => {
  adaptersCreated += 1;
  throw new Error('These tests must not reach the provider.');
};

const token = 'test-generation-tools';
const server = await startBeatDesignMcpHttpServer({
  host: '127.0.0.1',
  port: 0,
  token,
});
after(async () => {
  globalThis.setTimeout = originalSetTimeout;
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done()))
  );
  await closeSqliteDb();
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 100,
  });
});

const call = async (name: string, args: Record<string, unknown>) => {
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  const body = JSON.parse(
    text
      .split('\n')
      .find((line) => line.startsWith('data: '))
      ?.slice('data: '.length) ?? text
  );
  const result = body.result as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.ok(result, text);
  return { isError: result.isError === true, text: result.content[0].text };
};

test('the MCP model list offers the Genway models by kind', async () => {
  for (const kind of ['image', 'video'] as const) {
    const { text } = await call('bdesign_generation_models', { kind });
    const ids = (JSON.parse(text) as Array<{ id: string }>).map(({ id }) => id);
    assert.deepEqual(
      ids,
      GENWAY_MODELS.filter((model) => model.kind === kind).map(
        ({ modelId }) => modelId
      )
    );
  }
});

test('an MCP caller can look a model up by its Genway key', async () => {
  const { isError, text } = await call('bdesign_generation_model_get', {
    modelId: 'grok-video-1.5',
  });
  assert.equal(isError, false, text);
  assert.equal(JSON.parse(text).id, 'grok-imagine-video-1.5');

  const missing = await call('bdesign_generation_model_get', {
    modelId: 'veo-3.1',
  });
  assert.equal(missing.isError, true);
});

test('an MCP analysis request is refused before Canvas changes', async () => {
  const project = await createProject({ name: 'Analysis refusal' });
  const before = await loadProjectWithLatestSnapshot({ projectId: project.id });

  const { isError, text } = await call('bdesign_generation_submit', {
    projectId: project.id,
    sourceCardId: 'any-card',
    mode: 'analysis',
    modelId: 'video-analysis',
    prompt: 'Describe the clip',
  });

  assert.equal(isError, true);
  assert.match(text, /Video analysis is not available/);
  const state = await loadProjectWithLatestSnapshot({ projectId: project.id });
  assert.equal(state?.snapshotVersion, before?.snapshotVersion);
  assert.equal(adaptersCreated, 0);
});

const createLocalAsset = async (projectId: string, type: 'image' | 'video') => {
  const mimeType = type === 'image' ? 'image/png' : 'video/mp4';
  const persisted = await persistLocalProjectAsset({
    projectId,
    filename: type === 'image' ? 'person.png' : 'dance.mp4',
    mimeType,
    bytes: new TextEncoder().encode(`local ${type}`),
  });
  const assetId = await recordUserAsset({
    id: persisted.assetId,
    type,
    source: 'upload',
    storageProvider: LOCAL_PROJECT_ASSET_PROVIDER,
    bucket: LOCAL_PROJECT_ASSET_BUCKET,
    objectKey: persisted.objectKey,
    publicUrl: persisted.publicUrl,
    filename: persisted.filename,
    mimeType,
  });
  await linkProjectAsset({ projectId, assetId, role: 'upload' });
  return { assetId, url: persisted.publicUrl };
};

/** Answers for Genway and records the jobs; MCP calls still reach the server. */
const withFakeGenway = async (run: (jobs: string[]) => Promise<void>) => {
  const originalFetch = globalThis.fetch;
  const jobs: string[] = [];
  const upload = (kind: string) =>
    Response.json({
      id: `upload-${kind}`,
      kind,
      url: `https://media.example.com/uploads/${kind}`,
    });
  provider.createAdapter = createGenwayAdapter;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1:')) return originalFetch(input, init);
    const path = url.replace('https://api.genway.io/v1/', '');
    if (path === 'uploads') return upload('image');
    if (path === 'uploads/video/init') {
      return Response.json({ id: 'parts', partBytes: 1_000_000, parts: 1 });
    }
    if (path === 'uploads/video/parts/parts/1') return Response.json({});
    if (path === 'uploads/video/parts/complete') return upload('video');
    if (path !== 'jobs') throw new Error(`Unexpected request: ${url}`);
    jobs.push(JSON.parse(String(init?.body)).model);
    return Response.json(
      { id: `job-${jobs.length}`, status: 'queued', outputs: [] },
      { status: 201 }
    );
  };
  try {
    await run(jobs);
  } finally {
    globalThis.fetch = originalFetch;
  }
};

const addCards = async (
  projectId: string,
  cards: Array<Record<string, unknown>>
) => {
  const { isError, text } = await call('bdesign_canvas_apply', {
    projectId,
    operations: cards.map((card) => ({ type: 'upsert_card', card })),
  });
  assert.equal(isError, false, text);
};

test('a card with only a prompt and a model can be submitted for every model', async () => {
  await withFakeGenway(async (jobs) => {
    for (const { modelId, genwayKey, kind, motionControl } of GENWAY_MODELS) {
      const project = await createProject({ name: modelId });
      const inputs = motionControl
        ? [
            { id: 'person', type: 'image' as const },
            { id: 'dance', type: 'video' as const },
          ]
        : [];
      await addCards(project.id, [
        ...(await Promise.all(
          inputs.map(async ({ id, type }) => ({
            id,
            kind: 'asset',
            type,
            name: id,
            ...(await createLocalAsset(project.id, type)),
          }))
        )),
        {
          id: 'draft',
          kind: 'generation',
          type: kind,
          name: 'Draft',
          modelId,
          prompt: 'A paper boat on a lake',
          referenceCardIds: inputs.map(({ id }) => id),
        },
      ]);

      const { isError, text } = await call('bdesign_generation_submit', {
        projectId: project.id,
        sourceCardId: 'draft',
        mode: kind,
        modelId,
        prompt: 'A paper boat on a lake',
      });

      assert.equal(isError, false, `${modelId}: ${text}`);
      assert.equal(jobs.at(-1), genwayKey);
    }
    assert.equal(jobs.length, GENWAY_MODELS.length);
  });
});

test('a refused MCP submission leaves Canvas as it was', async () => {
  await withFakeGenway(async (jobs) => {
    const project = await createProject({ name: 'Refused settings' });
    await addCards(project.id, [
      {
        id: 'draft',
        kind: 'generation',
        type: 'video',
        name: 'Draft',
        modelId: 'kling-3',
        prompt: 'A paper boat',
        // A caller's own choice is never swapped for another one.
        outputQuality: '1k',
      },
    ]);
    const before = await loadProjectWithLatestSnapshot({
      projectId: project.id,
    });

    const { isError, text } = await call('bdesign_generation_submit', {
      projectId: project.id,
      sourceCardId: 'draft',
      mode: 'video',
      modelId: 'kling-3',
      prompt: 'A paper boat',
    });

    assert.equal(isError, true);
    assert.match(text, /wmOutputQuality/);
    const after = await loadProjectWithLatestSnapshot({
      projectId: project.id,
    });
    assert.deepEqual(after?.snapshot.cards, before?.snapshot.cards);
    assert.equal(after?.snapshotVersion, before?.snapshotVersion);
    assert.deepEqual(jobs, []);
  });
});
