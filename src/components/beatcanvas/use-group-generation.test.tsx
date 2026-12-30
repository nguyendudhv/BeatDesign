import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from 'sonner';

import type { CanvasCard } from '@/core/beatcanvas/canvas-types';
import { UNCONFIRMED_SUBMIT_MESSAGE } from '@/core/effects/unconfirmed-submit';
import type { CanvasOrganization } from '@/core/organization/canvas-organization';
import { overwriteGetLocale } from '@/paraglide/runtime.js';

import {
  beginGenerationActivity,
  clearGenerationActivities,
} from './generation-activity-store';
import {
  useGroupGeneration,
  type ServerGenerationQueue,
} from './use-group-generation';

const globals = globalThis as Record<string, unknown>;

// The hook draws nothing, so React only needs an object to attach its root to
// and the one browser class it looks at while committing.
const browserWindow = { HTMLIFrameElement: class {} };
before(() => {
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  globals.window = browserWindow;
  overwriteGetLocale(() => 'en');
});
after(() => {
  delete globals.window;
  delete globals.IS_REACT_ACT_ENVIRONMENT;
});
afterEach(clearGenerationActivities);

const createContainer = () => {
  const node = {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    textContent: '',
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const ownerDocument = {
    ...node,
    nodeType: 9,
    activeElement: null,
    defaultView: browserWindow,
  };
  return { ...node, ownerDocument } as unknown as HTMLElement;
};

const createCard = (id: string, patch: object = {}) =>
  ({
    id,
    kind: 'generation',
    type: 'image',
    name: id,
    prompt: `Prompt of ${id}`,
    url: null,
    status: 'idle',
    referenceCardIds: [],
    ...patch,
  }) as unknown as CanvasCard;

type Submission = {
  cardId: string;
  options: { suppressSuccessToast: boolean; suppressResultFocus: boolean };
  accept: () => void;
  finish: (succeeded: boolean) => void;
  /** The provider has no free slot. */
  refuse: (isCancelled: boolean) => void;
};

/** Longer than the pause the gate keeps between two submits. */
const waitForNextTurn = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 650));
  });

const mountGroup = async (
  cards: CanvasCard[],
  blockersByCard: Record<string, string[]> = {},
  serverQueue?: ServerGenerationQueue
) => {
  const canvasCardsRef = {
    current: Object.fromEntries(cards.map((card) => [card.id, card])),
  };
  const patchCard = (id: string, patch: object) => {
    canvasCardsRef.current = {
      ...canvasCardsRef.current,
      [id]: { ...canvasCardsRef.current[id], ...patch } as CanvasCard,
    };
  };
  const organization = {
    groups: {
      'group-1': {
        id: 'group-1',
        name: 'Opening',
        memberCardIds: cards.map(({ id }) => id),
      },
    },
  } as unknown as CanvasOrganization;
  const submissions: Submission[] = [];
  const runGenerateDraft = (
    cardId: string,
    hooks?: Submission['options'] & {
      onSubmitted: () => void;
      canSubmit: () => boolean;
      onAtCapacity: (refusal: { isCancelled: boolean }) => void;
    }
  ) => {
    assert.ok(hooks);
    const { onSubmitted, canSubmit: _canSubmit, onAtCapacity, ...options } =
      hooks;
    const activity = beginGenerationActivity(cardId);
    return new Promise<boolean>((resolve) => {
      submissions.push({
        cardId,
        options,
        accept: onSubmitted,
        finish: (succeeded) => {
          if (succeeded) patchCard(cardId, { url: `/${cardId}.png` });
          activity.end();
          resolve(succeeded);
        },
        refuse: (isCancelled) => {
          onAtCapacity({ isCancelled });
          activity.end();
          resolve(false);
        },
      });
    });
  };

  let hook!: ReturnType<typeof useGroupGeneration>;
  function Harness() {
    hook = useGroupGeneration({
      canvasCardsRef,
      organization,
      blockersByCard,
      runGenerateDraft,
      serverQueue,
    });
    return null;
  }
  const root = createRoot(createContainer());
  await act(async () => root.render(<Harness />));

  return {
    submissions,
    submittedIds: () => submissions.map(({ cardId }) => cardId),
    patchCard,
    dialog: () => hook.dialogProps,
    queuedIds: () => [...hook.groupGeneration.queuedCardIds],
    tabWaitingCount: () => hook.tabWaitingCount,
    stopGroup: () =>
      act(async () => hook.groupGeneration.onStopGroup('group-1')),
    clickGroup: () =>
      act(async () => hook.groupGeneration.onGenerateGroup('group-1')),
    clickNode: (cardId: string) =>
      act(async () => hook.onGenerateNode(cardId)),
    removeQueued: (cardId: string) =>
      act(async () => {
        hook.removeQueued(cardId);
      }),
    confirm: () => act(async () => hook.dialogProps.onConfirm()),
    cancel: () => act(async () => hook.dialogProps.onCancel()),
    /** The provider takes the job. */
    accept: (index: number) => act(async () => submissions[index].accept()),
    finish: (index: number, succeeded: boolean) =>
      act(async () => submissions[index].finish(succeeded)),
    refuse: (index: number, { isCancelled = false } = {}) =>
      act(async () => submissions[index].refuse(isCancelled)),
    /** Two clicks that both come before React renders again. */
    confirmTwice: () =>
      act(async () => {
        const { onConfirm } = hook.dialogProps;
        onConfirm();
        onConfirm();
      }),
    unmount: () => act(async () => root.unmount()),
  };
};

