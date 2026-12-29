import assert from 'node:assert/strict';
import test from 'node:test';

import { renderToStaticMarkup } from 'react-dom/server';

import { GroupGenerationSummary } from './group-generation-dialog';

test('the summary states how many nodes are submitted and skipped, with reasons', () => {
  const html = renderToStaticMarkup(
    <GroupGenerationSummary
      submitCount={4}
      skippedCount={3}
      skipReasons={['2 already generated', '1 still generating']}
    />
  );

  assert.match(html, /Nodes to generate: 4/);
  assert.match(html, /Nodes skipped: 3/);
  assert.match(html, /<li>2 already generated<\/li>/);
  assert.match(html, /<li>1 still generating<\/li>/);
});

test('the summary leaves out the skipped part when every node is submitted', () => {
  const html = renderToStaticMarkup(
    <GroupGenerationSummary submitCount={6} skippedCount={0} skipReasons={[]} />
  );

  assert.match(html, /Nodes to generate: 6/);
  assert.doesNotMatch(html, /skipped/);
});
