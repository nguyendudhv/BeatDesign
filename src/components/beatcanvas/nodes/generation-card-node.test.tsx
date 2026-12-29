import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { ReactFlowProvider } from '@xyflow/react';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  beginGenerationActivity,
  clearGenerationActivities,
} from '../generation-activity-store';
import type { GenerationCardNodeProps } from '../react-flow/beatcanvas-react-flow-types';
import { GenerationCardNode } from './generation-card-node';

afterEach(clearGenerationActivities);

const renderNode = (props: Partial<GenerationCardNodeProps>) =>
  renderToStaticMarkup(
    <ReactFlowProvider>
      <GenerationCardNode
        {...({
          id: 'draft-1',
          selected: false,
          data: {
            meta: {},
            props: {
              w: 380,
              h: 380,
              cardMediaType: 'image',
              label: 'Boat',
              status: 'idle',
              takes: [],
              ...props,
            },
          },
        } as unknown as ComponentProps<typeof GenerationCardNode>)}
      />
    </ReactFlowProvider>
  );

const hasSpinner = (markup: string) => /beatcanvas-spin/.test(markup);

test('an idle card shows neither a spinner nor a percentage', () => {
  const markup = renderNode({});
  assert.equal(hasSpinner(markup), false);
  assert.doesNotMatch(markup, /\d%<\/span>/);
});

test('a card spins from the click on, before the request is saved', () => {
  beginGenerationActivity('draft-1');
  const markup = renderNode({ status: 'idle' });
  assert.equal(hasSpinner(markup), true);
  assert.doesNotMatch(markup, /data-generation-progress/);
});

test('a running card shows exactly the reported percentage', () => {
  const activity = beginGenerationActivity('draft-1');
  for (const progress of [0, 43, 100]) {
    activity.setProgress(progress);
    const markup = renderNode({ status: 'processing' });
    assert.equal(hasSpinner(markup), true);
    assert.match(
      markup,
      new RegExp(`data-generation-progress="true"[^>]*>${progress}%<`)
    );
  }
});

test('a running card without a reported value shows only the spinner', () => {
  const markup = renderNode({ status: 'processing' });
  assert.equal(hasSpinner(markup), true);
  assert.doesNotMatch(markup, /data-generation-progress/);
});

test('a failed card names the reason and links an address in it', () => {
  const markup = renderNode({
    status: 'failed',
    errorMessage: 'Too large to save. Download it: https://media.example.com/a.mp4',
  });
  assert.equal(hasSpinner(markup), false);
  assert.match(markup, /role="alert"/);
  assert.match(markup, /Too large to save/);
  assert.match(markup, /href="https:\/\/media\.example\.com\/a\.mp4"/);
});

test('a failed retry keeps the earlier picture next to the reason', () => {
  const markup = renderNode({
    status: 'failed',
    errorMessage: 'Content was refused.',
    latestOutputUrl: '/saved.png',
  });
  assert.match(markup, /src="\/saved\.png"/);
  assert.match(markup, /Content was refused\./);
});

test('trying again replaces the failure with the spinner', () => {
  beginGenerationActivity('draft-1');
  const markup = renderNode({ status: 'failed', errorMessage: 'Refused.' });
  assert.equal(hasSpinner(markup), true);
  assert.doesNotMatch(markup, /Refused\./);
});

const jobAction = (markup: string) =>
  /data-job-action="([^"]+)"/.exec(markup)?.[1] ?? null;

test('a busy node offers to cancel its job', () => {
  assert.equal(jobAction(renderNode({ status: 'processing' })), 'cancel');
  assert.equal(jobAction(renderNode({ status: 'pending' })), 'cancel');
  beginGenerationActivity('draft-1');
  assert.equal(jobAction(renderNode({ status: 'idle' })), 'cancel');
});

test('a node that already ran offers to run again, a new one does not', () => {
  assert.equal(jobAction(renderNode({})), null);
  assert.equal(jobAction(renderNode({ status: 'failed' })), 'run-again');
  assert.equal(
    jobAction(renderNode({ latestOutputUrl: '/boat.png' })),
    'run-again'
  );
  assert.equal(
    jobAction(renderNode({ status: 'processing', isAnalysis: true })),
    null
  );
});
