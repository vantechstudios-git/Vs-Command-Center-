import {app, BrowserWindow, ipcMain, shell} from 'electron';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {ElectronAppInfo, TextureLagerEntry} from '../src/shared/types';

let mainWindow: BrowserWindow | null = null;
let embeddedServer: {port: number; close: () => Promise<void>} | null = null;

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  if (!cleaned) {
    throw new Error('Ungültige Lager-ID.');
  }
  return cleaned;
}

function getLagerDir(): string {
  return path.join(app.getPath('userData'), 'texture-lager');
}

function decodeDataUrl(dataUrl: string): {mime: string; buffer: Buffer} | null {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) return null;
  return {
    mime: match[1],
    buffer: Buffer.from(match[2], 'base64'),
  };
}

function encodeDataUrl(mime: string, buffer: Buffer): string {
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

async function listLagerEntries(): Promise<TextureLagerEntry[]> {
  const dir = getLagerDir();
  await fsp.mkdir(dir, {recursive: true});
  const names = await fsp.readdir(dir);
  const metaFiles = names.filter((n) => n.endsWith('.meta.json'));
  const entries: TextureLagerEntry[] = [];

  for (const file of metaFiles) {
    try {
      const raw = await fsp.readFile(path.join(dir, file), 'utf8');
      const meta = JSON.parse(raw) as Omit<
        TextureLagerEntry,
        'albedoDataUrl' | 'bumpDataUrl' | 'roughnessDataUrl'
      > & {
        albedoFile: string;
        albedoMime: string;
        bumpFile?: string;
        roughnessFile?: string;
      };

      const albedoPath = path.join(dir, path.basename(meta.albedoFile));
      const albedoBuf = await fsp.readFile(albedoPath);

      let bumpDataUrl: string | undefined;
      if (meta.bumpFile) {
        const bp = path.join(dir, path.basename(meta.bumpFile));
        if (fs.existsSync(bp)) {
          bumpDataUrl = encodeDataUrl('image/png', await fsp.readFile(bp));
        }
      }

      let roughnessDataUrl: string | undefined;
      if (meta.roughnessFile) {
        const rp = path.join(dir, path.basename(meta.roughnessFile));
        if (fs.existsSync(rp)) {
          roughnessDataUrl = encodeDataUrl('image/png', await fsp.readFile(rp));
        }
      }

      entries.push({
        id: meta.id,
        name: meta.name,
        prompt: meta.prompt,
        style: meta.style,
        pattern: meta.pattern,
        seamless: meta.seamless,
        resolution: meta.resolution,
        format: meta.format,
        albedoDataUrl: encodeDataUrl(meta.albedoMime || 'image/png', albedoBuf),
        bumpDataUrl,
        roughnessDataUrl,
        createdAt: meta.createdAt,
      });
    } catch {
      // skip corrupted entry
    }
  }

  return entries.sort((a, b) => b.createdAt - a.createdAt);
}

async function saveLagerEntry(entry: TextureLagerEntry): Promise<void> {
  const dir = getLagerDir();
  await fsp.mkdir(dir, {recursive: true});
  const safeId = sanitizeId(entry.id);

  const albedoDecoded = decodeDataUrl(entry.albedoDataUrl);
  if (!albedoDecoded) {
    throw new Error('Ungültige Albedo-Textur für das Desktop-Lager.');
  }
  const ext = entry.format === 'webp' || albedoDecoded.mime.includes('webp') ? 'webp' : 'png';
  const albedoFile = `${safeId}_albedo.${ext}`;
  await fsp.writeFile(path.join(dir, albedoFile), albedoDecoded.buffer);

  let bumpFile: string | undefined;
  if (entry.bumpDataUrl) {
    const bumpDecoded = decodeDataUrl(entry.bumpDataUrl);
    if (bumpDecoded) {
      bumpFile = `${safeId}_bump.png`;
      await fsp.writeFile(path.join(dir, bumpFile), bumpDecoded.buffer);
    }
  }

  let roughnessFile: string | undefined;
  if (entry.roughnessDataUrl) {
    const roughDecoded = decodeDataUrl(entry.roughnessDataUrl);
    if (roughDecoded) {
      roughnessFile = `${safeId}_roughness.png`;
      await fsp.writeFile(path.join(dir, roughnessFile), roughDecoded.buffer);
    }
  }

  const meta = {
    id: safeId,
    name: entry.name,
    prompt: entry.prompt,
    style: entry.style,
    pattern: entry.pattern,
    seamless: entry.seamless,
    resolution: entry.resolution,
    format: entry.format,
    createdAt: entry.createdAt,
    albedoFile,
    albedoMime: albedoDecoded.mime,
    bumpFile,
    roughnessFile,
  };

  await fsp.writeFile(path.join(dir, `${safeId}.meta.json`), JSON.stringify(meta, null, 2), 'utf8');
}

async function deleteLagerEntry(id: string): Promise<void> {
  const dir = getLagerDir();
  const safeId = sanitizeId(id);
  const candidates = [
    `${safeId}.meta.json`,
    `${safeId}_albedo.png`,
    `${safeId}_albedo.webp`,
    `${safeId}_bump.png`,
    `${safeId}_roughness.png`,
  ];
  await Promise.all(
    candidates.map((name) => fsp.unlink(path.join(dir, name)).catch(() => undefined)),
  );
}

async function startEmbeddedBackend(): Promise<string> {
  const devUrl = process.env.ELECTRON_DEV_URL;
  if (devUrl) {
    return devUrl;
  }

  process.env.VS_EMBEDDED_SERVER = '1';
  const serverModulePath = path.join(__dirname, 'server.mjs');
  const mod = (await import(pathToFileURL(serverModulePath).href)) as {
    startServer: (opts: {
      port?: number;
      host?: string;
      staticDir?: string;
      forceStatic?: boolean;
      runtimeTarget?: 'web-express' | 'electron-ipc';
    }) => Promise<{port: number; close: () => Promise<void>}>;
  };

  const staticDir = path.join(app.getAppPath(), 'dist');
  embeddedServer = await mod.startServer({
    port: 0,
    host: '127.0.0.1',
    staticDir,
    forceStatic: true,
    runtimeTarget: 'electron-ipc',
  });

  return `http://127.0.0.1:${embeddedServer.port}`;
}

function registerIpcHandlers() {
  ipcMain.handle('vs:window:minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.handle('vs:window:toggle-maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });

  ipcMain.handle('vs:window:close', () => {
    mainWindow?.close();
  });

  ipcMain.handle('vs:window:is-maximized', () => {
    return mainWindow?.isMaximized() ?? false;
  });

  ipcMain.handle('vs:app:get-info', (): ElectronAppInfo => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    lagerDir: getLagerDir(),
    serverPort: embeddedServer?.port ?? 3000,
  }));

  ipcMain.handle('vs:app:open-external', async (_event, rawUrl: string) => {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        await shell.openExternal(parsed.toString());
      }
    } catch {
      // ignore invalid external url
    }
  });

  ipcMain.handle('vs:lager:list', () => listLagerEntries());
  ipcMain.handle('vs:lager:save', (_event, entry: TextureLagerEntry) => saveLagerEntry(entry));
  ipcMain.handle('vs:lager:remove', (_event, id: string) => deleteLagerEntry(id));
  ipcMain.handle('vs:lager:open-folder', async () => {
    const dir = getLagerDir();
    await fsp.mkdir(dir, {recursive: true});
    await shell.openPath(dir);
  });
}

async function createMainWindow(startUrl: string) {
  const iconFile = process.platform === 'win32' ? 'build/icon.ico' : 'build/icon.png';
  const iconPath = path.join(app.getAppPath(), iconFile);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    frame: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    backgroundColor: '#09090b',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('vs:window:maximized-changed', true);
  });

  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('vs:window:maximized-changed', false);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({url}) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        void shell.openExternal(parsed.toString());
      }
    } catch {
      // ignore
    }
    return {action: 'deny'};
  });

  await mainWindow.loadURL(startUrl);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    registerIpcHandlers();
    const url = await startEmbeddedBackend();
    await createMainWindow(url);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createMainWindow(url);
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('will-quit', () => {
    if (embeddedServer) {
      void embeddedServer.close();
      embeddedServer = null;
    }
  });
}
