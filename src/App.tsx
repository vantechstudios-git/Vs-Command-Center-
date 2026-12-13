import React, {useEffect, useState} from 'react';
import {
  ArrowLeftRight,
  AudioWaveform,
  Clapperboard,
  Image as ImageIcon,
  Download,
  Maximize2,
  Box,
  Layers,
  Sun,
  Moon,
  Menu,
  X,
} from 'lucide-react';
import {COMMAND_MODULES} from './core/moduleRegistry';
import {commandAdapter, detectRuntimeTarget} from './core/runtimeAdapter';
import type {EngineCapabilities, ToolTabId} from './shared/types';
import {ConverterTab} from './tabs/ConverterTab';
import {AudioEditorTab} from './tabs/AudioEditorTab';
import {VideoEditorTab} from './tabs/VideoEditorTab';
import {ImageConverterTab} from './tabs/ImageConverterTab';
import {YoutubeDownloaderTab} from './tabs/YoutubeDownloaderTab';
import {VideoUpscalerTab} from './tabs/VideoUpscalerTab';
import {ThreeDStudioTab} from './tabs/ThreeDStudioTab';

const TAB_ICONS: Record<ToolTabId, React.ComponentType<{className?: string}>> = {
  converter: ArrowLeftRight,
  'audio-editor': AudioWaveform,
  'video-editor': Clapperboard,
  'image-converter': ImageIcon,
  'youtube-downloader': Download,
  'video-upscaler': Maximize2,
  '3d-studio': Box,
};

export default function App() {
  const [activeTab, setActiveTab] = useState<ToolTabId>('converter');
  const [dark, setDark] = useState(true);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [modulesModalOpen, setModulesModalOpen] = useState(false);
  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (dark) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [dark]);

  useEffect(() => {
    commandAdapter
      .getCapabilities()
      .then(setCapabilities)
      .catch(() => setCapabilities(null));
  }, []);

  const activeModule = COMMAND_MODULES.find((m) => m.id === activeTab) || COMMAND_MODULES[0];
  const runtimeTarget = capabilities?.runtime || detectRuntimeTarget();

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-950 dark:bg-[#09090b] dark:text-zinc-100 flex">
      {/* Mobile Backdrop */}
      {mobileNavOpen && (
        <div
          onClick={() => setMobileNavOpen(false)}
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
        />
      )}

      {/* Left Sidebar Navigation */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col border-r border-zinc-200 bg-white transition-transform duration-200 dark:border-zinc-800 dark:bg-[#0c0c0f] lg:static lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-zinc-200 px-5 dark:border-zinc-800">
          <span className="text-base font-bold tracking-tight text-zinc-950 dark:text-white whitespace-nowrap">
            VS Command Center
          </span>
          <button
            type="button"
            aria-label="Navigation schließen"
            onClick={() => setMobileNavOpen(false)}
            className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav aria-label="Werkzeuge" className="flex-1 space-y-1 p-3">
          {COMMAND_MODULES.map((mod) => {
            const Icon = TAB_ICONS[mod.id];
            const isActive = activeTab === mod.id;
            return (
              <button
                key={mod.id}
                type="button"
                onClick={() => {
                  setActiveTab(mod.id);
                  setMobileNavOpen(false);
                }}
                className={`flex w-full items-center gap-3 rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-white'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{mod.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-zinc-200 p-3 space-y-1.5 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => setModulesModalOpen(true)}
            className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-white"
          >
            <span className="flex items-center gap-2.5">
              <Layers className="h-4 w-4" />
              Module & Plattform
            </span>
            <span className="font-mono text-[11px]">{COMMAND_MODULES.length}</span>
          </button>

          <button
            type="button"
            onClick={() => setDark((prev) => !prev)}
            className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-white"
          >
            <span className="flex items-center gap-2.5">
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              {dark ? 'Helles Design' : 'Dunkles Design'}
            </span>
          </button>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-6 border-b border-zinc-200 bg-zinc-50/90 px-4 backdrop-blur-sm dark:border-zinc-800 dark:bg-[#09090b]/90 sm:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              aria-label="Menü öffnen"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-md border border-zinc-300 p-2 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                <span>Werkzeuge</span>
                <span aria-hidden="true">/</span>
                <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                  {activeModule.label}
                </span>
              </div>
              <p className="hidden truncate text-xs text-zinc-500 dark:text-zinc-400 sm:block">
                {activeModule.description}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setModulesModalOpen(true)}
              className="whitespace-nowrap shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 font-mono text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {runtimeTarget === 'web-express'
                ? 'Web Engine'
                : runtimeTarget === 'tauri-rust'
                  ? 'Tauri Desktop'
                  : 'Electron Desktop'}
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1360px] flex-1 p-4 sm:p-8">
          <div className={activeTab === 'converter' ? 'block' : 'hidden'}>
            <ConverterTab />
          </div>
          <div className={activeTab === 'audio-editor' ? 'block' : 'hidden'}>
            <AudioEditorTab />
          </div>
          <div className={activeTab === 'video-editor' ? 'block' : 'hidden'}>
            <VideoEditorTab />
          </div>
          <div className={activeTab === 'image-converter' ? 'block' : 'hidden'}>
            <ImageConverterTab />
          </div>
          <div className={activeTab === 'youtube-downloader' ? 'block' : 'hidden'}>
            <YoutubeDownloaderTab />
          </div>
          <div className={activeTab === 'video-upscaler' ? 'block' : 'hidden'}>
            <VideoUpscalerTab />
          </div>
          <div className={activeTab === '3d-studio' ? 'block' : 'hidden'}>
            <ThreeDStudioTab />
          </div>
        </main>
      </div>

      {/* Modular Architecture & Desktop Target Modal */}
      {modulesModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-zinc-200 bg-white p-6 shadow-xl dark:border-zinc-800 dark:bg-[#0c0c0f]">
            <div className="flex items-center justify-between border-b border-zinc-200 pb-4 dark:border-zinc-800">
              <div>
                <h2 className="text-base font-semibold text-zinc-950 dark:text-white">
                  Modulare Architektur & Desktop-Ziele
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Alle Werkzeuge kommunizieren über eine entkoppelte Adapter-Schicht — bereit für Tauri (Rust) und Electron.
                </p>
              </div>
              <button
                type="button"
                aria-label="Schließen"
                onClick={() => setModulesModalOpen(false)}
                className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 divide-y divide-zinc-200 border border-zinc-200 rounded-lg dark:divide-zinc-800 dark:border-zinc-800">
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
                      setActiveTab(mod.id);
                      setModulesModalOpen(false);
                    }}
                    className="rounded border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Öffnen
                  </button>
                </div>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-500 dark:text-zinc-400">
              <span className="font-mono">
                FFmpeg: {capabilities?.ffmpeg ? 'Aktiv' : 'Prüfe'} · FFprobe:{' '}
                {capabilities?.ffprobe ? 'Aktiv' : 'Prüfe'} · Sharp:{' '}
                {capabilities?.sharp ? 'Aktiv' : 'Prüfe'}
              </span>
              <button
                type="button"
                onClick={() => setModulesModalOpen(false)}
                className="rounded-md bg-zinc-950 px-4 py-1.5 text-xs font-semibold text-white dark:bg-white dark:text-zinc-950"
              >
                Schließen
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
