import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';

import type {
  CanvasCard,
  CanvasOutputCard,
} from '@/core/beatcanvas/canvas-types';
import { getWorkspaceModelsByType } from '@/core/effects/workspace-models';
import { effectMetadataKeys } from '@/core/workspace-lib/app/workspace-query-keys';

import {
  clearGenerationActivities,
  getGenerationActivity,
} from './generation-activity-store';
import { useBeatCanvasGenerationRuntime } from './use-beatcanvas-generation-runtime';

afterEach(clearGenerationActivities);

const settings = {
  aspectRatio: '16:9',
  outputQuality: '720p',
  duration: '5s',
  mode: 'quality',
  variant: 'standard',
  quality: 'standard',
} as const;

const createCards = () =>
  ({
    'draft-1': {
      id: 'draft-1',
      kind: 'generation',
      type: 'video',
      modelId: 'veo-3.1',
      status: 'processing',
      referenceCardIds: [],
      ...settings,
    },
    'output-1': {
      id: 'output-1',
      kind: 'output',
      type: 'video',
      name: 'Take 1',
      status: 'processing',
      sourceConfigCardId: 'draft-1',
      sourceGenerationId: 'generation-1',
      generationRunId: 'run-1',
      generationSnapshot: {
        type: 'video',
        modelId: 'veo-3.1',
        capturedAt: '2026-12-29T00:00:00.000Z',
        ...settings,
      },
      referenceCardIds: [],
      ...settings,
    },
  }) as unknown as Record<string, CanvasCard>;

const resumeWithResponse = async (
  response: (url: string) => Response | Promise<Response>,
  cards = createCards()
) => {
  const canvasCardsRef = { current: cards };
  const patchCard = (id: string, patch: object) => {
    canvasCardsRef.current = {
      ...canvasCardsRef.current,
      [id]: { ...canvasCardsRef.current[id], ...patch } as CanvasCard,
    };
  };
  let resume: (() => void) | undefined;

  function Harness() {
    ({ resumeInFlightGenerations: resume } = useBeatCanvasGenerationRuntime({
      projectId: 'project-1',
      studioT: (key) => key,
      canvasCardsRef,
      imageModels: [],
      videoModels: [],
      isCanvasReady: false,
      createGenerationOutput: () => null,
      updateGenerationOutput: patchCard,
      removeGenerationOutput: () => {},
      completeGenerationOutput: ({ outputCardId, url }) => {
        patchCard(outputCardId, { status: 'succeeded', error: null, url });
        patchCard('draft-1', { pinnedOutputId: outputCardId, url });
        return outputCardId;
      },
      setErrorMessage: () => {},
      setStatusMessage: () => {},
      updateDraftCard: patchCard,
    }));
    return null;
  }

  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.ok(url.startsWith('/api/effects/status?'), `Not a check: ${url}`);
    return response(url);
  };
  // The wait between two status checks takes no time here.
  globalThis.setTimeout = ((callback: () => void, ms?: number) =>
    originalSetTimeout(callback, ms === 5_000 ? 0 : ms)) as typeof setTimeout;
  try {
    renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <Harness />
      </QueryClientProvider>
    );
    resume?.();
    // Canvas restores its document again whenever another tab or Agent edits it.
    resume?.();
    await new Promise((resolve) => setTimeout(resolve, 200));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
  }
  return canvasCardsRef.current;
};

test('a job that can no longer be fetched fails its output and frees the draft', async () => {
  const cards = await resumeWithResponse(() =>
    Response.json({ error: 'Provider is gone.' }, { status: 410 })
  );

  assert.equal(cards['output-1'].status, 'failed');
  assert.equal(cards['output-1'].error, 'Provider is gone.');
  assert.equal(cards['draft-1'].status, 'idle');
  assert.equal(cards['draft-1'].modelId, 'veo-3.1');
});

test('a finished job of a removed model still lands on Canvas', async () => {
  const cards = await resumeWithResponse(() =>
    Response.json({
      status: 'succeeded',
      output: { stored_result_url: '/api/app/projects/project-1/assets/a' },
    })
  );

  assert.equal(cards['output-1'].status, 'succeeded');
  assert.equal(cards['output-1'].url, '/api/app/projects/project-1/assets/a');
  assert.equal(cards['draft-1'].status, 'idle');
});

