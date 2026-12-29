import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useCallback, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from 'sonner';

import type {
  CanvasCard,
  CanvasOutputCard,
} from '@/core/beatcanvas/canvas-types';
import { buildTextCard } from '@/core/beatcanvas/text-nodes';
import { applyCanvasOperations } from '@/core/commands/canvas-commands';
import { getWorkspaceModelsByType } from '@/core/effects/workspace-models';
import type { CanvasOrganization } from '@/core/organization/canvas-organization';
import { buildProjectSnapshotDocument } from '@/core/projects/project-canvas-document';
import { normalizeProjectSnapshotDocument } from '@/core/projects/project-snapshot';
import { effectMetadataKeys } from '@/core/workspace-lib/app/workspace-query-keys';
import { overwriteGetLocale } from '@/paraglide/runtime.js';

import { clearGenerationActivities } from './generation-activity-store';
import { useBeatCanvasGenerationRuntime } from './use-beatcanvas-generation-runtime';
import { useBeatCanvasState } from './use-beatcanvas-state';
import { useGroupGeneration } from './use-group-generation';
import { useProjectSnapshotLifecycle } from './use-project-snapshot-lifecycle';

const globals = globalThis as Record<string, unknown>;
const listeners = { addEventListener() {}, removeEventListener() {} };

// Timers of the page only run when a test says so.
let timers = new Map<number, () => void>();
let nextTimerId = 1;
const addTimer = (callback: () => void) => {
  timers.set(nextTimerId, callback);
  return nextTimerId++;
};
const removeTimer = (id: number) => timers.delete(id);
const browserWindow = {
  ...listeners,
  HTMLIFrameElement: class {},
  location: { search: '' },
  setTimeout: addTimer,
  clearTimeout: removeTimer,
  setInterval: addTimer,
  clearInterval: removeTimer,
};

const originalFetch = globalThis.fetch;
before(() => {
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  globals.window = browserWindow;
  globals.document = { ...listeners, visibilityState: 'visible' };
  overwriteGetLocale(() => 'en');
});
after(() => {
  delete globals.window;
  delete globals.document;
  delete globals.IS_REACT_ACT_ENVIRONMENT;
  globalThis.fetch = originalFetch;
});
afterEach(() => {
  timers = new Map();
  clearGenerationActivities();
});

const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 5; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  });
/** Runs the autosave, the checkpoint and the check for changes made elsewhere. */
const runPageTimers = async () => {
  await act(async () => {
    for (const callback of [...timers.values()]) callback();
  });
  await settle();
};

const [model] = getWorkspaceModelsByType('ai-image');
const RESULT_URL = '/api/app/projects/project-1/assets/result';
const organization = {
  groups: { 'group-1': { id: 'group-1', name: 'G', memberCardIds: ['a'] } },
} as unknown as CanvasOrganization;

const createCard = (id: string) =>
  ({
    ...buildTextCard({ id, name: id }),
    kind: 'generation',
    type: 'image',
    prompt: `Prompt of ${id}`,
    modelId: model.id,
  }) as CanvasCard;

type Route = 'commands' | 'precheck' | 'generate' | 'status';

