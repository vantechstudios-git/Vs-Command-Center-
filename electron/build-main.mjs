import * as esbuild from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ensureIcons} from './ensure-icons.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

export async function buildElectronMain() {
  await ensureIcons();
  await Promise.all([
    esbuild.build({
      entryPoints: [path.join(rootDir, 'electron/main.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
      outfile: path.join(rootDir, 'dist-electron/main.cjs'),
      logLevel: 'info',
    }),
    esbuild.build({
      entryPoints: [path.join(rootDir, 'electron/preload.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron'],
      outfile: path.join(rootDir, 'dist-electron/preload.cjs'),
      logLevel: 'info',
    }),
    esbuild.build({
      entryPoints: [path.join(rootDir, 'server.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      outfile: path.join(rootDir, 'dist-electron/server.mjs'),
      logLevel: 'info',
    }),
  ]);
}

const isCli =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCli) {
  buildElectronMain().catch((err) => {
    console.error('[Electron Build] Failed:', err);
    process.exit(1);
  });
}