test('losing the connection for a while does not fail a resumed job', async () => {
  let checks = 0;
  const cards = await resumeWithResponse(() => {
    checks += 1;
    if (checks <= 20) return Response.json({ error: 'down' }, { status: 503 });
    return Response.json({
      status: 'succeeded',
      output: { stored_result_url: '/api/app/projects/project-1/assets/a' },
    });
  });

  assert.equal(cards['output-1'].status, 'succeeded');
  assert.equal(cards['draft-1'].status, 'idle');
});

const SAVED_URL = '/api/app/projects/project-1/assets/a';
const succeeded = () =>
  Response.json({
    status: 'succeeded',
    output: { stored_result_url: SAVED_URL },
  });

/** The job ran, but this browser marked its card as failed. */
const createFailedCards = () => {
  const cards = createCards();
  return {
    'draft-1': { ...cards['draft-1'], status: 'idle' },
    'output-1': {
      ...cards['output-1'],
      status: 'failed',
      error: 'waitForGenerationResult is not defined',
    },
  } as Record<string, CanvasCard>;
};

test('a card that failed only in the browser gets its saved result back', async () => {
  const cards = await resumeWithResponse(succeeded, createFailedCards());

  assert.equal(cards['output-1'].status, 'succeeded');
  assert.equal(cards['output-1'].error, null);
  assert.equal(cards['output-1'].url, SAVED_URL);
  assert.equal(cards['draft-1'].url, SAVED_URL);
  assert.equal(cards['draft-1'].status, 'idle');
});

test('a failed card whose job is still running is followed to its result', async () => {
  let checks = 0;
  const seen: unknown[] = [];
  const cards = await resumeWithResponse(() => {
    checks += 1;
    seen.push(getGenerationActivity('draft-1')?.progress ?? null);
    return checks <= 3
      ? Response.json({ status: 'processing', output: { progress: 40 } })
      : succeeded();
  }, createFailedCards());

  assert.equal(cards['output-1'].status, 'succeeded');
  assert.equal(cards['draft-1'].status, 'idle');
  assert.equal(seen.at(-1), 40);
  assert.equal(getGenerationActivity('draft-1'), null);
});

test('a card stays failed with its own error when no result can be confirmed', async () => {
  for (const response of [
    () => Response.json({ status: 'failed', error: 'Refused.' }),
    () => Response.json({ error: 'Task not found' }, { status: 404 }),
    () => Response.json({ error: 'down' }, { status: 503 }),
    () => Promise.reject(new TypeError('fetch failed')),
  ]) {
    let checks = 0;
    const cards = await resumeWithResponse(() => {
      checks += 1;
      return response();
    }, createFailedCards());

    assert.equal(checks, 1);
    assert.deepEqual(cards, createFailedCards());
  }
});

test('a recovered older attempt does not replace a newer result', async () => {
  const failed = createFailedCards();
  const newer = {
    ...failed['output-1'],
    id: 'output-2',
    status: 'succeeded',
    error: null,
    url: '/newer.mp4',
    sourceGenerationId: 'generation-2',
    generationRunId: 'run-2',
    generationSnapshot: {
      ...(failed['output-1'] as CanvasOutputCard).generationSnapshot,
      capturedAt: '2026-12-29T01:00:00.000Z',
    },
  } as CanvasOutputCard;
  const cards = await resumeWithResponse(succeeded, {
    ...failed,
    'draft-1': {
      ...failed['draft-1'],
      url: '/newer.mp4',
      pinnedOutputId: 'output-2',
    } as CanvasCard,
    'output-2': newer,
  });

  assert.equal(cards['output-1'].status, 'succeeded');
  assert.equal(cards['output-1'].url, SAVED_URL);
  assert.equal(cards['draft-1'].url, '/newer.mp4');
  assert.equal(cards['draft-1'].pinnedOutputId, 'output-2');
});

