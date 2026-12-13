import React, {useEffect, useState} from 'react';
import {Check, Copy, FolderOpen, Layers, Monitor, Terminal, X} from 'lucide-react';
import {COMMAND_MODULES} from '../core/moduleRegistry';
import type {ElectronAppInfo, EngineCapabilities, RuntimeTarget, ToolTabId} from '../shared/types';
import {openElectronLagerFolder} from '../utils/textureLager';

interface ElectronExportModalProps {
  open: boolean;
  initialTab?: 'modules' | 'electron';
  onClose: () => void;
  onSelectModule: (id: ToolTabId) => void;
  capabilities: EngineCapabilities | null;
  runtimeTarget: RuntimeTarget;
  showCustomTopBar: boolean;
  onToggleCustomTopBar: (next: boolean) => void;
}

const ELECTRON_COMMANDS = [
  {
    id: 'install',
    label: '1. Electron & Builder einmalig lokal installieren',
    cmd: 'npm install -D electron electron-builder',
  },
  {
    id: 'dev',
    label: '2. Desktop-Fenster lokal mit Custom Top Bar testen',
    cmd: 'npm run electron:dev',
  },
  {
    id: 'dist',
    label: '3. Windows Installer (.exe) & Portable bauen',
    cmd: 'npm run electron:dist',
  },
];