const lastToast = () => {
  const latest = toast.getHistory().at(-1);
  assert.ok(latest && 'title' in latest);
  return { title: latest.title, description: latest.description };
};

test('the dialog counts what will be submitted and why the rest is skipped', async () => {
  const group = await mountGroup(
    [
      createCard('new'),
      createCard('done', { url: '/done.png' }),
      createCard('running', { status: 'processing' }),
      createCard('unsure'),
      createCard('model-off'),
      createCard('no-prompt', { prompt: ' ' }),
      createCard('uses-outside', { referenceCardIds: ['outside'] }),
      createCard('note', { kind: 'text', type: 'text' }),
    ],
    { 'model-off': ['This model is off.'] }
  );
  group.patchCard('outside', createCard('outside'));
  group.patchCard(
    'unsure-attempt',
    createCard('unsure-attempt', {
      kind: 'output',
      sourceConfigCardId: 'unsure',
      generationSnapshot: { capturedAt: '2026-12-29T00:00:00.000Z' },
      status: 'failed',
      error: UNCONFIRMED_SUBMIT_MESSAGE,
    })
  );

  await group.clickGroup();

  assert.equal(group.dialog().open, true);
  assert.equal(group.dialog().groupName, 'Opening');
  assert.equal(group.dialog().submitCount, 1);
  assert.equal(group.dialog().skippedCount, 6);
  assert.deepEqual(group.dialog().skipReasons, [
    '1 already generated',
    '1 still generating',
    '1 may already be running and charged: check console.genway.io, then generate each one on its own',
    '2 not ready: check the prompt, model and required inputs',
    '1 with a reference node that has no result yet',
  ]);
  assert.deepEqual(group.submittedIds(), []);
  await group.unmount();
});

test('nothing is submitted without a confirmation', async () => {
  const group = await mountGroup([createCard('a')]);

  await group.clickGroup();
  await group.cancel();
  await group.confirm();

  assert.equal(group.dialog().open, false);
  assert.deepEqual(group.submittedIds(), []);
  assert.deepEqual(group.queuedIds(), []);
  await group.unmount();
});

test('a group with nothing to generate explains it instead of asking', async () => {
  const group = await mountGroup([createCard('a', { url: '/a.png' })]);

  await group.clickGroup();

  assert.equal(group.dialog().open, false);
  assert.deepEqual(lastToast(), {
    title: 'Nothing to generate in this group',
    description: '1 already generated',
  });
  await group.unmount();
});

test('a double click or a second run never submits a node twice', async () => {
  const group = await mountGroup([createCard('a'), createCard('b')]);

  await group.clickGroup();
  await group.confirmTwice();
  assert.deepEqual(group.submittedIds(), ['a']);
  assert.deepEqual(group.queuedIds(), ['b']);

  // `a` is being submitted and `b` waits for its turn.
  await group.clickGroup();
  assert.equal(group.dialog().open, false);
  await group.confirm();

  await group.accept(0);
  await waitForNextTurn();
  assert.deepEqual(group.submittedIds(), ['a', 'b']);
  assert.deepEqual(group.queuedIds(), []);
  await group.accept(1);
  assert.deepEqual(group.queuedIds(), []);

  // Both jobs run now.
  await group.clickGroup();
  await group.confirm();
  await waitForNextTurn();
  assert.deepEqual(group.submittedIds(), ['a', 'b']);
  assert.deepEqual(group.submissions[0].options, {
    suppressSuccessToast: true,
    suppressResultFocus: true,
  });

  await group.finish(0, true);
  await group.finish(1, false);
  assert.deepEqual(lastToast(), {
    title: 'Group generation finished',
    description: '1 generated · 1 failed',
  });

  // Only the failed node is offered again.
  await group.clickGroup();
  assert.equal(group.dialog().submitCount, 1);
  await group.unmount();
});

