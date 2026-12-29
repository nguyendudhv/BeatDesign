import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, afterEach, test } from 'node:test';

import type {
  CanvasCard,
  CanvasGenerationCard,
  CanvasOutputCard,
} from './canvas-types';
import { runDraftGeneration } from './generation-controller';
import { planGroupGeneration } from './group-generation';
import { buildTextCard } from './text-nodes';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-group-test-'));
process.env.BEATDESIGN_DATA_DIR = directory;
execFileSync(
  process.execPath,
  [resolve('node_modules/drizzle-kit/bin.cjs'), 'push', '--force'],
  { env: process.env, stdio: 'pipe' }
);
const { closeSqliteDb } = await import('@/core/db/sqlite');
const { saveConfigs } = await import('@/modules/config/service');
const { getRegisteredEffectById } = await import(
  '@/core/effects/registered-effects'
);
const { GenwayAdapter } = await import('@/core/adapters/genway-adapter');
const { useTranslations } = await import('@/core/workspace-lib/shims/next-intl');
const { overwriteGetLocale } = await import('@/paraglide/runtime.js');

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});
after(async () => {
  await closeSqliteDb();
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 20,
    retryDelay: 100,
  });
});

/** Generates a card on a stubbed Genway and returns the cards it leaves behind. */
const generateCard = async (answer: () => Promise<Response>) => {
  await saveConfigs({ GENWAY_API_KEY: 'gw-test-key-0123456789' });
  globalThis.fetch = answer;
  const effect = getRegisteredEffectById(6);
  assert.ok(effect);
  const adapter = new GenwayAdapter(effect, { sleep: async () => {} });

  const card = {
    ...buildTextCard({ id: 'a', name: 'a' }),
    kind: 'generation',
    type: 'image',
    prompt: 'A paper boat',
  } as unknown as CanvasGenerationCard;
  let cards: Record<string, CanvasCard> = { a: card };
  const patch = (id: string, change: object) => {
    cards = { ...cards, [id]: { ...cards[id], ...change } as CanvasCard };
  };
  await runDraftGeneration({
    draftId: 'a',
    getCurrentCard: (id) => cards[id],
    buildEffectInput: async () =>
      ({ modelId: effect.model, model: { name: 'Model' }, input: {} }) as never,
    updateDraftCard: patch,
    createGenerationOutput: () => {
      patch('output', {
        ...card,
        id: 'output',
        kind: 'output',
        sourceConfigCardId: 'a',
        generationSnapshot: { capturedAt: '2026-12-29T00:00:00.000Z' },
      } as unknown as CanvasOutputCard);
      return 'output';
    },
    updateGenerationOutput: patch,
    completeGenerationOutput: () => null,
    setStatusMessage: () => {},
    setErrorMessage: () => {},
    getStatusLabel: (status) => status,
    translate: useTranslations('AppShell.studio'),
    notifySuccess: () => {},
    notifyError: () => {},
    precheckEffectImpl: (async () => ({
      ok: true,
      data: { uploadIntentToken: 'intent-1' },
    })) as never,
    generateEffectImpl: (async () => {
      const { status, error } = await adapter.createGeneration({
        prompt: 'A paper boat',
        aspect_ratio: '1:1',
        wmOutputQuality: '1k',
      });
      return { ok: true, data: { status, error } };
    }) as never,
    pollEffectUntilCompleteImpl: async () => null,
  });
  return cards;
};

test('a submit Genway did not confirm is recognized in every language', async () => {
  for (const locale of ['en', 'zh', 'ja'] as const) {
    overwriteGetLocale(() => locale);
    const cards = await generateCard(async () => {
      throw new TypeError('fetch failed');
    });

    assert.equal(cards.output.status, 'failed');
    assert.deepEqual(
      planGroupGeneration({ cards, memberCardIds: ['a'] }),
      { runnable: [], skipped: [{ cardId: 'a', reason: 'unconfirmed' }] },
      cards.output.error ?? locale
    );
  }
});

test('a submit Genway refused can be sent again', async () => {
  for (const code of ['insufficient_credits', 'model_unavailable', 'unknown']) {
    const cards = await generateCard(async () =>
      Response.json({ error: { code, params: {} } }, { status: 402 })
    );

    assert.equal(cards.output.status, 'failed');
    assert.deepEqual(
      planGroupGeneration({ cards, memberCardIds: ['a'] }).skipped,
      [],
      cards.output.error ?? code
    );
  }
});
