import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import { fetchTrustedMedia, isTrustedMediaUrl } from './provider-media-url';

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('accepts any public HTTPS media host on the default port', () => {
  for (const url of [
    'https://media.example.com/2026/11/10/5c1e8f2a.mp4',
    'https://cdn.example.com/result.png?signature=abc&expires=123',
    // Host names that merely start like a private IPv6 range are public.
    'https://fcdn.example.com/result.png',
    'https://fd-media.example.com/result.png',
    'https://8.8.8.8/output.png',
    'https://[2606:4700::1111]/output.png',
  ]) {
    assert.equal(isTrustedMediaUrl(url), true, url);
  }
});

test('rejects addresses that could reach a private service or carry credentials', () => {
  for (const url of [
    'http://media.example.com/result.png',
    'https://media.example.com:8443/result.png',
    'https://user:pass@media.example.com/result.png',
    'file:///tmp/result.mp4',
    'javascript:alert(1)',
    '/api/app/projects/project-1/assets/asset-1',
    'https://localhost/result.png',
    'https://localhost./result.png',
    'https://router/result.png',
    'https://nas.local/result.png',
    'https://nas.lan/result.png',
    'https://127.0.0.1/result.png',
    'https://2130706433/result.png',
    'https://10.1.2.3/result.png',
    'https://169.254.169.254/latest/meta-data',
    'https://203.0.113.10/result.png',
    'https://[::1]/result.png',
    'https://[::ffff:127.0.0.1]/result.png',
    'https://[fd00::1]/result.png',
    'https://[fe80::1]/result.png',
    'not-a-url',
  ]) {
    assert.equal(isTrustedMediaUrl(url), false, url);
  }
});

test('follows a redirect only while every hop stays trusted', async () => {
  const visited: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    visited.push(url);
    assert.equal(init?.redirect, 'manual');
    if (url.endsWith('/moved.png')) {
      return new Response(null, { status: 302, headers: { location: '/final.png' } });
    }
    if (url.endsWith('/internal.png')) {
      return new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data' },
      });
    }
    if (url.endsWith('/loop.png')) {
      return new Response(null, { status: 302, headers: { location: url } });
    }
    return new Response('ok');
  };

  const response = await fetchTrustedMedia('https://media.example.com/moved.png', {
    timeoutMs: 1_000,
  });
  assert.equal(await response.text(), 'ok');
  assert.deepEqual(visited, [
    'https://media.example.com/moved.png',
    'https://media.example.com/final.png',
  ]);

  visited.length = 0;
  await assert.rejects(
    fetchTrustedMedia('https://media.example.com/internal.png', { timeoutMs: 1_000 }),
    /public HTTPS address/
  );
  assert.deepEqual(visited, ['https://media.example.com/internal.png']);

  await assert.rejects(
    fetchTrustedMedia('https://media.example.com/loop.png', { timeoutMs: 1_000 }),
    /redirected too many times/
  );
});