test('only confirmed nodes that can still run are submitted', async () => {
  const group = await mountGroup([
    createCard('a'),
    createCard('b', { prompt: '' }),
    createCard('c'),
  ]);

  await group.clickGroup();
  assert.equal(group.dialog().submitCount, 2);
  // `a` gets a result and `b` becomes ready while the dialog is open.
  group.patchCard('a', { url: '/a.png' });
  group.patchCard('b', { prompt: 'Ready now' });
  await group.confirm();
  await group.accept(0);
  await waitForNextTurn();

  assert.deepEqual(group.submittedIds(), ['c']);
  await group.finish(0, true);
  await group.unmount();
});

test('a queued node that the user generates alone is not submitted again', async () => {
  const group = await mountGroup([createCard('a'), createCard('b')]);

  await group.clickGroup();
  await group.confirm();
  const single = beginGenerationActivity('b');
  await group.accept(0);
  await waitForNextTurn();

  assert.deepEqual(group.submittedIds(), ['a']);
  assert.deepEqual(group.queuedIds(), []);
  single.end();
  await group.finish(0, true);
  assert.equal(lastToast().description, '1 generated · 1 not submitted');
  await group.unmount();
});

test('a node waits for the result of the node it uses', async () => {
  const group = await mountGroup([
    createCard('video', { type: 'video', referenceCardIds: ['still'] }),
    createCard('still'),
  ]);

  await group.clickGroup();
  assert.equal(group.dialog().submitCount, 2);
  await group.confirm();
  await group.accept(0);
  await waitForNextTurn();
  assert.deepEqual(group.submittedIds(), ['still']);
  assert.deepEqual(group.queuedIds(), ['video']);

  await group.finish(0, true);
  await waitForNextTurn();
  assert.deepEqual(group.submittedIds(), ['still', 'video']);
  await group.finish(1, true);
  await group.unmount();
});

test('leaving Canvas stops the nodes that are not submitted yet', async () => {
  const group = await mountGroup([createCard('a'), createCard('b')]);
  const toastsBefore = toast.getHistory().length;

  await group.clickGroup();
  await group.confirm();
  await group.unmount();
  await group.accept(0);
  await waitForNextTurn();
  await group.finish(0, true);

  assert.deepEqual(group.submittedIds(), ['a']);
  assert.equal(toast.getHistory().length, toastsBefore);
});

test('a queued node that is edited after the confirmation is not submitted', async () => {
  const video = { type: 'video', modelId: 'seedance-2', duration: '5s' };
  const edits: Record<string, () => { id: string; patch: object }> = {
    prompt: () => ({ id: 'b', patch: { prompt: 'Half a sen' } }),
    model: () => ({ id: 'b', patch: { modelId: 'veo-3.1' } }),
    type: () => ({ id: 'b', patch: { type: 'image' } }),
    duration: () => ({ id: 'b', patch: { duration: '10s' } }),
    references: () => ({ id: 'b', patch: { referenceCardIds: ['script'] } }),
    'referenced text': () => ({ id: 'script', patch: { textContent: 'Act 2' } }),
  };

  for (const [name, edit] of Object.entries(edits)) {
    // Both videos, so `a` goes first and `b` waits.
    const group = await mountGroup([
      createCard('a', { type: 'video' }),
      createCard('b', { ...video, referenceCardIds: ['script', 'photo'] }),
    ]);
    group.patchCard(
      'script',
      createCard('script', {
        kind: 'text',
        type: 'text',
        textRole: 'script',
        textContent: 'Act 1',
      })
    );
    group.patchCard('photo', createCard('photo', { kind: 'asset', url: '/p.png' }));
    await group.clickGroup();
    await group.confirm();
    assert.deepEqual(group.queuedIds(), ['b'], name);

    const { id, patch } = edit();
    group.patchCard(id, patch);
    await group.accept(0);
    await group.finish(0, true);
    await waitForNextTurn();

    assert.deepEqual(group.submittedIds(), ['a'], name);
    assert.deepEqual(group.queuedIds(), [], name);
    assert.equal(lastToast().description, '1 generated · 1 not submitted', name);
    await group.unmount();
  }
});

