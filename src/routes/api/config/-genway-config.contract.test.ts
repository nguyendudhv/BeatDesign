import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, afterEach, test } from 'node:test';

const directory = await mkdtemp(join(tmpdir(), 'beatdesign-genway-config-test-'));
process.env.BEATDESIGN_DATA_DIR = directory;
execFileSync(
  process.execPath,
  [resolve('node_modules/drizzle-kit/bin.cjs'), 'push', '--force'],
  { env: process.env, stdio: 'pipe' }
);
const { closeSqliteDb } = await import('@/core/db/sqlite');
const { db } = await import('@/core/db');
const { config } = await import('@/config/db/schema');
const { Route } = await import('./genway');

type Handler = (context: { request: Request }) => Promise<Response>;
const { GET, POST } = (
  Route.options as unknown as { server: { handlers: { GET: Handler; POST: Handler } } }
).server.handlers;

const API_KEY = 'gw-test-key-0123456789';
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});
after(async () => {
  await closeSqliteDb();
  await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

const url = 'http://127.0.0.1:3020/api/config/genway';
const save = (body: unknown, headers: Record<string, string> = {}) =>
  POST({
    request: new Request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: '127.0.0.1:3020',
        'x-beatapi-workspace-request': '1',
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  });
const read = async () => {
  const response = await GET({ request: new Request(url) });
  return (await response.json()).data as Record<string, unknown>;
};

test('tests a key against the fixed endpoint, then stores it encrypted', async () => {
  const requests: Array<{ url: string; authorization: string | null }> = [];
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: String(input),
      authorization: new Headers(init?.headers).get('authorization'),
    });
    return Response.json({ id: 'account-1', creditBalance: 10 });
  };
  assert.deepEqual(await read(), {
    baseUrl: 'https://api.genway.io',
    apiKeyConfigured: false,
    apiKeyPreview: '',
  });

  const response = await save({ apiKey: `  ${API_KEY}  `, baseUrl: 'https://attacker.example' });
  assert.equal(response.status, 200);
  assert.deepEqual(requests, [
    { url: 'https://api.genway.io/v1/me', authorization: `Bearer ${API_KEY}` },
  ]);

  const state = await read();
  assert.equal(state.baseUrl, 'https://api.genway.io');
  assert.equal(state.apiKeyConfigured, true);
  assert.equal(JSON.stringify(state).includes(API_KEY), false);
  const rows = await (await db()).select().from(config);
  assert.deepEqual(rows.map(({ name }: { name: string }) => name), ['GENWAY_API_KEY']);
  assert.equal(JSON.stringify(rows).includes(API_KEY), false);
});

test('keeps the stored key when a new one is refused or cannot be tested', async () => {
  const before = await read();
  globalThis.fetch = async () =>
    Response.json({ error: { code: 'invalid_api_key' } }, { status: 401 });
  const refused = await save({ apiKey: 'gw-another-key-0123456789' });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).message, /did not accept this API key/);

  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  const offline = await save({ apiKey: 'gw-another-key-0123456789' });
  assert.equal(offline.status, 400);
  assert.match((await offline.json()).message, /connection test failed/);
  assert.deepEqual(await read(), before);
});

test('refuses untrusted requests and keys that cannot be sent in a header', async () => {
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return Response.json({});
  };
  assert.equal(
    (await save({ apiKey: API_KEY }, { origin: 'https://attacker.example' })).status,
    403
  );
  assert.equal(
    (await save({ apiKey: API_KEY }, { 'x-beatapi-workspace-request': '0' })).status,
    403
  );
  const malformed = await save({ apiKey: 'key with\nnewline' });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.text()).includes('newline'), false);
  assert.equal(requests, 0);
});
