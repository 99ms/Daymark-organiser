import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Plugin } from 'vite';

interface OfflineBuild {
  revision: string;
  shell: string;
  assets: string[];
}

export async function renderOfflineWorker(build: OfflineBuild) {
  const source = await readFile(new URL('./offlineWorker.js', import.meta.url), 'utf8');
  return source.replace('/* offline build */ null', () => JSON.stringify(build));
}

export async function writePwaBuild(directory: string, outputFiles: readonly string[]) {
  const hash = createHash('sha256');
  const worker = await renderOfflineWorker({ revision: '', shell: '', assets: [] });
  hash.update(worker);
  const publicFiles = [
    'manifest.webmanifest', 'favicon.svg', 'icons/daymark-192.png', 'icons/daymark-512.png', 'icons/daymark-maskable.png',
  ];
  const assets = [...new Set([...publicFiles, ...outputFiles])]
    .filter((file) => file !== 'index.html' && !file.endsWith('.map'))
    .sort();
  const index = await readFile(join(directory, 'index.html'));
  hash.update(index);
  for (const file of assets) {
    const content = await readFile(join(directory, file));
    hash.update(JSON.stringify([file, content.length])).update(content);
  }
  const revision = hash.digest('hex').slice(0, 24);
  const shell = `app-shell-${revision}.html`;
  await writeFile(join(directory, shell), index);
  await writeFile(join(directory, 'sw.js'), await renderOfflineWorker({ revision, shell, assets }));
}

export function daymarkPwa(): Plugin {
  return {
    name: 'daymark-pwa',
    apply: 'build',
    async writeBundle(options, bundle) {
      if (!options.dir) throw new Error('The offline build requires an output directory.');
      await writePwaBuild(options.dir, Object.keys(bundle));
    },
  };
}