const chain = () => [
  createCard('one', { type: 'video' }),
  createCard('two', { type: 'video', referenceCardIds: ['one'] }),
  createCard('three', { type: 'video', referenceCardIds: ['two'] }),
];

test('generating a node first runs, in order, the nodes it waits for', async () => {
  const group = await mountGroup(chain());

  await group.clickNode('three');
  assert.equal(group.dialog().open, true);
  assert.deepEqual(group.dialog().steps, ['one', 'two', 'three']);
  assert.deepEqual(group.submittedIds(), []);

  await group.confirm();
  assert.deepEqual(group.submittedIds(), ['one']);
  await group.accept(0);
  await waitForNextTurn();
  // Accepted is not enough: the next node needs the result.
  assert.deepEqual(group.submittedIds(), ['one']);
  await group.finish(0, true);
  await waitForNextTurn();
  assert.deepEqual(group.submittedIds(), ['one', 'two']);
  await group.accept(1);
  await group.finish(1, true);
  await waitForNextTurn();
  assert.deepEqual(group.submittedIds(), ['one', 'two', 'three']);
  await group.accept(2);
  await group.finish(2, true);
  await group.unmount();
});

test('a node that waits for nothing is generated without asking', async () => {
  const group = await mountGroup(chain());

  await group.clickNode('one');

  assert.equal(group.dialog().open, false);
  assert.deepEqual(group.submittedIds(), ['one']);
  assert.deepEqual(group.submissions[0].options, {
    suppressSuccessToast: false,
    suppressResultFocus: false,
  });
  await group.accept(0);
  await group.finish(0, true);
  await group.unmount();
});

test('a chain that cannot reach the node says why and submits nothing', async () => {
  const group = await mountGroup(chain(), { two: ['This model is off.'] });

  await group.clickNode('three');
  assert.equal(group.dialog().open, false);
  // The node that stands in the way is named.
  assert.match(String(lastToast().title), /two/);
  assert.match(String(lastToast().description), /not ready/);
  assert.deepEqual(group.submittedIds(), []);
  await group.unmount();
});

const stillAndClip = () => [
  createCard('still'),
  createCard('clip', { type: 'video', referenceCardIds: ['still'] }),
];

test('a video asked for while its picture is generating follows it', async () => {
  const group = await mountGroup(stillAndClip());

  await group.clickNode('still');
  await group.accept(0);
  await group.clickNode('clip');

  // No question: only the node that was clicked is new.
  assert.equal(group.dialog().open, false);
  assert.deepEqual(group.submittedIds(), ['still']);
  assert.deepEqual(group.queuedIds(), ['clip']);

  await group.finish(0, true);
  await waitForNextTurn();
  assert.deepEqual(group.submittedIds(), ['still', 'clip']);
  await group.accept(1);
  await group.finish(1, true);
  await group.unmount();
});

test('a picture that is already running elsewhere is waited for', async () => {
  const group = await mountGroup(stillAndClip());
  const running = beginGenerationActivity('still');

  await group.clickGroup();
  assert.equal(group.dialog().submitCount, 1);
  assert.deepEqual(group.dialog().skipReasons, ['1 still generating']);
  await group.confirm();
  assert.deepEqual(group.submittedIds(), []);
  assert.deepEqual(group.queuedIds(), ['clip']);

  group.patchCard('still', { url: '/still.png' });
  await act(async () => running.end());
  assert.deepEqual(group.submittedIds(), ['clip']);
  await group.accept(0);
  await group.finish(0, true);
  await group.unmount();
});

test('a waiting video is not sent when its picture fails', async () => {
  const group = await mountGroup(stillAndClip());

  await group.clickNode('still');
  await group.accept(0);
  await group.clickNode('clip');
  await group.finish(0, false);
  await waitForNextTurn();

  assert.deepEqual(group.submittedIds(), ['still']);
  assert.deepEqual(group.queuedIds(), []);
  assert.deepEqual(lastToast(), {
    title: '“clip” was not sent',
    description: 'A node it uses has no new result.',
  });
  await group.unmount();
});

