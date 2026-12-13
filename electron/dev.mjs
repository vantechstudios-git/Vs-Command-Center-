import {spawn} from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';
const npxCmd = isWin ? 'npx.cmd' : 'npx';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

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

function runSyncLike(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {cwd: rootDir, stdio: 'inherit'});
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with ${code}`));
    });
    child.on('error', reject);
  });
}

async function main() {
  console.log('[Electron Dev] Building main & preload bundles...');
  await runSyncLike(npmCmd, ['run', 'electron:build-main']);

  console.log('[Electron Dev] Starting VS Command Center backend on http://127.0.0.1:3000...');
  const serverProc = spawn(npxCmd, ['tsx', 'server.ts'], {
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

  const electronProc = spawn(npxCmd, ['electron', '.'], {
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