/** One saved project that outlives every Canvas opened on it. */
const createServer = () => {
  let revision = 1;
  let document = normalizeProjectSnapshotDocument({
    version: 4,
    cards: [createCard('a'), createCard('b')],
    frames: {},
  });
  const requests: string[] = [];
  const held = new Map<Route, Array<() => void>>();
  let accepted: object | Error = { status: 'processing', wmTaskId: 'job-1' };
  let listsJobs = false;

  const waitWhileHeld = (route: Route) =>
    new Promise<void>((resolve) => {
      const waiting = held.get(route);
      if (waiting) waiting.push(resolve);
      else resolve();
    });

  globalThis.fetch = async (input, init) => {
    const route = String(input).split('?')[0].split('/').at(-1) as string;
    requests.push(route);
    if (route === 'revision') return Response.json({ canvas: revision });
    if (route === 'snapshot') return Response.json({ version: revision, document });
    if (route === 'commands') {
      const body = JSON.parse(String(init?.body));
      await waitWhileHeld(route);
      if (body.expectedRevision !== revision) {
        return Response.json(
          { ok: false, commandId: 'c', code: 'REVISION_CONFLICT', message: 'x' },
          { status: 409 }
        );
      }
      document = applyCanvasOperations(document, body.command.operations).document;
      revision += 1;
      return Response.json({
        ok: true,
        commandId: 'c',
        revision,
        data: { canvas: document },
      });
    }
    if (route === 'precheck') {
      await waitWhileHeld(route);
      return Response.json({ uploadIntentToken: 'intent-1' });
    }
    if (route === 'generate') {
      await waitWhileHeld(route);
      if (accepted instanceof Error) throw accepted;
      return Response.json(accepted);
    }
    // The server records a job before it calls the provider.
    if (route === 'job') {
      return Response.json({
        job: listsJobs && requests.includes('generate') ? { wmTaskId: 'job-1' } : null,
      });
    }
    assert.equal(route, 'status');
    await waitWhileHeld(route);
    // A job whose submit is still open has nothing to report yet.
    if (listsJobs && held.has('generate')) {
      return Response.json({ status: 'pending' });
    }
    return Response.json({
      status: 'succeeded',
      output: { stored_result_url: RESULT_URL },
    });
  };

  return {
    hold: (route: Route) => held.set(route, []),
    release: async (route: Route) => {
      const waiting = held.get(route) ?? [];
      held.delete(route);
      await act(async () => waiting.forEach((resolve) => resolve()));
      await settle();
    },
    /** Lets a Canvas find a job by its node, as it can once it is recorded. */
    listJobs: () => {
      listsJobs = true;
    },
    answerSubmitWith: (answer: object | Error) => {
      accepted = answer;
    },
    count: (route: string) => requests.filter((item) => item === route).length,
    document: () => document,
    revision: () => revision,
    card: (id: string) => document.cards.find((card) => card.id === id),
    outputs: () => document.cards.filter((card) => card.kind === 'output'),
  };
};
type Server = ReturnType<typeof createServer>;

const createContainer = () => {
  const node = {
    ...listeners,
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    textContent: '',
  };
  return {
    ...node,
    ownerDocument: {
      ...node,
      nodeType: 9,
      activeElement: null,
      defaultView: browserWindow,
    },
  } as unknown as HTMLElement;
};

const lastToast = () => {
  const latest = toast.getHistory().at(-1);
  assert.ok(latest && 'title' in latest);
  return { title: latest.title, description: latest.description };
};

let nextOutputNumber = 1;