test('a second click while the draft is being saved submits nothing', async () => {
  const canvasCardsRef = {
    current: {
      'draft-1': { ...createCards()['draft-1'], status: 'idle' },
    } as Record<string, CanvasCard>,
  };
  let finishSaving!: () => void;
  const saving = new Promise<void>((resolve) => {
    finishSaving = resolve;
  });
  let saves = 0;
  let generate: ((draftId: string) => Promise<boolean>) | undefined;

  function Harness() {
    ({ runGenerateDraft: generate } = useBeatCanvasGenerationRuntime({
      projectId: 'project-1',
      studioT: (key) => key,
      canvasCardsRef,
      imageModels: [],
      videoModels: [],
      isCanvasReady: false,
      beforeGenerate: () => {
        saves += 1;
        return saving;
      },
      createGenerationOutput: () => null,
      updateGenerationOutput: () => {},
      removeGenerationOutput: () => {},
      completeGenerationOutput: () => null,
      setErrorMessage: () => {},
      setStatusMessage: () => {},
      updateDraftCard: () => {},
    }));
    return null;
  }
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <Harness />
    </QueryClientProvider>
  );

  const first = generate?.('draft-1');
  assert.deepEqual(getGenerationActivity('draft-1'), { progress: null });
  assert.equal(await generate?.('draft-1'), false);
  finishSaving();
  await first;

  assert.equal(saves, 1);
  assert.equal(getGenerationActivity('draft-1'), null);
});

test('the caller hears when its job was accepted, before the job is followed', async () => {
  const [model] = getWorkspaceModelsByType('ai-image');
  const canvasCardsRef = {
    current: {
      'draft-1': {
        ...createCards()['draft-1'],
        type: 'image',
        prompt: 'A paper boat',
        modelId: model.id,
        status: 'idle',
        workflowTemplateId: null,
      },
    } as Record<string, CanvasCard>,
  };
  const queryClient = new QueryClient();
  queryClient.setQueryData(effectMetadataKeys.byIds([model.id]), {
    effects: { [model.id]: { id: model.id, name: model.name } },
  });
  let generate:
    | ReturnType<typeof useBeatCanvasGenerationRuntime>['runGenerateDraft']
    | undefined;

  function Harness() {
    ({ runGenerateDraft: generate } = useBeatCanvasGenerationRuntime({
      projectId: 'project-1',
      studioT: (key) => key,
      canvasCardsRef,
      imageModels: [model],
      videoModels: [],
      createGenerationOutput: () => 'output-1',
      updateGenerationOutput: () => {},
      removeGenerationOutput: () => {},
      completeGenerationOutput: () => 'output-1',
      setErrorMessage: () => {},
      setStatusMessage: () => {},
      updateDraftCard: () => {},
    }));
    return null;
  }
  renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>
  );

  const calls: string[] = [];
  const responses: Record<string, () => Response> = {
    '/api/effects/precheck': () =>
      Response.json({ uploadIntentToken: 'intent-1' }),
    '/api/effects/generate': () =>
      Response.json({ status: 'processing', wmTaskId: 'generation-1' }),
    '/api/effects/status': succeeded,
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const [path] = String(input).split('?');
    calls.push(path);
    return responses[path]?.() ?? assert.fail(`Unexpected request: ${path}`);
  };
  try {
    const completed = await generate?.('draft-1', {
      suppressSuccessToast: true,
      onSubmitted: () => calls.push('submitted'),
    });

    assert.equal(completed, true);
    assert.deepEqual(calls, [
      '/api/effects/precheck',
      '/api/effects/generate',
      'submitted',
      '/api/effects/status',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

/** A Canvas with real card updates, and a server answering one route each. */
const renderRuntime = ({
  cards,
  routes,
  beforeGenerate,
}: {
  cards: Record<string, CanvasCard>;
  routes: Record<string, (url: URL) => Response | Promise<Response>>;
  beforeGenerate?: () => Promise<void>;
}) => {
  const [model] = getWorkspaceModelsByType('ai-image');
  const canvasCardsRef = { current: cards };
  const patchCard = (id: string, patch: object) => {
    canvasCardsRef.current = {
      ...canvasCardsRef.current,
      [id]: { ...canvasCardsRef.current[id], ...patch } as CanvasCard,
    };
  };
  const queryClient = new QueryClient();
  queryClient.setQueryData(effectMetadataKeys.byIds([model.id]), {
    effects: { [model.id]: { id: model.id, name: model.name } },
  });
  let runtime!: ReturnType<typeof useBeatCanvasGenerationRuntime>;

  function Harness() {
    runtime = useBeatCanvasGenerationRuntime({
      projectId: 'project-1',
      studioT: (key) => key,
      canvasCardsRef,
      imageModels: [model],
      videoModels: [],
      beforeGenerate,
      createGenerationOutput: () => {
        patchCard('output-1', createCards()['output-1']);
        patchCard('output-1', { sourceGenerationId: null, status: 'pending' });
        return 'output-1';
      },
      updateGenerationOutput: patchCard,
      removeGenerationOutput: () => {},
      completeGenerationOutput: ({ outputCardId, url }) => {
        patchCard(outputCardId, { status: 'succeeded', error: null, url });
        return outputCardId;
      },
      setErrorMessage: () => {},
      setStatusMessage: () => {},
      updateDraftCard: patchCard,
    });
    return null;
  }
  renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>
  );

  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), 'http://localhost');
    requests.push(url.pathname);
    const route = routes[url.pathname];
    assert.ok(route, `Unexpected request: ${url.pathname}`);
    return route(url);
  };
  return {
    runtime,
    requests,
    model,
    card: (id: string) => canvasCardsRef.current[id],
    settle: () => new Promise<void>((resolve) => setTimeout(resolve, 100)),
    close: () => {
      globalThis.fetch = originalFetch;
    },
  };
};