test('a node taken out of the queue is not sent', async () => {
  const group = await mountGroup(stillAndClip());

  await group.clickNode('still');
  await group.accept(0);
  await group.clickNode('clip');
  await group.removeQueued('clip');
  const toastsBefore = toast.getHistory().length;
  await group.finish(0, true);
  await waitForNextTurn();

  assert.deepEqual(group.submittedIds(), ['still']);
  assert.deepEqual(group.queuedIds(), []);
  assert.equal(toast.getHistory().length, toastsBefore);
  await group.unmount();
});

test('a node the provider has no slot for goes back to the queue', async () => {
  const group = await mountGroup([createCard('a')]);
  const toastsBefore = toast.getHistory().length;

  await group.clickNode('a');
  await group.refuse(0);

  assert.deepEqual(group.queuedIds(), ['a']);
  assert.equal(toast.getHistory().length, toastsBefore);
  // Clicking it again does not add a second job.
  await group.clickNode('a');
  assert.equal(lastToast().title, '“a” is already in the queue');
  await group.unmount();
});

test('a node cancelled while the provider was refusing it is not sent again', async () => {
  const group = await mountGroup([createCard('a')]);

  await group.clickNode('a');
  await group.refuse(0, { isCancelled: true });

  assert.deepEqual(group.queuedIds(), []);
  assert.deepEqual(group.submittedIds(), ['a']);
  await group.unmount();
});

const fakeServerQueue = (waitingIds: string[] = []) => {
  const added: Array<{ cardIds: string[]; requestedCardId?: string }> = [];
  const removed: string[][] = [];
  const queue: ServerGenerationQueue = {
    states: new Map(waitingIds.map((id) => [id, 'slot' as const])),
    add: async (cardIds, requestedCardId) => {
      added.push({ cardIds, requestedCardId });
      return cardIds;
    },
    remove: async (cardIds) => {
      removed.push(cardIds ?? []);
      return cardIds ?? [];
    },
  };
  return { queue, added, removed };
};

test('a confirmed group goes to the server queue, not to this tab', async () => {
  const server = fakeServerQueue();
  const group = await mountGroup(
    [createCard('a'), createCard('b', { referenceCardIds: ['a'] })],
    {},
    server.queue
  );

  await group.clickGroup();
  await group.confirm();

  assert.deepEqual(server.added, [
    { cardIds: ['a', 'b'], requestedCardId: undefined },
  ]);
  assert.deepEqual(group.submittedIds(), []);
  assert.equal(group.tabWaitingCount(), 0);
  assert.equal(lastToast().title, 'Queued: 2. You can close this Canvas.');
  await group.unmount();
});

test('nodes waiting in the server are not queued again and can be stopped', async () => {
  const server = fakeServerQueue(['a']);
  const group = await mountGroup(
    [createCard('a'), createCard('b', { referenceCardIds: ['a'] })],
    {},
    server.queue
  );

  assert.deepEqual(group.queuedIds(), ['a']);
  await group.clickNode('a');
  assert.equal(lastToast().title, '“a” is already in the queue');
  // Its input is only coming from the server, so the server waits for it.
  await group.clickNode('b');
  assert.deepEqual(server.added, [{ cardIds: ['b'], requestedCardId: 'b' }]);
  assert.deepEqual(group.submittedIds(), []);

  await group.stopGroup();
  assert.deepEqual(server.removed, [['a']]);
  await group.unmount();
});

test('what a server node waits for in this tab goes to the server with it', async () => {
  const server = fakeServerQueue();
  const busy = beginGenerationActivity('elsewhere');
  const group = await mountGroup(
    [createCard('a'), createCard('b', { referenceCardIds: ['a'] })],
    {},
    server.queue
  );

  // The provider has no slot, so the picture waits in this tab.
  await group.clickNode('a');
  await group.refuse(0);
  assert.deepEqual(group.queuedIds(), ['a']);

  await group.clickGroup();
  await group.confirm();

  assert.deepEqual(server.added, [
    { cardIds: ['b', 'a'], requestedCardId: undefined },
  ]);
  assert.equal(group.tabWaitingCount(), 0);
  busy.end();
  await group.unmount();
});
