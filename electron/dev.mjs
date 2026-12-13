import {spawn} from 'node:child_process';
import http from 'node:http';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildElectronMain} from './build-main.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

function resolveElectronBinary() {
  try {
    const electronPath = require('electron');
    if (typeof electronPath === 'string' && electronPath.length > 0) {
      return electronPath;
    }
  } catch {
    // not installed
  }
  console.error(
    '[Electron Dev] Paket "electron" fehlt. Bitte zuerst ausführen: npm install -D electron electron-builder',
  );
  process.exit(1);
}

function resolveTsxCli() {
  const tsxPkgJson = require.resolve('tsx/package.json', {paths: [rootDir]});
  return path.join(path.dirname(tsxPkgJson), 'dist/cli.mjs');
}

function waitForHealth(url, timeoutMs = 30000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 400) {
          resolve();
        } else if (Date.now() - startedAt > timeoutMs) {
          reject(new Error(`Server responded with status ${res.statusCode}`));
        } else {
          setTimeout(attempt, 350);
        }
      });
      req.on('error', () => {
        if (Date.now() - startedAt > timeoutMs) {
          reject(new Error('Timeout waiting for local VS Command Center server.'));
        } else {
          setTimeout(attempt, 350);
        }
      });
    };
    attempt();
  });
}

async function main() {
  const electronBinary = resolveElectronBinary();
  const tsxCli = resolveTsxCli();

  console.log('[Electron Dev] Building main & preload bundles...');
  await buildElectronMain();

  console.log('[Electron Dev] Starting VS Command Center backend on http://127.0.0.1:3000...');
  const serverProc = spawn(process.execPath, [tsxCli, path.join(rootDir, 'server.ts')], {
    cwd: rootDir,
    stdio: 'inherit',
    env: {...process.env, PORT: '3000'},
  });

  const cleanup = () => {
    if (!serverProc.killed) serverProc.kill();
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  await waitForHealth('http://127.0.0.1:3000/api/health');
  console.log('[Electron Dev] Launching frameless Electron window...');

  const electronProc = spawn(electronBinary, ['.'], {
    cwd: rootDir,
    stdio: 'inherit',
    env: {...process.env, ELECTRON_DEV_URL: 'http://127.0.0.1:3000'},
  });

  electronProc.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error('[Electron Dev] Error:', err);
  process.exit(1);
});
