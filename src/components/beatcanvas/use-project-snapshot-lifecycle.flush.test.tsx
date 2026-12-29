import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { act } from 'react';
import { createRoot } from 'react-dom/client';

import type { CanvasCard } from '@/core/beatcanvas/canvas-types';
import { buildTextCard } from '@/core/beatcanvas/text-nodes';
import { applyCanvasOperations } from '@/core/commands/canvas-commands';
import {
  normalizeProjectSnapshotDocument,
  type ProjectSnapshotDocument,
} from '@/core/projects/project-snapshot';

import { useProjectSnapshotLifecycle } from './use-project-snapshot-lifecycle';

const globals = globalThis as Record<string, unknown>;
const listeners = { addEventListener() {}, removeEventListener() {} };
const browserWindow = {
  ...listeners,
  HTMLIFrameElement: class {},
  location: { search: '' },
  setTimeout: () => 0,
  clearTimeout() {},
  setInterval: () => 0,
  clearInterval() {},
};

const originalFetch = globalThis.fetch;
before(() => {
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  globals.window = browserWindow;
  globals.document = { ...listeners, visibilityState: 'hidden' };
});
after(() => {
  delete globals.window;
  delete globals.document;
  delete globals.IS_REACT_ACT_ENVIRONMENT;
  globalThis.fetch = originalFetch;
});

/** Renders the hook and hands back what a test needs from it. */
const renderLifecycle = async (props: {
  initial: ProjectSnapshotDocument;
  version: () => number;
  read: () => ProjectSnapshotDocument;
}) => {
  let flush!: () => Promise<void>;
  function Harness() {
    ({ flush } = useProjectSnapshotLifecycle({
      projectId: 'project-1',
      projectPath: '/canvas/project-1',
      initialProjectSnapshot: props.initial,
      initialProjectSnapshotVersion: props.version(),
      initialPrompt: null,
      initialTaskType: 'image',
      isCanvasReady: true,
      snapshotChangeSignal: null,
      allowEmptyProjectSnapshot: false,
      buildProjectSnapshotDocument: () =>
        normalizeProjectSnapshotDocument(props.read()),
      restoreProjectSnapshot: () => {},
      createDraftCard: () => null,
    }));
    return null;
  }
  const node = {
    ...listeners,
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    textContent: '',
  };
  const root = createRoot({
    ...node,
    ownerDocument: {
      ...node,
      nodeType: 9,
      activeElement: null,
      defaultView: browserWindow,
    },
  } as unknown as HTMLElement);
  await act(async () => root.render(<Harness />));
  return {
    flush: () => flush(),
    unmount: () => act(async () => root.unmount()),
  };
};

/** Saves a Canvas on which `change` runs during every save request. */
const flushWhile = async (
  change: (document: ProjectSnapshotDocument) => ProjectSnapshotDocument
) => {
  let current = normalizeProjectSnapshotDocument({
    version: 4,
    cards: [{ ...buildTextCard({ id: 'note', name: 'Note' }) }],
    frames: { note: { x: 0, y: 0, w: 320, h: 180 } },
    camera: { x: 0, y: 0, z: 1 },
  });
  const initial = current;
  let saved = current;
  let revision = 1;
  current = {
    ...current,
    cards: [{ ...current.cards[0], textContent: 'Draft' } as CanvasCard],
  };
  globalThis.fetch = async (_input, init) => {
    const { command } = JSON.parse(String(init?.body));
    saved = applyCanvasOperations(saved, command.operations).document;
    current = change(current);
    revision += 1;
    return Response.json({
      ok: true,
      commandId: 'command',
      revision,
      data: { canvas: saved },
    });
  };

  const view = await renderLifecycle({
    initial,
    version: () => revision,
    read: () => current,
  });
  try {
    await view.flush();
  } finally {
    await view.unmount();
  }
  return { saved, current, saves: revision - 1 };
};

test('moving the camera while the Canvas is being saved does not fail the save', async () => {
  const { saved, saves } = await flushWhile((document) => ({
    ...document,
    camera: { x: (document.camera?.x ?? 0) + 10, y: 0, z: 1 },
  }));

  assert.equal(saved.cards[0].textContent, 'Draft');
  assert.equal(saves, 1);
});

test('a card that keeps moving while the Canvas is being saved still fails the save', async () => {
  await assert.rejects(
    flushWhile((document) => ({
      ...document,
      frames: { note: { ...document.frames.note, x: document.frames.note.x + 1 } },
    })),
    /Canvas kept changing while saving/
  );
});

test('an edit made while the Canvas is being saved is saved as well', async () => {
  let edits = 0;
  const { saved, saves } = await flushWhile((document) => {
    edits += 1;
    if (edits > 1) return document;
    return {
      ...document,
      cards: [{ ...document.cards[0], textContent: 'Final' } as CanvasCard],
      camera: { x: 40, y: 0, z: 1 },
    };
  });

  assert.equal(saved.cards[0].textContent, 'Final');
  assert.deepEqual(saved.camera, { x: 40, y: 0, z: 1 });
  assert.equal(saves, 2);
});

test('saving goes on after the tab was hidden with an unsaved change', async () => {
  const withText = (document: ProjectSnapshotDocument, textContent: string) => ({
    ...document,
    cards: [{ ...document.cards[0], textContent } as CanvasCard],
  });
  const initial = normalizeProjectSnapshotDocument({
    version: 4,
    cards: [{ ...buildTextCard({ id: 'note', name: 'Note' }) }],
    frames: { note: { x: 0, y: 0, w: 320, h: 180 } },
    camera: { x: 0, y: 0, z: 1 },
  });
  let current = initial;
  let saved = initial;
  let revision = 1;
  // Like the server: a write based on an older revision is refused.
  globalThis.fetch = async (input, init) => {
    if (!init?.body) return Response.json({ version: revision, document: saved });
    const { command, expectedRevision } = JSON.parse(String(init.body));
    if (expectedRevision !== revision) {
      return Response.json(
        { ok: false, commandId: 'command', code: 'REVISION_CONFLICT', message: 'Stale.' },
        { status: 409 }
      );
    }
    saved = applyCanvasOperations(saved, command.operations).document;
    revision += 1;
    return Response.json({
      ok: true,
      commandId: 'command',
      revision,
      data: { canvas: saved },
    });
  };
  const browserDocument = globals.document as {
    visibilityState: string;
    addEventListener: (type: string, listener: () => void) => void;
  };
  const hidden: (() => void)[] = [];
  const addEventListener = browserDocument.addEventListener;
  browserDocument.addEventListener = (type, listener) => {
    if (type === 'visibilitychange') hidden.push(listener);
  };

  const view = await renderLifecycle({
    initial,
    version: () => revision,
    read: () => current,
  });
  try {
    current = withText(current, 'Submitting');
    await act(async () => {
      for (const listener of hidden) listener();
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(saved.cards[0].textContent, 'Submitting');

    current = withText(current, 'Finished');
    await view.flush();
  } finally {
    await view.unmount();
    browserDocument.addEventListener = addEventListener;
  }

  assert.equal(saved.cards[0].textContent, 'Finished');
});
