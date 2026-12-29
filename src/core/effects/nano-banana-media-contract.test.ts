import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGenwayJobRequest } from '@/core/adapters/genway-adapter';

import { getWorkspaceMediaSchema } from './workspace-media';

test('Nano Banana models send as many reference images as Canvas lets a user attach', () => {
  for (const [model, limit] of [
    ['nano-banana-pro', 6],
    ['nano-banana-2', 10],
    ['nano-banana-2-lite', 14],
  ] as const) {
    const slots = getWorkspaceMediaSchema(model)?.image.slots ?? [];
    assert.equal(slots.length, limit, model);

    const buildWithImages = (count: number) =>
      buildGenwayJobRequest({
        model,
        input: {
          prompt: 'Keep the subject and apply the references',
          image_urls: Array.from(
            { length: count },
            (_, index) => `https://media.example.com/reference-${index + 1}.png`
          ),
        },
      });

    const { references } = buildWithImages(limit);
    assert.equal(references.length, limit);
    assert.ok(references.every(({ role }) => role === 'reference'));
    assert.throws(() => buildWithImages(limit + 1), /accepts at most/);
  }
});
