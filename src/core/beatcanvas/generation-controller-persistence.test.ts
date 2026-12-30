import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTextCard } from './text-nodes';
import type { CanvasDraftCard } from './canvas-types';
import { runDraftGeneration } from './generation-controller';

test('Canvas waits for durable draft flush before precheck and identifies its reviewed source', async () => {
  let card = {
    ...buildTextCard({ id: 'source', name: 'Synthetic draft' }),
    kind: 'generation',
    type: 'image',
    prompt: 'Before flush',
    modelId: 'model',
  } as CanvasDraftCard;
  const calls: string[] = [];
  let finishFlush!: () => void;
  const gate = new Promise<void>((resolve) => {
    finishFlush = resolve;
  });
  const pending = runDraftGeneration({
    draftId: card.id,
    projectId: 'project',
    getCurrentCard: () => card,
    beforeGenerate: async () => {
      calls.push('flush');
      await gate;
      card = { ...card, prompt: 'Saved prompt' };
    },
    buildEffectInput: async (current) => {
      calls.push('build');
      assert.equal(current.prompt, 'Saved prompt');
      return {
        modelId: 'model',
        model: { id: 'model', name: 'Synthetic model' },
        input: { prompt: current.prompt },
      } as never;
    },
    updateDraftCard: (_, patch) => {
      card = { ...card, ...patch };
    },
    createGenerationOutput: () => {
      calls.push('output');
      return 'output';
    },
    updateGenerationOutput: () => {},
    completeGenerationOutput: () => null,
    setStatusMessage: () => {},
    setErrorMessage: () => {},
    getStatusLabel: (value) => value,
    translate: (value) => value,
    notifySuccess: () => {},
    notifyError: () => {},
    precheckEffectImpl: async (payload) => {
      calls.push('precheck');
      const reviewed = payload.generation as
        | { sourceSurface?: string; sourceCardId?: string }
        | undefined;
      assert.equal(reviewed?.sourceSurface, 'canvas');
      assert.equal(reviewed?.sourceCardId, card.id);
      return {
        ok: false,
        data: { error: 'Synthetic stop before generation' },
      } as never;
    },
    generateEffectImpl: async () => {
      throw new Error('Generation must not run.');
    },
    pollEffectUntilCompleteImpl: async () => null,
  });
  assert.deepEqual(calls, ['flush']);
  finishFlush();
  assert.equal(await pending, false);
  assert.deepEqual(calls, ['flush', 'build', 'output', 'precheck']);
});

test('a job the provider had no slot for leaves the node ready, without an error', async () => {
  let card = {
    ...buildTextCard({ id: 'source', name: 'Synthetic draft' }),
    kind: 'generation',
    type: 'image',
    prompt: 'A still',
    modelId: 'model',
  } as CanvasDraftCard;
  const removed: string[] = [];
  const errors: string[] = [];
  const run = (onAtCapacity?: (outputCardId: string) => boolean | void) =>
    runDraftGeneration({
      draftId: card.id,
      getCurrentCard: () => card,
      buildEffectInput: async () =>
        ({
          modelId: 'model',
          model: { id: 'model', name: 'Synthetic model' },
          input: { prompt: card.prompt },
        }) as never,
      updateDraftCard: (_, patch) => {
        card = { ...card, ...patch };
      },
      createGenerationOutput: () => 'output',
      updateGenerationOutput: () => {},
      completeGenerationOutput: () => null,
      setStatusMessage: () => {},
      setErrorMessage: () => {},
      getStatusLabel: (value) => value,
      translate: (value) => value,
      notifySuccess: () => {},
      notifyError: (message) => errors.push(message),
      precheckEffectImpl: async () =>
        ({ ok: true, data: { uploadIntentToken: 'intent' } }) as never,
      generateEffectImpl: async () =>
        ({
          ok: true,
          status: 200,
          data: {
            status: 'failed',
            refusal: 'at_capacity',
            error: 'Too many Genway jobs are already running.',
          },
        }) as never,
      pollEffectUntilCompleteImpl: async () => null,
      onAtCapacity,
    });

  assert.equal(
    await run((outputCardId) => {
      removed.push(outputCardId);
    }),
    false
  );
  assert.deepEqual(removed, ['output']);
  assert.equal(card.status, 'idle');
  assert.deepEqual(errors, []);

  // Without a queue to send it again, it is an ordinary failure.
  assert.equal(await run(), false);
  assert.equal(errors.length, 1);
  // So it is when the queue has gone and declines.
  assert.equal(await run(() => false), false);
  assert.equal(errors.length, 2);
});

test('a precheck without a free upload authorization is tried again later', async () => {
  let card = {
    ...buildTextCard({ id: 'source', name: 'Synthetic draft' }),
    kind: 'generation',
    type: 'image',
    prompt: 'A still',
    modelId: 'model',
  } as CanvasDraftCard;
  const removed: string[] = [];
  const completed = await runDraftGeneration({
    draftId: card.id,
    getCurrentCard: () => card,
    buildEffectInput: async () =>
      ({
        modelId: 'model',
        model: { id: 'model', name: 'Synthetic model' },
        input: { prompt: card.prompt },
      }) as never,
    updateDraftCard: (_, patch) => {
      card = { ...card, ...patch };
    },
    createGenerationOutput: () => 'output',
    updateGenerationOutput: () => {},
    completeGenerationOutput: () => null,
    setStatusMessage: () => {},
    setErrorMessage: () => {},
    getStatusLabel: (value) => value,
    translate: (value) => value,
    notifySuccess: () => {},
    notifyError: () => assert.fail('a queued node does not report this'),
    precheckEffectImpl: async () =>
      ({
        ok: false,
        status: 429,
        data: { refusal: 'at_capacity', error: 'Too many authorizations.' },
      }) as never,
    generateEffectImpl: async () => assert.fail('nothing may be sent'),
    pollEffectUntilCompleteImpl: async () => null,
    onAtCapacity: (outputCardId) => {
      removed.push(outputCardId);
    },
  });

  assert.equal(completed, false);
  assert.deepEqual(removed, ['output']);
  assert.equal(card.status, 'idle');
});
