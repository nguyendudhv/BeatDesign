import assert from 'node:assert/strict';
import test from 'node:test';

import { createFirstRequestTask } from './first-request-task';

const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 5));

test('the task runs once, after the first request was handed on', async () => {
  let runs = 0;
  const onRequest = createFirstRequestTask('test task', async () => {
    runs += 1;
  });

  assert.equal(onRequest(), undefined);
  onRequest();
  assert.equal(runs, 0, 'a request never waits for the task');

  await nextTurn();
  onRequest();
  await nextTurn();
  assert.equal(runs, 1);
});

test('a failing task is logged and never reaches a request', async () => {
  const originalError = console.error;
  const logged: unknown[][] = [];
  console.error = (...args) => logged.push(args);
  try {
    for (const task of [
      () => Promise.reject(new Error('database is locked')),
      () => {
        throw new Error('module is broken');
      },
    ]) {
      const onRequest = createFirstRequestTask('test task', task);
      assert.doesNotThrow(onRequest);
      await nextTurn();
      assert.doesNotThrow(onRequest);
    }
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(
    logged.map(([label, cause]) => [label, (cause as Error).message]),
    [
      ['test task failed:', 'database is locked'],
      ['test task failed:', 'module is broken'],
    ]
  );
});
