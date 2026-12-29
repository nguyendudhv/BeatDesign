import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import {
  beginGenerationActivity,
  clearGenerationActivities,
  getGenerationActivity,
} from './generation-activity-store';

afterEach(clearGenerationActivities);

test('a card is active without a percentage until one is reported', () => {
  const activity = beginGenerationActivity('draft-1');
  assert.deepEqual(getGenerationActivity('draft-1'), { progress: null });
  assert.equal(getGenerationActivity('draft-2'), null);

  activity.setProgress(12);
  assert.deepEqual(getGenerationActivity('draft-1'), { progress: 12 });
  // A check without a value does not take back what was reported.
  activity.setProgress(null);
  assert.deepEqual(getGenerationActivity('draft-1'), { progress: 12 });

  activity.end();
  assert.equal(getGenerationActivity('draft-1'), null);
});

test('a run that has been replaced no longer changes the card', () => {
  const left = beginGenerationActivity('draft-1');
  clearGenerationActivities();
  const current = beginGenerationActivity('draft-1');
  current.setProgress(50);

  left.setProgress(10);
  left.end();

  assert.deepEqual(getGenerationActivity('draft-1'), { progress: 50 });
});
