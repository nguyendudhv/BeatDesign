import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-duplicate-test-'));
process.env.BEATDESIGN_DATA_DIR = directory;
execFileSync(
  process.execPath,
  [resolve('node_modules/drizzle-kit/bin.cjs'), 'push', '--force'],
  { env: process.env, stdio: 'pipe' }
);

const { closeSqliteDb } = await import('@/core/db/sqlite');
const { createProject, deleteProjects, getProject, loadProjects, loadProjectWithLatestSnapshot, saveProjectSnapshot } =
  await import('@/core/projects/projects');
const { getProjectAssetById, getProjectAssetUrls, linkProjectAsset, listProjectAssets, recordUserAsset } =
  await import('@/core/workspace-lib/assets/user-assets');
const { loadProjectTimeline, saveProjectTimeline } = await import(
  '@/core/editor/timeline-state'
);
const { createTimelineDocument } = await import('@/core/editor/timeline-document');
const { duplicateProject } = await import('./duplicate-project');

after(async () => {
  await closeSqliteDb();
  await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const settings = {
  referenceCardIds: [],
  aspectRatio: '1:1',
  outputQuality: '1k',
  duration: '5s',
  mode: 'quality',
  variant: 'standard',
  quality: 'standard',
};
const node = (id: string, status: string, extra: object = {}) => ({
  ...settings,
  id,
  kind: 'generation',
  type: 'image',
  name: id,
  prompt: `prompt of ${id}`,
  modelId: 'nano-banana-pro',
  status,
  url: null,
  ...extra,
});
const take = (id: string, source: string, status: string, extra: object = {}) => ({
  ...settings,
  id,
  kind: 'output',
  type: 'image',
  name: id,
  status,
  url: null,
  sourceConfigCardId: source,
  generationRunId: `run-${id}`,
  generationSnapshot: { prompt: `prompt of ${source}` },
  sourceGenerationId: `job-${id}`,
  ...extra,
});

const createSourceProject = async () => {
  const source = await createProject({ name: 'Ibex' });
  const assetId = await recordUserAsset({
    type: 'image',
    source: 'provider',
    bucket: 'local-project-assets',
    objectKey: `${source.id}/asset-1/ibex.png`,
    publicUrl: `/api/app/projects/${source.id}/assets/asset-1`,
    storageProvider: 'local',
    originProjectId: source.id,
    id: `asset-${source.id}`,
  });
  await linkProjectAsset({ projectId: source.id, assetId, role: 'generated' });
  const url = `/api/app/projects/${source.id}/assets/asset-1`;
  await saveProjectSnapshot({
    projectId: source.id,
    baseVersion: 1,
    document: {
      version: 4,
      cards: [
        node('rerunning', 'processing', { sourceGenerationId: 'job-rerun' }),
        take('rerunning-old', 'rerunning', 'succeeded', { url, assetId }),
        { id: 'sheet', kind: 'asset', type: 'image', name: 'Sheet', url, assetId, referenceCardIds: [] },
        node('done', 'succeeded', { referenceCardIds: ['sheet'] }),
        take('done-take', 'done', 'succeeded', { url, assetId }),
        node('running', 'processing'),
        take('running-take', 'running', 'processing'),
        node('failed', 'failed', { error: 'Refused' }),
        take('failed-take', 'failed', 'failed', { error: 'Refused' }),
      ],
      frames: { sheet: { x: 0, y: 0, w: 100, h: 100 }, 'running-take': { x: 9, y: 9, w: 1, h: 1 } },
      organization: {
        groups: {
          group: {
            id: 'group',
            role: 'shot',
            name: 'Shots',
            memberCardIds: ['done', 'running', 'running-take'],
            collapsed: false,
            summaryFrame: { x: 0, y: 0, w: 100, h: 100 },
            expandedFrame: { x: 0, y: 0, w: 400, h: 400 },
            resultCardId: 'running-take',
          },
        },
        elementBindings: {},
        templateInstances: {},
        view: { historyMode: 'current', referenceMode: 'focused' },
      },
    } as never,
  });
  await saveProjectTimeline({
    projectId: source.id,
    document: createTimelineDocument({ projectId: source.id, name: 'Ibex' }),
  });
  return { source, assetId, url };
};

test('a copy has the canvas, timeline and assets, and the original is untouched', async () => {
  const { source, assetId, url } = await createSourceProject();
  const before = await loadProjectWithLatestSnapshot({ projectId: source.id });

  const copy = await duplicateProject({ projectId: source.id, name: 'Ibex 10s' });

  assert.ok(copy);
  assert.notEqual(copy.id, source.id);
  assert.equal((await getProject({ projectId: copy.id }))?.name, 'Ibex 10s');
  assert.equal((await loadProjects({}))[0]?.id, copy.id);

  const loaded = await loadProjectWithLatestSnapshot({ projectId: copy.id });
  const cards = new Map(loaded!.snapshot.cards.map((card) => [card.id, card]));
  assert.equal((cards.get('sheet') as { url: string }).url, url);
  assert.equal((cards.get('done-take') as { url: string }).url, url);
  // The asset is shared, so both projects accept it as their own reference.
  assert.deepEqual(await getProjectAssetUrls({ projectId: copy.id, urls: [url] }), [url]);
  assert.deepEqual(
    (await listProjectAssets({ projectId: copy.id })).map(
      (asset: { id: string }) => asset.id
    ),
    [assetId]
  );

  const timeline = await loadProjectTimeline(copy.id);
  assert.equal(timeline?.document.projectId, copy.id);
  assert.equal(timeline?.document.name, 'Ibex 10s');

  assert.deepEqual(await loadProjectWithLatestSnapshot({ projectId: source.id }), before);
  assert.equal((await loadProjectTimeline(source.id))?.document.projectId, source.id);
});

test('a copy keeps its images after the original is deleted', async () => {
  const { source, assetId } = await createSourceProject();
  const copy = await duplicateProject({ projectId: source.id, name: 'Copy' });

  await deleteProjects({ projectIds: [source.id] });

  // The copied URLs name the original project, so it must keep serving them.
  assert.equal(
    (await getProjectAssetById({ projectId: source.id, assetId }))?.id,
    assetId
  );
  assert.equal(
    (await getProjectAssetById({ projectId: copy!.id, assetId }))?.id,
    assetId
  );
});

test('a copy does not wait for or recover the original jobs, and can be saved', async () => {
  const { source } = await createSourceProject();

  const copy = await duplicateProject({ projectId: source.id, name: 'Copy' });
  const loaded = await loadProjectWithLatestSnapshot({ projectId: copy!.id });
  const cards = new Map(loaded!.snapshot.cards.map((card) => [card.id, card]));

  assert.equal(cards.has('running-take'), false);
  assert.equal(cards.get('running')?.status, 'idle');
  // A node that was being re-run still has its earlier result.
  assert.equal(cards.get('rerunning')?.status, 'succeeded');
  assert.equal(
    (cards.get('rerunning') as { sourceGenerationId?: string | null }).sourceGenerationId,
    null
  );
  assert.equal(cards.get('failed-take')?.status, 'failed');
  assert.equal(
    (cards.get('failed-take') as { sourceGenerationId?: string | null }).sourceGenerationId,
    null
  );
  assert.equal(cards.get('done-take')?.status, 'succeeded');
  const group = loaded!.snapshot.organization?.groups.group;
  assert.deepEqual(group?.memberCardIds, ['done', 'running']);
  assert.equal(group?.resultCardId, null);

  const edited = {
    ...loaded!.snapshot,
    cards: loaded!.snapshot.cards.map((card) =>
      card.id === 'done' ? { ...card, prompt: 'A shorter prompt' } : card
    ),
  };
  await saveProjectSnapshot({
    projectId: copy!.id,
    document: edited as never,
    baseVersion: loaded!.snapshotVersion,
  });
});

test('a missing or deleted project is not copied', async () => {
  assert.equal(await duplicateProject({ projectId: 'nope', name: 'Copy' }), null);

  const { source } = await createSourceProject();
  await deleteProjects({ projectIds: [source.id] });
  assert.equal(await duplicateProject({ projectId: source.id, name: 'Copy' }), null);
});
