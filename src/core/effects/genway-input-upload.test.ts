import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import {
  importGenwayInputUrl,
  resolveGenwayInputType,
  uploadGenwayInputFile,
} from './genway-input-upload';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

type Call = { method: string; path: string; body: unknown; headers: Headers };

/** Answers each request with the handler and records what was sent. */
const stubGenway = (handler: (call: Call, index: number) => Response) => {
  const calls: Call[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.genway.io');
    const call = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      body: init?.body,
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  };
  return calls;
};

const refuse = (status: number, code: string, params: Record<string, unknown> = {}) =>
  Response.json({ error: { code, params } }, { status });

const uploadAnswer = (id: string, extension: string) =>
  Response.json(
    { id, kind: 'image', url: `https://media.example.com/uploads/${id}.${extension}` },
    { status: 201 }
  );

const noWait = async () => undefined;

test('sends a picture as multipart form data', async () => {
  const calls = stubGenway(() => uploadAnswer('up-1', 'png'));
  const upload = await uploadGenwayInputFile({
    apiKey: 'test-key',
    body: new Blob(['picture']),
    contentType: 'image/png',
    filename: 'secret client name.png',
  });

  assert.deepEqual(upload, {
    id: 'up-1',
    url: 'https://media.example.com/uploads/up-1.png',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/v1/uploads');
  assert.equal(calls[0].headers.get('authorization'), 'Bearer test-key');
  // fetch writes the multipart boundary itself.
  assert.equal(calls[0].headers.get('content-type'), null);
  const file = (calls[0].body as FormData).get('file') as File;
  assert.equal(file.type, 'image/png');
  assert.equal(file.name, 'reference.png');
  assert.equal(await file.text(), 'picture');
});

test('sends a clip in exact pieces, then completes the session', async () => {
  const pieces: string[] = [];
  const calls = stubGenway(({ path }) => {
    if (path.endsWith('/init')) {
      return Response.json({ id: 'session-1', partBytes: 4, parts: 3 }, { status: 201 });
    }
    if (path.endsWith('/complete')) return uploadAnswer('up-2', 'mov');
    return Response.json({ part: 1 });
  });
  const upload = await uploadGenwayInputFile({
    apiKey: 'test-key',
    body: new Blob(['0123456789']),
    contentType: 'video/quicktime',
    filename: 'clip.mov',
  });
  for (const call of calls.filter(({ method }) => method === 'PUT')) {
    assert.equal(call.headers.get('content-type'), 'application/octet-stream');
    pieces.push(await (call.body as Blob).text());
  }

  assert.equal(upload.id, 'up-2');
  assert.deepEqual(JSON.parse(String(calls[0].body)), { bytes: 10, kind: 'video' });
  assert.deepEqual(pieces, ['0123', '4567', '89']);
  assert.deepEqual(
    calls.map(({ method, path }) => `${method} ${path}`),
    [
      'POST /v1/uploads/video/init',
      'PUT /v1/uploads/video/session-1/parts/1',
      'PUT /v1/uploads/video/session-1/parts/2',
      'PUT /v1/uploads/video/session-1/parts/3',
      'POST /v1/uploads/video/session-1/complete',
    ]
  );
});

test('names a sound upload as audio', async () => {
  const calls = stubGenway(({ path }) =>
    path.endsWith('/init')
      ? Response.json({ id: 'session-1', partBytes: 100, parts: 1 })
      : path.endsWith('/complete')
        ? uploadAnswer('up-3', 'wav')
        : Response.json({ part: 1 })
  );
  await uploadGenwayInputFile({
    apiKey: 'test-key',
    body: new Blob(['sound']),
    contentType: 'audio/x-wav',
    filename: 'voice.wav',
  });
  assert.deepEqual(JSON.parse(String(calls[0].body)), { bytes: 5, kind: 'audio' });
});

test('sends a piece again when it fails or Genway reports it missing', async () => {
  let failedOnce = false;
  let completions = 0;
  const calls = stubGenway(({ path }) => {
    if (path.endsWith('/init')) return Response.json({ id: 's', partBytes: 4, parts: 2 });
    if (path.endsWith('/complete')) {
      completions += 1;
      return completions === 1
        ? refuse(400, 'invalid_params', { missing: [2] })
        : uploadAnswer('up-4', 'mp4');
    }
    if (path.endsWith('/parts/1') && !failedOnce) {
      failedOnce = true;
      return new Response('bad gateway', { status: 502 });
    }
    return Response.json({ part: 1 });
  });
  const upload = await uploadGenwayInputFile({
    apiKey: 'test-key',
    body: new Blob(['01234567']),
    contentType: 'video/mp4',
    filename: 'clip.mp4',
    sleep: noWait,
  });
  assert.equal(upload.id, 'up-4');
  assert.deepEqual(
    calls.filter(({ method }) => method === 'PUT').map(({ path }) => path.slice(-1)),
    ['1', '1', '2', '2']
  );
});

test('aborts the session when Genway refuses the file', async () => {
  const calls = stubGenway(({ path, method }) => {
    if (path.endsWith('/init')) return Response.json({ id: 's', partBytes: 100, parts: 1 });
    if (path.endsWith('/complete')) return refuse(400, 'unsupported_format');
    return Response.json(method === 'DELETE' ? { ok: true } : { part: 1 });
  });
  await assert.rejects(
    uploadGenwayInputFile({
      apiKey: 'test-key',
      body: new Blob(['not a clip']),
      contentType: 'video/mp4',
      filename: 'clip.mp4',
    }),
    /MP4 and MOV clips/
  );
  const last = calls.at(-1);
  assert.equal(`${last?.method} ${last?.path}`, 'DELETE /v1/uploads/video/s');
});

test('waits as long as Genway asks when too many uploads run', async () => {
  const waits: number[] = [];
  stubGenway((_call, index) =>
    index === 0
      ? refuse(429, 'too_many_uploads', { retryAfterS: 2 })
      : uploadAnswer('up-5', 'png')
  );
  await uploadGenwayInputFile({
    apiKey: 'test-key',
    body: new Blob(['picture']),
    contentType: 'image/png',
    filename: 'a.png',
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  assert.deepEqual(waits, [2_000]);
});

test('refuses unsupported or oversized files without calling Genway', async () => {
  const calls = stubGenway(() => uploadAnswer('never', 'png'));
  for (const [contentType, filename] of [
    ['audio/aac', 'voice.aac'],
    ['video/webm', 'clip.webm'],
    ['', 'notes.txt'],
  ]) {
    await assert.rejects(
      uploadGenwayInputFile({
        apiKey: 'test-key',
        body: new Blob(['x']),
        contentType,
        filename,
      }),
      /Genway accepts/
    );
  }
  await assert.rejects(
    uploadGenwayInputFile({
      apiKey: 'test-key',
      body: new Blob([]),
      contentType: 'image/png',
      filename: 'empty.png',
    }),
    /between 1 byte and 50 MB/
  );
  assert.equal(calls.length, 0);
});

test('reads the type from the file name only when the browser gave none', () => {
  assert.equal(
    resolveGenwayInputType({ contentType: '', filename: 'CLIP.MOV' })?.contentType,
    'video/quicktime'
  );
  assert.equal(
    resolveGenwayInputType({ contentType: 'image/jpg', filename: 'photo' })?.contentType,
    'image/jpeg'
  );
  assert.equal(resolveGenwayInputType({ contentType: 'text/html', filename: 'a.png' }), null);
});

test('imports a public URL with a size bound and never a private one', async () => {
  let sentToGenway = 0;
  const respondWith = (media: () => Response) => {
    globalThis.fetch = async (input) => {
      if (String(input).startsWith('https://api.genway.io/')) {
        sentToGenway += 1;
        return uploadAnswer('up-6', 'png');
      }
      return media();
    };
  };
  const source = {
    apiKey: 'test-key',
    url: 'https://bucket.example.com/workspace/images/a.png',
    kind: 'image' as const,
  };

  respondWith(
    () => new Response('picture', { headers: { 'content-type': 'image/png' } })
  );
  assert.equal((await importGenwayInputUrl(source)).id, 'up-6');
  assert.equal(sentToGenway, 1);

  respondWith(
    () =>
      new Response('x', {
        headers: { 'content-type': 'image/png', 'content-length': String(60 * 1024 * 1024) },
      })
  );
  await assert.rejects(importGenwayInputUrl(source), /larger than the 50 MB limit/);

  respondWith(() => new Response('<html>', { headers: { 'content-type': 'text/html' } }));
  await assert.rejects(importGenwayInputUrl(source), /Genway accepts/);

  respondWith(() => new Response('gone', { status: 404 }));
  await assert.rejects(importGenwayInputUrl(source), /Could not read a reference image/);

  await assert.rejects(
    importGenwayInputUrl({ ...source, url: 'http://127.0.0.1:3020/a.png' }),
    /public HTTPS address/
  );
  assert.equal(sentToGenway, 1);
});
