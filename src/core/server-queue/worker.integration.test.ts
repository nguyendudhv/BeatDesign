import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, afterEach, test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-queue-test-'));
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

const { closeSqliteDb } = await import('@/core/db/sqlite');
const { db } = await import('@/core/db');
const { generationHistory, generationQueue } = await import(
  '@/config/db/schema'
);
const { saveConfigs } = await import('@/modules/config/service');
const { failGenerationUploadIntent, issueGenerationUploadIntent } =
  await import('@/core/effects/generation-upload-intent');
const { createProject, loadProjectWithLatestSnapshot } = await import(
  '@/core/projects/projects'
);
const {
  applyCanvasOperations,
  CanvasNodeChangedError,
  submitCanvasGeneration,
  toCommandCanvasCards,
} = await import('@/core/commands/canvas-generation-service');
const { noteGenerationRead } = await import('@/core/effects/generation-reads');
const { recordGeneration, updateGenerationById } = await import(
  '@/core/effects/record-generation'
);
const { getActiveGenerationProvider, getGenerationModelBinding } = await import(
  '@/core/generation-providers/registry'
);
const {
  createCanvasQueueWorker,
  NOT_SENT_CHANGED_MESSAGE,
  NOT_SENT_REFERENCE_MESSAGE,
} = await import('./worker');
const { listQueuedNodes, markNodeSending } = await import('./store');

await saveConfigs({ GENWAY_API_KEY: 'gw-test-key-0123456789' });