/** Opens Canvas on the saved project, wired up the way the workspace does it. */
const openCanvas = async (server: Server) => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(effectMetadataKeys.byIds([model.id]), {
    effects: { [model.id]: { id: model.id, name: model.name } },
  });
  const initial = { document: server.document(), revision: server.revision() };
  let canvas!: {
    state: ReturnType<typeof useBeatCanvasState>;
    runtime: ReturnType<typeof useBeatCanvasGenerationRuntime>;
    group: ReturnType<typeof useGroupGeneration>;
  };

  function Harness() {
    const state = useBeatCanvasState();
    const { canvasCardsRef, replaceCanvasCards, setCanvasCard } = state;
    const flushRef = useRef<() => Promise<void>>(async () => {});
    const runtime = useBeatCanvasGenerationRuntime({
      beforeGenerate: () => flushRef.current(),
      projectId: 'project-1',
      studioT: (key) => key,
      canvasCardsRef,
      imageModels: [model],
      videoModels: [],
      createGenerationOutput: ({ draftCard, name }) => {
        const id = `output-${nextOutputNumber++}`;
        setCanvasCard({
          ...draftCard,
          id,
          kind: 'output',
          name,
          referenceCardIds: [draftCard.id],
          status: 'pending',
          sourceConfigCardId: draftCard.id,
          generationRunId: `run-${id}`,
          generationSnapshot: {
            ...draftCard,
            capturedAt: new Date(nextOutputNumber).toISOString(),
          },
        } as CanvasOutputCard);
        return id;
      },
      updateGenerationOutput: state.updateCanvasCard,
      removeGenerationOutput: state.removeCanvasCard,
      completeGenerationOutput: ({ outputCardId, draftCard, url }) => {
        state.updateCanvasCard(outputCardId, { status: 'succeeded', url });
        setCanvasCard({
          ...draftCard,
          pinnedOutputId: outputCardId,
          url: url ?? null,
        });
        return outputCardId;
      },
      setErrorMessage: () => {},
      setStatusMessage: () => {},
      updateDraftCard: state.updateDraftCard,
    });
    const { resumeInFlightGenerations, runGenerateDraft } = runtime;
    const group = useGroupGeneration({
      canvasCardsRef,
      organization,
      blockersByCard: {},
      runGenerateDraft,
    });
    const lifecycle = useProjectSnapshotLifecycle({
      projectId: 'project-1',
      projectPath: '/canvas/project-1',
      initialProjectSnapshot: initial.document,
      initialProjectSnapshotVersion: initial.revision,
      initialPrompt: null,
      initialTaskType: 'image',
      isCanvasReady: true,
      snapshotChangeSignal: state.canvasCards,
      allowEmptyProjectSnapshot: false,
      buildProjectSnapshotDocument: useCallback(
        () =>
          buildProjectSnapshotDocument({
            cardsById: canvasCardsRef.current,
            framesById: {},
          }),
        [canvasCardsRef]
      ),
      restoreProjectSnapshot: useCallback(
        (document) => {
          replaceCanvasCards(
            Object.fromEntries(document.cards.map((card) => [card.id, card]))
          );
          resumeInFlightGenerations();
        },
        [replaceCanvasCards, resumeInFlightGenerations]
      ),
      createDraftCard: () => null,
    });
    flushRef.current = lifecycle.flush;
    canvas = { state, runtime, group };
    return null;
  }

  const root = createRoot(createContainer());
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>
    )
  );
  await settle();

  const confirmGroup = async () => {
    await act(async () =>
      canvas.group.groupGeneration.onGenerateGroup('group-1')
    );
    const { open } = canvas.group.dialogProps;
    if (open) await act(async () => canvas.group.dialogProps.onConfirm());
    await settle();
    return open;
  };
  const generateAlone = async () => {
    await act(async () => {
    void canvas.runtime.runGenerateDraft('a');
  });
    await settle();
  };
  return {
    card: (id: string) => canvas.state.canvasCardsRef.current[id],
    editPrompt: (id: string, prompt: string) =>
      act(async () => canvas.state.updateDraftCard(id, { prompt })),
    confirmGroup,
    generateAlone,
    start: async (how: 'group' | 'alone') => {
      if (how === 'alone') await generateAlone();
      else assert.equal(await confirmGroup(), true);
    },
    leave: async () => {
      await act(async () => root.unmount());
      await settle();
    },
  };
};

for (const how of ['group', 'alone'] as const) {
  test(`leaving while the node is being saved submits nothing (${how})`, async () => {
    const server = createServer();
    const first = await openCanvas(server);
    await first.editPrompt('a', 'A new prompt');
    server.hold('commands');
    await first.start(how);
    await first.leave();
    await server.release('commands');

    assert.equal(server.count('generate'), 0);
    assert.equal(server.card('a')?.prompt, 'A new prompt');
    assert.equal(server.card('a')?.status, 'idle');
    assert.deepEqual(server.outputs(), []);

    const second = await openCanvas(server);
    await second.start('group');
    assert.equal(server.count('generate'), 1);
    await second.leave();
  });

  test(`leaving before the request is sent leaves nothing running (${how})`, async () => {
    const server = createServer();
    const first = await openCanvas(server);
    server.hold('precheck');
    await first.start(how);
    // The autosave already stored the node as waiting.
    await runPageTimers();
    assert.equal(server.card('a')?.status, 'pending');
    await first.leave();
    await server.release('precheck');

    assert.equal(server.count('generate'), 0);
    assert.equal(server.card('a')?.status, 'idle');
    assert.deepEqual(
      server.outputs().map(({ status, error }) => [status, error]),
      [['failed', 'messages.generationNotSent']]
    );

    const second = await openCanvas(server);
    await second.start('group');
    assert.equal(server.count('generate'), 1);
    await second.leave();
  });

  test(`a request that was sent before leaving is resumed later (${how})`, async () => {
    const server = createServer();
    const first = await openCanvas(server);
    server.hold('generate');
    await first.start(how);
    await first.leave();
    assert.equal(server.count('generate'), 1);

    // Nothing offers the node while its request is still open.
    const second = await openCanvas(server);
    assert.equal(await second.confirmGroup(), false);
    await second.generateAlone();
    assert.equal(server.count('generate'), 1);

    // Another change was saved since, so the late save has to be merged.
    await second.editPrompt('b', 'Edited after coming back');
    await runPageTimers();
    await server.release('generate');
    assert.equal(server.card('b')?.prompt, 'Edited after coming back');
    assert.equal(server.outputs()[0].sourceGenerationId, 'job-1');

    await runPageTimers();
    assert.equal(second.card('a').url, RESULT_URL);
    assert.equal(server.count('generate'), 1);
    await second.leave();
  });
}

