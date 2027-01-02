import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { renderOfflineWorker } from '../../build/pwa.ts';

const scope = 'https://example.test/Daymark-organiser/';
const prefix = 'daymark-shell:' + scope + ':';
const shell = scope + 'app-shell-test-build.html';
const entry = scope + 'assets/entry.js';
const lazy = scope + 'assets/lazy.js';

async function worker({ failingAsset, anotherBuildInstalling = false }: { failingAsset?: string; anotherBuildInstalling?: boolean } = {}) {
  type RequestShape = { url: string; method: string; mode: string };
  type WorkerEvent = {
    request?: RequestShape;
    waitUntil?: (result: Promise<unknown>) => void;
    respondWith?: (result: Promise<unknown>) => void;
  };
  const active = new Map<string, Map<string, string>>([
    [prefix + 'old', new Map([[entry, 'old code']])],
    ['other-app', new Map()],
    ['daymark-shell:https://example.test/other/:old', new Map()],
  ]);
  const handlers = new Map<string, (event: WorkerEvent) => void>();
  const network: string[] = [];
  const downloaded: Request[] = [];
  let claimed = false;
  const source = await renderOfflineWorker({ revision: 'test-build', shell: 'app-shell-test-build.html',
    assets: ['assets/entry.js', 'assets/lazy.js', 'manifest.webmanifest'] });
  runInNewContext(source, {
    self: {
      registration: { scope, installing: anotherBuildInstalling ? {} : null },
      addEventListener: (name: string, handler: (event: WorkerEvent) => void) => handlers.set(name, handler),
      clients: { claim: async () => { claimed = true; } },
    },
    caches: {
      open: async (key: string) => {
        const records = active.get(key) ?? new Map<string, string>();
        active.set(key, records);
        return {
          addAll: async (requests: Request[]) => {
            for (const request of requests) {
              if (request.url === failingAsset) throw new Error('Unavailable asset');
              downloaded.push(request);
              records.set(request.url, request.url);
            }
          },
          match: async (request: string | RequestShape) => records.get(typeof request === 'string' ? request : request.url),
        };
      },
      keys: async () => [...active.keys()],
      delete: async (key: string) => active.delete(key),
    },
    fetch: async ({ url }: RequestShape) => { network.push(url); return 'network response'; },
    URL, Request,
  });
  const lifecycle = (name: string) => {
    let promise: Promise<unknown> | undefined;
    handlers.get(name)!({ waitUntil: (result) => { promise = result; } });
    assert.ok(promise);
    return promise;
  };
  function request(url: string, mode = 'cors', method = 'GET') {
    let result: Promise<unknown> | undefined;
    handlers.get('fetch')!({ request: { url, mode, method }, respondWith: (response) => { result = response; } });
    return result;
  }
  return { lifecycle, request, active, network, downloaded, claimed: () => claimed };
}

test('the service worker installs a build-pinned shell and unopened lazy chunks for offline use', async () => {
  const { lifecycle, request, downloaded, network } = await worker();
  await lifecycle('install');
  assert.deepEqual(downloaded.map(({ url }) => url), [shell, entry, lazy, scope + 'manifest.webmanifest']);
  assert.ok(downloaded.every(({ cache }) => cache === 'reload'));
  assert.equal(await request(scope + '?source=home', 'navigate'), shell);
  assert.equal(await request(scope + 'index.html', 'navigate'), shell);
  assert.equal(await request(lazy), lazy);
  assert.deepEqual(network, []);
  assert.equal(request(scope + 'unknown', 'navigate'), undefined);
  assert.equal(request(scope, 'navigate', 'POST'), undefined);
  assert.equal(request('https://elsewhere.test/asset.js'), undefined);
});

test('an incomplete installation discards its own cache without disturbing the current build', async () => {
  const { lifecycle, active, claimed } = await worker({ failingAsset: lazy });
  await assert.rejects(lifecycle('install'), /Unavailable asset/);
  assert.equal(active.has(prefix + 'test-build'), false);
  assert.equal(active.get(prefix + 'old')?.get(entry), 'old code');
  assert.equal(claimed(), false);
});

test('activation retires only old builds of this scope and a missing cache entry falls back to the network', async () => {
  const { lifecycle, active, request, network, claimed } = await worker();
  await lifecycle('install');
  await lifecycle('activate');
  assert.equal(claimed(), true);
  assert.deepEqual([...active.keys()].sort(), [prefix + 'test-build', 'other-app', 'daymark-shell:https://example.test/other/:old'].sort());
  active.get(prefix + 'test-build')!.delete(entry);
  assert.equal(await request(entry), 'network response');
  assert.deepEqual(network, [entry]);
});

test('activating a build leaves other caches intact while a newer worker installs', async () => {
  const { lifecycle, active, claimed } = await worker({ anotherBuildInstalling: true });
  active.set(prefix + 'newer', new Map());
  await lifecycle('install');
  await lifecycle('activate');
  assert.ok(active.has(prefix + 'newer'));
  assert.ok(active.has('other-app'));
  assert.equal(claimed(), true);
});
