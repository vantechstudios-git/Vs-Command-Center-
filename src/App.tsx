import React, {useEffect, useState} from 'react';
import {
  ArrowLeftRight,
  AudioWaveform,
  Clapperboard,
  Image as ImageIcon,
  Download,
  Maximize2,
  Box,
  Grid2x2,
  Layers,
  Sun,
  Moon,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import {COMMAND_MODULES} from './core/moduleRegistry';
import {commandAdapter, detectRuntimeTarget} from './core/runtimeAdapter';
import type {EngineCapabilities, ToolTabId} from './shared/types';
import {ElectronTitleBar} from './components/ElectronTitleBar';
import {ElectronExportModal} from './components/ElectronExportModal';
import {ConverterTab} from './tabs/ConverterTab';
import {AudioEditorTab} from './tabs/AudioEditorTab';
import {VideoEditorTab} from './tabs/VideoEditorTab';
import {ImageConverterTab} from './tabs/ImageConverterTab';
import {YoutubeDownloaderTab} from './tabs/YoutubeDownloaderTab';
import {VideoUpscalerTab} from './tabs/VideoUpscalerTab';
import {ThreeDStudioTab} from './tabs/ThreeDStudioTab';
import {TextureGeneratorTab} from './tabs/TextureGeneratorTab';

const TAB_ICONS: Record<ToolTabId, React.ComponentType<{className?: string}>> = {
  converter: ArrowLeftRight,
  'audio-editor': AudioWaveform,
  'video-editor': Clapperboard,
  'image-converter': ImageIcon,
  'youtube-downloader': Download,
  'video-upscaler': Maximize2,
  '3d-studio': Box,
  'texture-generator': Grid2x2,
};

const TOPBAR_PREF_KEY = 'vs_show_custom_topbar_v1';
const ACTIVE_TAB_PREF_KEY = 'vs_active_tab_v1';
const SIDEBAR_COLLAPSED_PREF_KEY = 'vs_sidebar_collapsed_v1';

export default function App() {
  const [activeTab, setActiveTab] = useState<ToolTabId>(() => {
    if (typeof window === 'undefined') return 'converter';
    try {
      const saved = localStorage.getItem(ACTIVE_TAB_PREF_KEY);
      if (saved && COMMAND_MODULES.some((m) => m.id === saved)) {
        return saved as ToolTabId;
      }
    } catch {
      // ignore storage errors
    }
    return 'converter';
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_PREF_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [dark, setDark] = useState(true);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [modulesModalOpen, setModulesModalOpen] = useState(false);
  const [modalInitialTab, setModalInitialTab] = useState<'modules' | 'electron'>('modules');
  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);
  const [showCustomTopBar, setShowCustomTopBar] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = localStorage.getItem(TOPBAR_PREF_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const isElectron =
    typeof window !== 'undefined' && Boolean(window.electronAPI?.isElectron);
  const renderTopBar = isElectron || showCustomTopBar;

  useEffect(() => {
    const root = document.documentElement;
    if (dark) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [dark]);

  useEffect(() => {
    try {
      localStorage.setItem(ACTIVE_TAB_PREF_KEY, activeTab);
    } catch {
      // ignore storage errors
    }
  }, [activeTab]);

  useEffect(() => {
    commandAdapter
      .getCapabilities()
      .then(setCapabilities)
      .catch(() => setCapabilities(null));
  }, []);

  const handleToggleCustomTopBar = (next: boolean) => {
    setShowCustomTopBar(next);
    try {
      localStorage.setItem(TOPBAR_PREF_KEY, String(next));
    } catch {
      // ignore storage errors
    }
  };

  const handleToggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_PREF_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const openModal = (tab: 'modules' | 'electron') => {
    setModalInitialTab(tab);
    setModulesModalOpen(true);
  };

  const activeModule = COMMAND_MODULES.find((m) => m.id === activeTab) || COMMAND_MODULES[0];
  const runtimeTarget = capabilities?.runtime || detectRuntimeTarget();

  return (
    <div className="h-screen overflow-hidden bg-zinc-50 text-zinc-950 dark:bg-[#09090b] dark:text-zinc-100 flex flex-col">
      {renderTopBar && (
        <ElectronTitleBar
          activeLabel={activeModule.label}
          dark={dark}
          onToggleDark={() => setDark((prev) => !prev)}
          onOpenElectronModal={() => openModal('electron')}
        />
      )}

      <div className="relative flex min-h-0 flex-1">
        {/* Mobile Backdrop */}
        {mobileNavOpen && (
          <div
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          />
        )}

        {/* Left Sidebar Navigation */}
        <aside
          className={`fixed bottom-0 left-0 z-40 flex w-64 shrink-0 flex-col border-r border-zinc-200 bg-white transition-all duration-200 dark:border-zinc-800 dark:bg-[#0c0c0f] lg:static lg:h-full lg:translate-x-0 ${
            sidebarCollapsed ? 'lg:w-16' : 'lg:w-64'
          } ${renderTopBar ? 'top-9 lg:top-0' : 'top-0'} ${
            mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
          }`}
        >
          {!renderTopBar ? (
            <div
              className={`flex h-14 shrink-0 items-center border-b border-zinc-200 dark:border-zinc-800 ${
                sidebarCollapsed ? 'justify-between px-4 lg:justify-center lg:px-2' : 'justify-between px-4'
              }`}
            >
              <span
                className={`text-sm font-bold tracking-tight text-zinc-950 dark:text-white whitespace-nowrap ${
                  sidebarCollapsed ? 'lg:hidden' : ''
                }`}
              >
                VS Command Center
              </span>
              <button
                type="button"
                aria-label={sidebarCollapsed ? 'Werkzeugleiste ausklappen' : 'Werkzeugleiste einklappen'}
                title={sidebarCollapsed ? 'Ausklappen' : 'Einklappen'}
                onClick={handleToggleSidebarCollapsed}
                className="hidden rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white lg:inline-flex"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="h-4 w-4" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                aria-label="Navigation schließen"
                onClick={() => setMobileNavOpen(false)}
                className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 lg:hidden"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <div
              className={`flex h-11 shrink-0 items-center border-b border-zinc-200 dark:border-zinc-800 ${
                sidebarCollapsed ? 'justify-between px-4 lg:justify-center lg:px-2' : 'justify-between px-4'
              }`}
            >
              <span
                className={`text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 ${
                  sidebarCollapsed ? 'lg:hidden' : ''
                }`}
              >
                Werkzeuge
              </span>
              <button
                type="button"
                aria-label={sidebarCollapsed ? 'Werkzeugleiste ausklappen' : 'Werkzeugleiste einklappen'}
                title={sidebarCollapsed ? 'Ausklappen' : 'Einklappen'}
                onClick={handleToggleSidebarCollapsed}
                className="hidden rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-white lg:inline-flex"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="h-4 w-4" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                aria-label="Navigation schließen"
                onClick={() => setMobileNavOpen(false)}
                className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 lg:hidden"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          <nav aria-label="Werkzeuge" className="flex-1 space-y-1 overflow-y-auto p-2.5">
            {COMMAND_MODULES.map((mod) => {
              const Icon = TAB_ICONS[mod.id];
              const isActive = activeTab === mod.id;
              return (
                <button
                  key={mod.id}
                  type="button"
                  title={sidebarCollapsed ? mod.label : undefined}
                  onClick={() => {
                    setActiveTab(mod.id);
                    setMobileNavOpen(false);
                  }}
                  className={`flex w-full items-center gap-3 rounded-lg py-2.5 text-left text-sm font-medium transition-colors ${
                    sidebarCollapsed ? 'px-3.5 lg:justify-center lg:px-0' : 'px-3.5'
                  } ${
                    isActive
                      ? 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950'
                      : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className={`truncate ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                    {mod.label}
                  </span>
                </button>
              );
            })}
          </nav>

          <div className="shrink-0 space-y-1.5 border-t border-zinc-200 p-2.5 dark:border-zinc-800">
            <button
              type="button"
              title={sidebarCollapsed ? `Module & Einstellungen (${COMMAND_MODULES.length})` : undefined}
              onClick={() => openModal('modules')}
              className={`flex w-full items-center rounded-lg py-2 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-white ${
                sidebarCollapsed ? 'justify-between px-3 lg:justify-center lg:px-0' : 'justify-between px-3'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Layers className="h-4 w-4 shrink-0" />
                <span className={sidebarCollapsed ? 'lg:hidden' : ''}>Module &amp; System</span>
              </span>
              <span className={`font-mono text-[11px] ${sidebarCollapsed ? 'lg:hidden' : ''}`}>
                {COMMAND_MODULES.length}
              </span>
            </button>

            <button
              type="button"
              title={sidebarCollapsed ? (dark ? 'Helles Design' : 'Dunkles Design') : undefined}
              onClick={() => setDark((prev) => !prev)}
              className={`flex w-full items-center rounded-lg py-2 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-white ${
                sidebarCollapsed ? 'justify-between px-3 lg:justify-center lg:px-0' : 'justify-between px-3'
              }`}
            >
              <span className="flex items-center gap-2.5">
                {dark ? <Sun className="h-4 w-4 shrink-0" /> : <Moon className="h-4 w-4 shrink-0" />}
                <span className={sidebarCollapsed ? 'lg:hidden' : ''}>
                  {dark ? 'Helles Design' : 'Dunkles Design'}
                </span>
              </span>
            </button>
          </div>
        </aside>

        {/* Main Workspace */}
        <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
          <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-6 border-b border-zinc-200 bg-zinc-50/90 px-4 backdrop-blur-sm dark:border-zinc-800 dark:bg-[#09090b]/90 sm:px-8">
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

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => openModal('electron')}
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
            <div className={activeTab === 'texture-generator' ? 'block' : 'hidden'}>
              <TextureGeneratorTab onOpen3DStudio={() => setActiveTab('3d-studio')} />
            </div>
          </main>
        </div>
      </div>

      <ElectronExportModal
        open={modulesModalOpen}
        initialTab={modalInitialTab}
        onClose={() => setModulesModalOpen(false)}
        onSelectModule={setActiveTab}
        capabilities={capabilities}
        runtimeTarget={runtimeTarget}
        showCustomTopBar={showCustomTopBar}
        onToggleCustomTopBar={handleToggleCustomTopBar}
      />
    </div>
  );
}
