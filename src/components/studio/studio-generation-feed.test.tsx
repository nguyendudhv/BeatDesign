import assert from 'node:assert/strict';
import test from 'node:test';

import { renderToStaticMarkup } from 'react-dom/server';

import {
  type ProjectGenerationItem,
  toProjectGenerationItem,
} from '@/core/effects/project-generations';

import { StudioGenerationFeed } from './studio-generation-feed';

const makeItem = (row: {
  status: string;
  output?: unknown;
  error?: string;
}): ProjectGenerationItem =>
  toProjectGenerationItem({
    id: 'generation-1',
    submittedPrompt: 'A paper boat',
    effectId: 41,
    input: { _provider: { id: 'genway', modelId: 'muse-image', effectId: 41 } },
    output: null,
    error: null,
    createdAt: new Date('2026-12-29T00:00:00.000Z'),
    ...row,
  });

const renderFeed = (item: ProjectGenerationItem) =>
  renderToStaticMarkup(
    <StudioGenerationFeed items={[item]} onReuse={() => {}} />
  );

test('a running item shows the percentage the provider reported', () => {
  const running = renderFeed(
    makeItem({ status: 'processing', output: { progress: 43 } })
  );
  assert.match(running, /animate-spin/);
  assert.match(running, />43%</);

  const unknown = renderFeed(makeItem({ status: 'pending' }));
  assert.match(unknown, /animate-spin/);
  assert.doesNotMatch(unknown, /%</);
});

test('a finished item no longer carries a percentage', () => {
  const item = makeItem({
    status: 'succeeded',
    output: { progress: 100, stored_result_url: '/saved.png' },
  });
  assert.equal(item.progress, null);
  assert.doesNotMatch(renderFeed(item), /%</);
});

test('a failed item stays in the feed with its error and download address', () => {
  const markup = renderFeed(
    makeItem({
      status: 'failed',
      error:
        'The generated video is larger than the 512 MB this workspace can save. Download it before the provider deletes it: https://media.example.com/a.mp4',
    })
  );
  assert.match(markup, /role="alert"/);
  assert.match(markup, /larger than the 512 MB/);
  assert.match(markup, /href="https:\/\/media\.example\.com\/a\.mp4"/);
  assert.doesNotMatch(markup, /<button[^>]*>(?:(?!<\/button>).)*<a /);
});

test('a failure of the local model check is explained in the workspace language', () => {
  const markup = renderFeed(
    makeItem({
      status: 'failed',
      error: 'A last frame needs a first frame on kling-3',
    })
  );
  assert.match(markup, /A last frame also needs a first frame\./);
});