/** A node left spinning: the Canvas closed before the job id was saved. */
const createStuckCards = () => {
  const cards = createCards();
  return {
    'draft-1': { ...cards['draft-1'], status: 'pending' },
    'output-1': {
      ...cards['output-1'],
      status: 'pending',
      sourceGenerationId: null,
    },
  } as Record<string, CanvasCard>;
};

const createIdleCards = () => {
  const [model] = getWorkspaceModelsByType('ai-image');
  return {
    'draft-1': {
      ...createCards()['draft-1'],
      type: 'image',
      prompt: 'A paper boat',
      modelId: model.id,
      status: 'idle',
      workflowTemplateId: null,
    },
  } as Record<string, CanvasCard>;
};

const cancelled = () =>
  Response.json({ status: 'failed', error: 'The job was cancelled.' });

test('a stuck node gets the job it paid for back, without sending anything', async () => {
  const canvas = renderRuntime({
    cards: createStuckCards(),
    routes: {
      '/api/effects/job': (url) => {
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          projectId: 'project-1',
          sourceCardId: 'draft-1',
          since: '2026-12-29T00:00:00.000Z',
        });
        return Response.json({ job: { wmTaskId: 'generation-9' } });
      },
      '/api/effects/status': succeeded,
    },
  });
  try {
    canvas.runtime.resumeInFlightGenerations();
    canvas.runtime.resumeInFlightGenerations();
    await canvas.settle();

    assert.deepEqual(canvas.requests, ['/api/effects/job', '/api/effects/status']);
    const take = canvas.card('output-1') as CanvasOutputCard;
    assert.equal(take.sourceGenerationId, 'generation-9');
    assert.equal(take.status, 'succeeded');
    assert.equal(take.url, SAVED_URL);
    assert.equal(canvas.card('draft-1').status, 'idle');
  } finally {
    canvas.close();
  }
});

test('cancelling a stuck node without a recorded job only closes it here', async () => {
  const canvas = renderRuntime({
    cards: createStuckCards(),
    routes: { '/api/effects/job': () => Response.json({ job: null }) },
  });
  try {
    canvas.runtime.resumeInFlightGenerations();
    await canvas.settle();
    assert.equal(canvas.card('output-1').status, 'pending');

    await canvas.runtime.cancelGeneration('draft-1');

    assert.equal(canvas.card('output-1').status, 'failed');
    assert.equal(
      (canvas.card('output-1') as CanvasOutputCard).error,
      'messages.generationCancelledNoJob'
    );
    assert.equal(canvas.card('draft-1').status, 'idle');
  } finally {
    canvas.close();
  }
});