const originalFetch = globalThis.fetch;
const originalWarn = console.warn;
const originalError = console.error;
const workers: Array<ReturnType<typeof createCanvasQueueWorker>> = [];
afterEach(() => {
  for (const worker of workers.splice(0)) worker.stop();
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
  console.error = originalError;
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

/** A provider whose jobs are accepted at once and ended by the test. */
const createProvider = () => {
  const submits: Array<{ key: string | null; body: Record<string, unknown> }> =
    [];
  const states = new Map<string, 'running' | 'succeeded' | 'failed'>();
  const kinds = new Map<string, 'image' | 'video'>();
  let refusals = 0;
  let uploads = 0;
  let held: Promise<void> | null = null;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://api.genway.io/v1/uploads') {
      uploads += 1;
      return Response.json({
        id: `upload-${uploads}`,
        kind: 'image',
        url: `https://media.example.com/uploads/upload-${uploads}.png`,
      });
    }
    if (url === 'https://api.genway.io/v1/jobs') {
      if (refusals > 0) {
        refusals -= 1;
        return Response.json(
          { error: { code: 'too_many_in_flight', params: { max: 20 } } },
          { status: 429 }
        );
      }
      await held;
      const body = JSON.parse(String(init?.body));
      submits.push({
        key: new Headers(init?.headers).get('idempotency-key'),
        body,
      });
      const id = `job-${submits.length}-${Math.random().toString(36).slice(2)}`;
      states.set(id, 'running');
      kinds.set(id, body.model === 'muse-video' ? 'video' : 'image');
      return Response.json(
        { id, status: 'queued', outputs: [] },
        { status: 201 }
      );
    }
    const job = /\/v1\/jobs\/(.+)$/.exec(url)?.[1];
    if (job) {
      const status = states.get(job) ?? 'running';
      const kind = kinds.get(job);
      return Response.json({
        id: job,
        status,
        ...(status === 'failed'
          ? { error: { code: 'generation_failed' } }
          : {}),
        outputs:
          status === 'succeeded'
            ? [
                {
                  id: `out-${job}`,
                  kind,
                  url: `https://media.example.com/outputs/${job}.${
                    kind === 'video' ? 'mp4' : 'png'
                  }`,
                },
              ]
            : [],
      });
    }
    if (url.startsWith('https://media.example.com/outputs/')) {
      return new Response(`result of ${url}`, {
        headers: {
          'content-type': url.endsWith('.mp4') ? 'video/mp4' : 'image/png',
        },
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  return {
    submits,
    get jobIds() {
      return [...states.keys()];
    },
    /** A job the provider took without this test's submit. */
    accept: (kind: 'image' | 'video') => {
      const id = `taken-${Math.random().toString(36).slice(2)}`;
      states.set(id, 'running');
      kinds.set(id, kind);
      return id;
    },
    refuse: (times: number) => {
      refusals = times;
    },
    /** The provider does not answer submits until the returned call. */
    hold: () => {
      let release!: () => void;
      held = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
    finish: async (index: number, status: 'succeeded' | 'failed') => {
      states.set([...states.keys()][index]!, status);
      // The last status check moves into the past, so the next one is due.
      await (await db())
        .update(generationHistory)
        .set({ lastProviderSyncAt: new Date(0) });
    },
  };
};

const node = (
  id: string,
  type: 'image' | 'video',
  referenceCardIds: string[] = [],
  prompt = `A ${type} of a mountain, node ${id}`
) => ({
  id,
  kind: 'generation' as const,
  type,
  name: id,
  url: null,
  resultText: null,
  prompt,
  referenceCardIds,
  workflowTemplateId: null,
  status: 'idle' as const,
  error: null,
  modelId: type === 'image' ? 'muse-image' : 'muse-video',
  aspectRatio: '16:9' as const,
  outputQuality: type === 'image' ? ('1k' as const) : ('720p' as const),
  duration: type === 'image' ? ('5s' as const) : ('10s' as const),
  mode: 'quality' as const,
  variant: 'standard' as const,
  quality: 'standard' as const,
  sourceGenerationId: null,
});

let commands = 0;
const createCanvas = async (cards: Array<ReturnType<typeof node>>) => {
  const project = await createProject({ name: 'Queue' });
  await applyCanvasOperations({
    projectId: project.id,
    origin: 'system',
    commandKey: `seed-${(commands += 1)}`,
    operations: cards.map((card) => ({ type: 'upsert_card' as const, card })),
  });
  return project.id;
};

const readCards = async (projectId: string) =>
  toCommandCanvasCards(
    (await loadProjectWithLatestSnapshot({ projectId }))!.snapshot.cards
  );
const readCard = async (projectId: string, id: string) =>
  (await readCards(projectId)).find((card) => card.id === id)!;
const outputsOf = async (projectId: string, id: string) =>
  (await readCards(projectId)).filter(
    (card) => card.kind === 'output' && card.sourceConfigCardId === id
  );

const start = (options: Parameters<typeof createCanvasQueueWorker>[0] = {}) => {
  // Passes are run by the test, not by the timer.
  const worker = createCanvasQueueWorker({ tickMs: 3_600_000, ...options });
  workers.push(worker);
  return worker;
};

const pause = () => new Promise((done) => originalSetTimeout(done, 20));

const until = async (
  worker: ReturnType<typeof createCanvasQueueWorker>,
  isDone: () => boolean | Promise<boolean>
) => {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    await worker.tick();
    if (await isDone()) return;
    await pause();
  }
  assert.fail('the queue did not get there');
};

/** Runs more passes, for checking that nothing else happens. */
const settle = async (worker: ReturnType<typeof createCanvasQueueWorker>) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await worker.tick();
    await pause();
  }
};

test('queued nodes are sent in order of need, within the limit, over a restart', async () => {
  const provider = createProvider();
  const projectId = await createCanvas([
    node('img', 'image'),
    node('v1', 'video', ['img']),
    node('v2', 'video', ['img']),
    node('v3', 'video', ['img']),
  ]);
  const first = start({ limit: 2 });
  await first.enqueue({ projectId, cardIds: ['v1', 'v2', 'v3', 'img'] });

  await until(first, () => provider.submits.length === 1);
  await settle(first);
  assert.equal(provider.submits.length, 1, 'videos wait for their picture');
  assert.deepEqual(
    (await first.list(projectId)).map(({ state }) => state),
    ['reference', 'reference', 'reference']
  );

  await provider.finish(0, 'succeeded');
  await until(first, () => provider.submits.length === 3);
  await settle(first);
  assert.equal(provider.submits.length, 3, 'two run, the third waits');
  const [picture] = await outputsOf(projectId, 'img');
  assert.equal(picture?.status, 'succeeded');
  assert.ok(picture?.assetId, 'the picture is a project asset');
  for (const { body } of provider.submits.slice(1)) {
    assert.equal(body.model, 'muse-video');
    assert.deepEqual(body.references, [
      { role: 'reference', uploadId: 'upload-1' },
    ]);
    assert.equal((body.output as { durationS?: number }).durationS, 10);
  }

  // The server process ends; another one takes over from the database.
  first.stop();
  const second = start({ limit: 2 });
  await settle(second);
  assert.equal(provider.submits.length, 3, 'nothing is sent twice');

  await provider.finish(1, 'succeeded');
  await until(second, () => provider.submits.length === 4);
  assert.equal(new Set(provider.submits.map(({ key }) => key)).size, 4);

  await provider.finish(2, 'succeeded');
  await provider.finish(3, 'failed');
  await until(second, async () =>
    (await readCards(projectId))
      .filter((card) => card.kind === 'output')
      .every((card) => card.status !== 'pending')
  );
  const statuses = (await readCards(projectId))
    .filter((card) => card.kind === 'output')
    .map((card) => card.status)
    .sort();
  assert.deepEqual(statuses, ['failed', 'succeeded', 'succeeded', 'succeeded']);
  assert.deepEqual(await second.list(projectId), []);
});

test('nodes on a crowded Canvas are sent and get their results', async () => {
  const provider = createProvider();
  const projectId = await createCanvas([
    ...Array.from({ length: 198 }, (_, index) =>
      node(`other-${index}`, 'image')
    ),
    node('v1', 'video'),
    node('v2', 'video'),
  ]);
  const worker = start();
  await worker.enqueue({ projectId, cardIds: ['v1', 'v2'] });
  await until(worker, () => provider.submits.length === 2);

  await provider.finish(0, 'succeeded');
  await provider.finish(1, 'succeeded');
  await until(worker, async () =>
    (await readCards(projectId))
      .filter((card) => card.kind === 'output')
      .every((card) => card.status === 'succeeded')
  );
  assert.equal((await readCards(projectId)).length, 202);
});

test('a refusal for capacity leaves no failed card and is sent again', async () => {
  const provider = createProvider();
  console.warn = () => {};
  const projectId = await createCanvas([node('a', 'image')]);
  const timers: Array<() => void> = [];
  const worker = start({
    setTimer: (callback) => {
      timers.push(callback);
      return () => {};
    },
  });
  provider.refuse(20);
  await worker.enqueue({ projectId, cardIds: ['a'] });

  await until(worker, () => timers.length === 1);
  assert.deepEqual(await outputsOf(projectId, 'a'), []);
  assert.equal((await readCard(projectId, 'a')).status, 'idle');
  assert.deepEqual(
    (await worker.list(projectId)).map(({ cardId }) => cardId),
    ['a']
  );

  provider.refuse(0);
  timers[0]!();
  await until(worker, () => provider.submits.length === 1);
  assert.equal((await outputsOf(projectId, 'a')).length, 1);
  assert.deepEqual(await worker.list(projectId), []);
});

test('a node waits while other sends hold the upload authorizations', async () => {
  const provider = createProvider();
  console.warn = () => {};
  const projectId = await createCanvas([
    node('img', 'image'),
    node('v', 'video', ['img']),
  ]);
  const timers: Array<() => void> = [];
  const worker = start({
    setTimer: (callback) => {
      timers.push(callback);
      return () => {};
    },
  });
  await worker.enqueue({ projectId, cardIds: ['img', 'v'] });
  await until(worker, () => provider.submits.length === 1);

  // Another tab or agent is in the middle of two submits with references.
  const others = await Promise.all(
    [1, 2].map(() =>
      issueGenerationUploadIntent({
        projectId,
        effectId: 1,
        expectedUploadCount: 1,
      })
    )
  );
  await provider.finish(0, 'succeeded');
  await until(worker, () => timers.length === 1);
  assert.deepEqual(await outputsOf(projectId, 'v'), []);
  assert.equal((await readCard(projectId, 'v')).status, 'idle');
  assert.equal(provider.submits.length, 1);

  for (const intentId of others) {
    await failGenerationUploadIntent({ intentId });
  }
  timers[0]!();
  await until(worker, () => provider.submits.length === 2);
  assert.deepEqual(await worker.list(projectId), []);
});

test('a node that was edited or lost its reference says why it was not sent', async () => {
  const provider = createProvider();
  const projectId = await createCanvas([
    node('img', 'image'),
    node('edited', 'video', ['img']),
    node('orphan', 'video', ['img']),
  ]);
  const worker = start();
  await worker.enqueue({ projectId, cardIds: ['img', 'edited', 'orphan'] });
  await until(worker, () => provider.submits.length === 1);

  await applyCanvasOperations({
    projectId,
    origin: 'system',
    commandKey: 'edit-a-waiting-node',
    operations: [
      {
        type: 'upsert_card',
        card: node('edited', 'video', ['img'], 'Something else'),
      },
    ],
  });
  await provider.finish(0, 'failed');

  await until(worker, async () => (await worker.list(projectId)).length === 0);
  assert.equal(provider.submits.length, 1);
  const orphan = await readCard(projectId, 'orphan');
  assert.equal(orphan.status, 'failed');
  assert.equal(orphan.error, NOT_SENT_REFERENCE_MESSAGE);
  assert.ok(
    [NOT_SENT_CHANGED_MESSAGE, NOT_SENT_REFERENCE_MESSAGE].includes(
      (await readCard(projectId, 'edited')).error ?? ''
    )
  );
});

test('a node taken out of the queue is not sent', async () => {
  const provider = createProvider();
  const projectId = await createCanvas([
    node('img', 'image'),
    node('v', 'video', ['img']),
  ]);
  const worker = start();
  await worker.enqueue({ projectId, cardIds: ['img', 'v'] });
  await until(worker, () => provider.submits.length === 1);

  assert.deepEqual(await worker.remove({ projectId }), ['v']);
  await provider.finish(0, 'succeeded');
  await settle(worker);
  assert.equal(provider.submits.length, 1);
});

/** A process ended after placing the output card of a send. */
const createLostSend = async () => {
  const projectId = await createCanvas([node('a', 'image')]);
  const before = start();
  before.stop();
  await before.enqueue({ projectId, cardIds: ['a'] });
  before.stop();
  await settle(before);
  await markNodeSending(projectId, 'a', `queue-lost-${projectId}`);
  await applyCanvasOperations({
    projectId,
    origin: 'system',
    commandKey: 'place-lost-output',
    operations: [
      {
        type: 'upsert_card',
        card: createOutput(`queue-lost-${projectId}`, 'a', null),
      },
    ],
  });
  return projectId;
};

const createOutput = (
  runId: string,
  sourceCardId: string,
  generationId: string | null
) => ({
  ...node(sourceCardId, 'image'),
  id: `output:${runId}`,
  kind: 'output' as const,
  status: 'pending' as const,
  referenceCardIds: [sourceCardId],
  sourceConfigCardId: sourceCardId,
  generationRunId: `run:${runId}`,
  sourceGenerationId: generationId,
  generationSnapshot: {
    type: 'image' as const,
    prompt: 'A picture',
    referenceCardIds: [],
    workflowTemplateId: null,
    modelId: 'muse-image',
    aspectRatio: '16:9' as const,
    outputQuality: '1k' as const,
    duration: '5s' as const,
    mode: 'quality' as const,
    variant: 'standard' as const,
    quality: 'standard' as const,
    capturedAt: new Date().toISOString(),
  },
});

/** The job row the server writes before it calls the provider. */
const recordJob = async (projectId: string) => {
  const effectId = getGenerationModelBinding({
    modelId: 'muse-image',
    providerId: getActiveGenerationProvider().id,
  })!.effectId;
  return (await recordGeneration({
    projectId,
    effectId,
    status: 'pending',
    input: { prompt: 'A picture', _source: { canvasSource: { sourceCardId: 'a' } } },
  }))!;
};

test('a send that ended before the provider was called is made once', async () => {
  const provider = createProvider();
  const projectId = await createLostSend();

  // Soon after, it could still be another server's send.
  const early = start();
  await settle(early);
  assert.equal(provider.submits.length, 0);
  early.stop();

  const after = start({ lostSendGraceMs: 0 });
  await until(after, () => provider.submits.length === 1);
  await settle(after);

  assert.equal(provider.submits.length, 1);
  const outputs = await outputsOf(projectId, 'a');
  assert.equal(outputs.length, 1, 'the card of the lost send is gone');
  assert.notEqual(outputs[0]!.id, `output:queue-lost-${projectId}`);
});

test('a send without an answer from the provider is not repeated', async () => {
  const provider = createProvider();
  const projectId = await createLostSend();
  await recordJob(projectId);

  const after = start();
  await settle(after);

  assert.equal(provider.submits.length, 0);
  assert.deepEqual(await listQueuedNodes(projectId), []);
  const [output] = await outputsOf(projectId, 'a');
  assert.equal(output?.status, 'failed');
  assert.match(output?.error ?? '', /may still have been created and charged/);
});

test('a job the provider had accepted is linked to its card again', async () => {
  const provider = createProvider();
  const projectId = await createLostSend();
  const generationId = await recordJob(projectId);
  const jobId = provider.accept('image');
  await updateGenerationById({
    id: generationId,
    status: 'processing',
    output: { taskId: jobId, providerTaskId: jobId },
  });

  const after = start();
  await settle(after);
  assert.equal(provider.submits.length, 0, 'it is paid for already');
  let [output] = await outputsOf(projectId, 'a');
  assert.equal(
    output?.kind === 'output' && output.sourceGenerationId,
    generationId
  );

  await provider.finish(0, 'succeeded');
  await until(after, async () => {
    [output] = await outputsOf(projectId, 'a');
    return output?.status === 'succeeded';
  });
  assert.ok(output?.assetId);
});

test('a result that arrives after a pass during its submit is still written', async () => {
  const provider = createProvider();
  const projectId = await createCanvas([node('a', 'image')]);
  const release = provider.hold();
  const worker = start();
  await worker.enqueue({ projectId, cardIds: ['a'] });
  await until(worker, async () => (await outputsOf(projectId, 'a')).length === 1);
  // The card has no job id yet, and this is the only node of the project.
  await settle(worker);

  release();
  await until(worker, () => provider.submits.length === 1);
  await until(
    worker,
    async () => (await listQueuedNodes(projectId)).length === 0
  );
  await provider.finish(0, 'succeeded');
  await until(
    worker,
    async () => (await outputsOf(projectId, 'a'))[0]?.status === 'succeeded'
  );
});

test('a job of a page is written only when the page leaves it', async () => {
  const provider = createProvider();
  const projectId = await createCanvas([
    node('a', 'image'),
    node('v', 'video', ['a']),
  ]);
  // Sent by a tab, which has the card and the job id.
  const generationId = await recordJob(projectId);
  const jobId = provider.accept('image');
  await updateGenerationById({
    id: generationId,
    status: 'processing',
    output: { taskId: jobId, providerTaskId: jobId },
  });
  await applyCanvasOperations({
    projectId,
    origin: 'system',
    commandKey: 'place-tab-output',
    operations: [
      {
        type: 'upsert_card',
        card: createOutput('tab-run', 'a', generationId),
      },
    ],
  });
  const worker = start({ pageWriteGraceMs: 500 });
  await worker.enqueue({ projectId, cardIds: ['v'] });
  await provider.finish(0, 'succeeded');

  for (let attempt = 0; attempt < 10; attempt += 1) {
    noteGenerationRead(generationId);
    await worker.tick();
    await new Promise((done) => originalSetTimeout(done, 100));
  }
  assert.equal(
    (await outputsOf(projectId, 'a'))[0]?.status,
    'pending',
    'the tab that follows the job writes it'
  );
  assert.equal(provider.submits.length, 0);

  // The tab is closed.
  await new Promise((done) => originalSetTimeout(done, 600));
  await until(worker, () => provider.submits.length === 1);
  assert.equal((await outputsOf(projectId, 'a'))[0]?.status, 'succeeded');
});

test('a save between reading and placing a node is kept, not undone', async () => {
  const provider = createProvider();
  const projectId = await createCanvas([node('a', 'image')]);
  let asked = 0;

  await submitCanvasGeneration({
    projectId,
    cardId: 'a',
    commandId: 'queue-race',
    origin: 'system',
    stillWanted: async () => {
      asked += 1;
      if (asked === 1) {
        // Saved by the page right after the queue read the Canvas.
        await applyCanvasOperations({
          projectId,
          origin: 'system',
          commandKey: 'rename-in-between',
          operations: [
            {
              type: 'upsert_card',
              card: { ...node('a', 'image'), name: 'Renamed' },
            },
          ],
        });
      }
      return true;
    },
  });

  assert.equal(asked, 2, 'the Canvas is read again');
  assert.equal((await readCard(projectId, 'a')).name, 'Renamed');
  assert.equal(provider.submits.length, 1);
});

test('a node that is no longer wanted when it is placed is not sent', async () => {
  const provider = createProvider();
  const projectId = await createCanvas([node('a', 'image')]);

  await assert.rejects(
    submitCanvasGeneration({
      projectId,
      cardId: 'a',
      commandId: 'queue-unwanted',
      origin: 'system',
      stillWanted: () => false,
    }),
    CanvasNodeChangedError
  );

  assert.deepEqual(await outputsOf(projectId, 'a'), []);
  assert.equal(provider.submits.length, 0);
});

test('a job of a removed provider does not hold a slot', async () => {
  const provider = createProvider();
  // Jobs and nodes left by the tests before this one would take the only slot.
  await (await db()).update(generationHistory).set({ status: 'failed' });
  await (await db()).delete(generationQueue);
  const other = await createCanvas([node('old', 'image')]);
  await recordGeneration({
    projectId: other,
    effectId: 987654,
    status: 'processing',
    input: { _provider: { id: 'gone' } },
    output: { providerTaskId: 'never-ends' },
  });
  const projectId = await createCanvas([node('a', 'image')]);
  const worker = start({ limit: 1 });

  await worker.enqueue({ projectId, cardIds: ['a'] });
  await until(worker, () => provider.submits.length === 1);
});
