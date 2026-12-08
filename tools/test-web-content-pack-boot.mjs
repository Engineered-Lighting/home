import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../app/src/home-content-packs.js', import.meta.url), 'utf8');
const pack = { active: true, baseUrl: '/content-packs/victoria/test/',
  manifest: { schemaVersion: 1, siteId: 'victoria', revision: 'test', registrationVersion: 1, sceneAvailable: false,
    assets: { 'frame.json': { path: 'frame.json', bytes: 32, sha256: 'c'.repeat(64) } }, heroStills: [], review: { status: 'approved' } } };
const indexResponse = (...packs) => Response.json({ schemaVersion: 1, packs });

function boot(read, hostname = 'home.test') {
  const window = { location: new URL('https://' + hostname) };
  const calls = [], deadlines = [], timers = new Set();
  vm.runInNewContext(source, { window, URL, AbortController, TextEncoder,
    fetch(url, options) { calls.push(url); return read(url, options, calls.length); },
    setTimeout(callback, ms) { deadlines.push(ms); timers.add(callback); return callback; },
    clearTimeout(callback) { timers.delete(callback); } });
  return { api: window.HomeContentPacks, calls, deadlines, expire: () => [...timers].forEach(callback => callback()) };
}

test('a timed-out cold web read retries once and holds concurrent room readers until validation completes', async () => {
  const { api, calls, deadlines, expire } = boot((url, { signal, credentials, cache }, n) => {
    assert.equal(credentials, 'same-origin'); assert.equal(cache, 'no-store');
    if (n === 1) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    return indexResponse(pack);
  });
  const concurrent = api.refresh();
  assert.equal(concurrent, api.ready);
  expire();
  await concurrent;
  assert.deepEqual(deadlines, [2000, 8000]);
  assert.deepEqual(calls, Array(2).fill('https://home.test/content-packs/index.json'));
  assert.equal(api.get('victoria')?.manifest.revision, 'test');
});

test('a persistent network failure stops after two cold reads and later manual refresh uses its original deadline', async () => {
  const { api, deadlines } = boot(() => { throw new TypeError('network unavailable'); });
  await api.ready;
  assert.deepEqual(deadlines, [2000, 8000]);
  assert.equal(api.get('victoria'), null);
  await api.refresh();
  assert.deepEqual(deadlines, [2000, 8000, 2000]);
});

test('an HTTP response, empty catalog, malformed JSON, or invalid pack never triggers a recovery read', async () => {
  for (const response of [new Response(null, { status: 401 }), new Response(null, { status: 403 }),
    new Response(null, { status: 503 }), indexResponse(), new Response('{'), Response.json({ schemaVersion: 7 }),
    indexResponse({ ...pack, baseUrl: '/content-packs/echo/wrong/' })]) {
    const { api, calls } = boot(() => response);
    await api.ready;
    assert.equal(calls.length, 1);
    assert.equal(api.get('victoria'), null);
  }
});

test('the local development service still falls back to its companion immediately', async () => {
  const { api, calls, deadlines } = boot((url, options, n) => {
    if (n === 1) throw new TypeError('offline');
    return indexResponse(pack);
  }, 'localhost');
  await api.ready;
  assert.deepEqual(calls, ['https://localhost/content-packs/index.json', 'http://127.0.0.1:5190/content-packs/index.json']);
  assert.deepEqual(deadlines, [2000, 2000]);
});
