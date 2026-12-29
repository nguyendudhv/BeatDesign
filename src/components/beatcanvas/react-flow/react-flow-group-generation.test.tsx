import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import { renderToStaticMarkup } from 'react-dom/server';

import type { CanvasCard } from '@/core/beatcanvas/canvas-types';
import type { CanvasOrganization } from '@/core/organization/canvas-organization';

// React Flow receives its nodes in an effect, so nothing of them would show in
// server markup. This stand-in renders the editor's own node components.
const REACT_FLOW_STUB = `
import { createElement } from 'react';
export * from '@xyflow/react?original';
export const ReactFlow = ({ nodes, nodeTypes }) =>
  nodes.map((node) => createElement(nodeTypes[node.type], { ...node, key: node.id }));
`;
const STUB_URL = new URL('./react-flow-stub.mjs', import.meta.url).href;
registerHooks({
  resolve: (specifier, context, nextResolve) => {
    if (specifier === '@xyflow/react?original')
      return nextResolve('@xyflow/react', context);
    if (
      specifier === '@xyflow/react' &&
      context.parentURL?.includes('/react-flow-editor.tsx')
    )
      return { url: STUB_URL, shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load: (url, context, nextLoad) => {
    if (url === STUB_URL)
      return { format: 'module', source: REACT_FLOW_STUB, shortCircuit: true };
    // Vite handles the stylesheets of the editor; Node cannot import them.
    if (url.endsWith('.css'))
      return { format: 'module', source: '', shortCircuit: true };
    return nextLoad(url, context);
  },
});
const { default: BeatCanvasReactFlowEditor } = await import(
  './react-flow-editor'
);

const createCard = (id: string, patch: object = {}) =>
  ({
    id,
    kind: 'generation',
    type: 'image',
    name: id,
    prompt: '',
    url: null,
    status: 'idle',
    referenceCardIds: [],
    ...patch,
  }) as unknown as CanvasCard;

const renderGroup = ({
  card,
  collapsed = false,
  queuedCardIds = [],
}: {
  card: CanvasCard;
  collapsed?: boolean;
  queuedCardIds?: string[];
}) => {
  const frame = { x: 0, y: 0, w: 480, h: 320 };
  const organization = {
    groups: {
      'group-1': {
        id: 'group-1',
        name: 'Opening',
        role: 'shot',
        memberCardIds: [card.id],
        collapsed,
        summaryFrame: frame,
        expandedFrame: frame,
        resultCardId: null,
      },
    },
    elementBindings: {},
    templateInstances: {},
    view: { historyMode: 'current', referenceMode: 'focused' },
  } as unknown as CanvasOrganization;
  const html = renderToStaticMarkup(
    <BeatCanvasReactFlowEditor
      organization={organization}
      canvasCards={{ [card.id]: card }}
      groupGeneration={{
        queuedCardIds: new Set(queuedCardIds),
        onGenerateGroup: () => {},
      }}
    />
  );
  assert.match(html, /data-organization-group="group-1"/);
  return [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(
    ([, attributes, label]) => ({
      label,
      disabled: / disabled=""/.test(attributes),
    })
  );
};

const findGenerateButton = (buttons: ReturnType<typeof renderGroup>) =>
  buttons.find(({ label }) => label === 'Generate all');

test('an expanded group with an image or video node offers to generate all', () => {
  for (const type of ['image', 'video']) {
    const button = findGenerateButton(
      renderGroup({ card: createCard('a', { type }) })
    );
    assert.deepEqual(button, { label: 'Generate all', disabled: false });
  }
});

test('the button waits while a node of the group is queued', () => {
  const buttons = renderGroup({
    card: createCard('a'),
    queuedCardIds: ['a'],
  });

  assert.equal(findGenerateButton(buttons), undefined);
  assert.deepEqual(
    buttons.find(({ label }) => label === 'Queued…'),
    { label: 'Queued…', disabled: true }
  );
});

test('a queued node of another group does not disable the button', () => {
  const button = findGenerateButton(
    renderGroup({ card: createCard('a'), queuedCardIds: ['elsewhere'] })
  );
  assert.deepEqual(button, { label: 'Generate all', disabled: false });
});

test('groups that are collapsed or have nothing to generate show no button', () => {
  assert.equal(
    findGenerateButton(renderGroup({ card: createCard('a'), collapsed: true })),
    undefined
  );
  for (const patch of [
    { kind: 'asset', assetId: 'asset-1', url: '/a.png' },
    { kind: 'text', type: 'text', textContent: 'Note', textRole: 'note' },
    { type: 'video', generationMode: 'analysis' },
  ]) {
    const buttons = renderGroup({ card: createCard('a', patch) });
    assert.ok(buttons.some(({ label }) => label === 'Fit contents'));
    assert.equal(findGenerateButton(buttons), undefined);
  }
});