export function ElectronExportModal({
  open,
  initialTab = 'modules',
  onClose,
  onSelectModule,
  capabilities,
  runtimeTarget,
  showCustomTopBar,
  onToggleCustomTopBar,
}: ElectronExportModalProps) {
  const [modalTab, setModalTab] = useState<'modules' | 'electron'>(initialTab);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [electronInfo, setElectronInfo] = useState<ElectronAppInfo | null>(null);

  const isElectron =
    typeof window !== 'undefined' && Boolean(window.electronAPI?.isElectron);

  useEffect(() => {
    if (open) setModalTab(initialTab);
  }, [initialTab, open]);

  useEffect(() => {
    if (!open || !isElectron || !window.electronAPI?.app) return;
    window.electronAPI.app
      .getInfo()
      .then(setElectronInfo)
      .catch(() => setElectronInfo(null));
  }, [isElectron, open]);

  if (!open) return null;

  const copyCmd = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-2xl rounded-xl border border-zinc-200 bg-white p-6 shadow-xl dark:border-zinc-800 dark:bg-[#0c0c0f]">
        <div className="flex items-start justify-between gap-4 border-b border-zinc-200 pb-4 dark:border-zinc-800">
          <div>
            <h2 className="text-base font-semibold text-zinc-950 dark:text-white">
              Plattform, Module &amp; Electron Desktop Export
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Frameless Desktop-Shell mit eigener Top Bar (ohne Windows-Standardleiste) und integriertem Express-Backend.
            </p>
          </div>
          <button
            type="button"
            aria-label="Schließen"
            onClick={onClose}
            className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Sub-navigation */}
        <div className="mt-4 flex gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => setModalTab('modules')}
            className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              modalTab === 'modules'
                ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                : 'border border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Module ({COMMAND_MODULES.length})
          </button>
          <button
            type="button"
            onClick={() => setModalTab('electron')}
            className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              modalTab === 'electron'
                ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                : 'border border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-900'
            }`}
          >
            <Monitor className="h-3.5 w-3.5" />
            Electron Export &amp; Top Bar
          </button>
        </div>

        {modalTab === 'modules' ? (
          <div className="mt-4 max-h-[52vh] overflow-y-auto divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {COMMAND_MODULES.map((mod) => (
              <div key={mod.id} className="flex items-center justify-between gap-4 px-4 py-3">
                <div>
                  <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    {mod.label}
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    {mod.engineHint}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onSelectModule(mod.id);
                    onClose();
                  }}
                  className="shrink-0 rounded border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  Öffnen
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-4 max-h-[55vh] space-y-4 overflow-y-auto pr-1">
            {/* Runtime & Custom Top Bar Controls */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Aktive Laufzeit
                </p>
                <p className="mt-1 font-mono text-xs font-semibold text-zinc-950 dark:text-white">
                  {isElectron
                    ? `Electron Desktop (${electronInfo?.platform || 'win32'} · ${electronInfo?.arch || 'x64'})`
                    : runtimeTarget === 'tauri-rust'
                      ? 'Tauri Desktop'
                      : 'Web Express (Browser)'}
                </p>
                <p className="mt-1 text-[11px] text-zinc-500">
                  {isElectron
                    ? `Lager-Pfad: ${electronInfo?.lagerDir || 'userData/texture-lager'}`
                    : 'Im Electron-Build wird die Express-Engine lokal auf 127.0.0.1 eingebettet.'}
                </p>
              </div>

              <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-900/50 flex flex-col justify-between gap-2">
                <div>
                  <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    Custom Top Bar (ohne Windows-Rahmen)
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-600 dark:text-zinc-300">
                    {isElectron
                      ? 'In Electron dauerhaft über BrowserWindow (frame: false) aktiv.'
                      : 'Vorschau der Desktop-Titelleiste im Browser umschalten.'}
                  </p>
                </div>
                {!isElectron ? (
                  <label className="flex cursor-pointer items-center justify-between rounded border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-950">
                    <span>Top Bar Vorschau anzeigen</span>
                    <input
                      type="checkbox"
                      checked={showCustomTopBar}
                      onChange={(e) => onToggleCustomTopBar(e.target.checked)}
                      className="accent-zinc-950 dark:accent-white"
                    />
                  </label>
                ) : (
                  <button
                    type="button"
                    onClick={() => void openElectronLagerFolder()}
                    className="flex items-center justify-center gap-2 rounded border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:hover:bg-zinc-800"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Textur-Lager Ordner öffnen
                  </button>
                )}
              </div>
            </div>

            {/* Architecture Checkpoints */}
            <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                <Terminal className="h-3.5 w-3.5" />
                <span>Vorbereitete Electron-Export Struktur</span>
              </div>
              <div className="grid grid-cols-1 gap-1.5 font-mono text-[11px] text-zinc-600 dark:text-zinc-400 sm:grid-cols-2">
                <div className="rounded border border-zinc-200 px-2.5 py-1.5 dark:border-zinc-800">
                  electron/main.ts · Frameless Window + IPC
                </div>
                <div className="rounded border border-zinc-200 px-2.5 py-1.5 dark:border-zinc-800">
                  electron/preload.ts · Sichere ContextBridge
                </div>
                <div className="rounded border border-zinc-200 px-2.5 py-1.5 dark:border-zinc-800">
                  electron-builder.json · Win NSIS/Portable + Mac/Linux
                </div>
                <div className="rounded border border-zinc-200 px-2.5 py-1.5 dark:border-zinc-800">
                  textureLager.ts · Nativer Ordner-Sync via IPC
                </div>
              </div>
            </div>

            {/* Copyable Local Build Commands */}
            <div className="space-y-2">
              {ELECTRON_COMMANDS.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/50"
                >
                  <p className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                    {item.label}
                  </p>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <code className="truncate font-mono text-xs text-zinc-950 dark:text-zinc-100">
                      {item.cmd}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copyCmd(item.id, item.cmd)}
                      className="flex shrink-0 items-center gap-1 rounded border border-zinc-300 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
                    >
                      {copiedId === item.id ? (
                        <>
                          <Check className="h-3 w-3" />
                          Kopiert
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Kopieren
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200 pt-4 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
          <span className="font-mono">
            FFmpeg: {capabilities?.ffmpeg ? 'Aktiv' : 'Prüfe'} · FFprobe:{' '}
            {capabilities?.ffprobe ? 'Aktiv' : 'Prüfe'} · Sharp:{' '}
            {capabilities?.sharp ? 'Aktiv' : 'Prüfe'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-zinc-950 px-4 py-1.5 text-xs font-semibold text-white dark:bg-white dark:text-zinc-950"
          >
            Schließen
          </button>
        </div>
      </div>
    </div>
  );
}