test('cancelling a job nothing follows stops it and closes its node', async () => {
  const canvas = renderRuntime({
    cards: createCards(),
    routes: { '/api/effects/cancel': cancelled },
  });
  try {
    await canvas.runtime.cancelGeneration('draft-1');

    assert.deepEqual(canvas.requests, ['/api/effects/cancel']);
    assert.equal(canvas.card('output-1').status, 'failed');
    assert.equal(canvas.card('draft-1').status, 'idle');
  } finally {
    canvas.close();
  }
});

test('a refused cancel leaves the node running', async () => {
  const canvas = renderRuntime({
    cards: createCards(),
    routes: {
      '/api/effects/cancel': () =>
        Response.json({ error: 'Genway had an internal error.' }, { status: 502 }),
    },
  });
  try {
    await canvas.runtime.cancelGeneration('draft-1');

    assert.equal(canvas.card('output-1').status, 'processing');
    assert.equal(canvas.card('draft-1').status, 'processing');
  } finally {
    canvas.close();
  }
});

test('cancel before the request is sent sends nothing', async () => {
  let finishSaving!: () => void;
  const saving = new Promise<void>((resolve) => {
    finishSaving = resolve;
  });
  const canvas = renderRuntime({
    cards: createIdleCards(),
    routes: {},
    beforeGenerate: () => saving,
  });
  try {
    const run = canvas.runtime.runGenerateDraft('draft-1');
    await canvas.runtime.cancelGeneration('draft-1');
    finishSaving();

    assert.equal(await run, false);
    assert.deepEqual(canvas.requests, []);
    assert.equal(canvas.card('draft-1').status, 'idle');
  } finally {
    canvas.close();
  }
});

test('cancel while the request is in flight stops the job once its id arrives', async () => {
  let answer!: (response: Response) => void;
  let sent!: () => void;
  const requestSent = new Promise<void>((resolve) => {
    sent = resolve;
  });
  let status = 'processing';
  const canvas = renderRuntime({
    cards: createIdleCards(),
    routes: {
      '/api/effects/precheck': () =>
        Response.json({ uploadIntentToken: 'intent-1' }),
      '/api/effects/generate': () => {
        sent();
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      },
      '/api/effects/cancel': () => {
        status = 'failed';
        return cancelled();
      },
      '/api/effects/status': () =>
        Response.json({ status, error: 'The job was cancelled.' }),
    },
  });
  try {
    const run = canvas.runtime.runGenerateDraft('draft-1');
    await requestSent;
    await canvas.runtime.cancelGeneration('draft-1');
    assert.ok(!canvas.requests.includes('/api/effects/cancel'));
    answer(Response.json({ status: 'processing', wmTaskId: 'generation-1' }));

    assert.equal(await run, false);
    assert.equal(
      canvas.requests.filter((path) => path === '/api/effects/cancel').length,
      1
    );
    assert.equal(canvas.card('output-1').status, 'failed');
    assert.equal(canvas.card('draft-1').status, 'idle');
  } finally {
    canvas.close();
  }
});

test('a refusal that follows a cancel is reported as cancelled', async () => {
  for (const isCancelled of [false, true]) {
    let answer!: (response: Response) => void;
    let sent!: () => void;
    const requestSent = new Promise<void>((resolve) => {
      sent = resolve;
    });
    const canvas = renderRuntime({
      cards: createIdleCards(),
      routes: {
        '/api/effects/precheck': () =>
          Response.json({ uploadIntentToken: 'intent-1' }),
        '/api/effects/generate': () => {
          sent();
          return new Promise<Response>((resolve) => {
            answer = resolve;
          });
        },
      },
    });
    const refusals: Array<{ isCancelled: boolean }> = [];
    try {
      const run = canvas.runtime.runGenerateDraft('draft-1', {
        onAtCapacity: (refusal) => refusals.push(refusal),
      });
      await requestSent;
      if (isCancelled) await canvas.runtime.cancelGeneration('draft-1');
      answer(
        Response.json({
          status: 'failed',
          refusal: 'at_capacity',
          error: 'Too many Genway jobs are already running.',
        })
      );

      assert.equal(await run, false);
      assert.deepEqual(refusals, [{ isCancelled }]);
      assert.equal(canvas.card('draft-1').status, 'idle');
    } finally {
      canvas.close();
    }
  }
});