test('coming back while a request is open follows its job, without paying twice', async () => {
  const originalSetTimeout = globalThis.setTimeout;
  // The wait between two status checks takes no time here.
  globalThis.setTimeout = ((callback: () => void, ms?: number) =>
    originalSetTimeout(callback, ms === 5_000 ? 0 : ms)) as typeof setTimeout;
  try {
    const server = createServer();
    server.listJobs();
    const first = await openCanvas(server);
    server.hold('generate');
    await first.start('alone');
    await first.leave();

    const second = await openCanvas(server);
    await settle();
    await second.generateAlone();
    assert.equal(server.count('generate'), 1);

    await server.release('generate');
    await runPageTimers();
    await settle();

    assert.equal(second.card('a').url, RESULT_URL);
    assert.equal(server.card('a')?.url, RESULT_URL);
    assert.equal(server.outputs()[0].sourceGenerationId, 'job-1');
    assert.equal(server.count('generate'), 1);
    await second.leave();
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});

test('leaving before the autosave runs still saves the job', async () => {
  const running = createServer();
  running.hold('status');
  const first = await openCanvas(running);
  await first.start('group');
  await first.leave();
  assert.equal(running.outputs()[0].status, 'processing');
  assert.equal(running.outputs()[0].sourceGenerationId, 'job-1');

  const finished = createServer();
  const second = await openCanvas(finished);
  await second.start('group');
  assert.equal(second.card('a').url, RESULT_URL);
  await second.leave();
  assert.equal(finished.card('a')?.url, RESULT_URL);
});

test('a request that is refused after leaving frees the node', async () => {
  const server = createServer();
  server.answerSubmitWith({ status: 'failed', error: 'Refused.' });
  const first = await openCanvas(server);
  server.hold('generate');
  await first.start('group');
  await first.leave();
  await server.release('generate');

  assert.equal(server.card('a')?.status, 'idle');
  assert.equal(server.outputs()[0].status, 'failed');
  assert.match(server.outputs()[0].error ?? '', /Refused\./);

  server.answerSubmitWith({ status: 'processing', wmTaskId: 'job-2' });
  const second = await openCanvas(server);
  await second.start('group');
  assert.equal(server.count('generate'), 2);
  await second.leave();
});

test('an edit made while the confirmed node is being saved stops its submit', async () => {
  const server = createServer();
  const canvas = await openCanvas(server);
  await canvas.editPrompt('b', 'Something to save');
  server.hold('commands');
  await canvas.start('group');
  await canvas.editPrompt('a', 'Half a sen');
  await server.release('commands');

  assert.equal(server.count('precheck'), 0);
  assert.equal(canvas.card('a').status, 'idle');
  assert.deepEqual(lastToast(), {
    title: 'Group generation finished',
    description: '1 not submitted',
  });
  await canvas.leave();
});

test('an edit made during the check of the confirmed node stops its submit', async () => {
  const server = createServer();
  const canvas = await openCanvas(server);
  server.hold('precheck');
  await canvas.start('group');
  await canvas.editPrompt('a', 'Half a sen');
  await server.release('precheck');

  assert.equal(server.count('generate'), 0);
  assert.equal(canvas.card('a').status, 'idle');
  assert.equal(lastToast().description, '1 not submitted');

  // The edited node is an ordinary node again.
  await canvas.generateAlone();
  assert.equal(server.count('generate'), 1);
  await canvas.leave();
});

test('a submit that loses its connection is not sent again by the group', async () => {
  const server = createServer();
  // A reload aborts the request, but the server has it and creates the job.
  server.answerSubmitWith(new TypeError('Failed to fetch'));
  const first = await openCanvas(server);
  await first.start('group');
  await runPageTimers();
  assert.equal(server.count('generate'), 1);
  assert.equal(server.outputs()[0].status, 'failed');

  const second = await openCanvas(server);
  assert.equal(await second.confirmGroup(), false);
  assert.equal(server.count('generate'), 1);
  assert.match(String(lastToast().description), /check console\.genway\.io/);

  // The user can still decide to generate this one node again.
  server.answerSubmitWith({ status: 'processing', wmTaskId: 'job-2' });
  await second.generateAlone();
  assert.equal(server.count('generate'), 2);
  await second.leave();
  await first.leave();
});
