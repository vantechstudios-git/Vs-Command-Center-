import React, {useEffect, useState} from 'react';
import {Copy, Minus, Monitor, Moon, Square, Sun, X} from 'lucide-react';

interface ElectronTitleBarProps {
  activeLabel: string;
  dark: boolean;
  onToggleDark: () => void;
  onOpenElectronModal: () => void;
}

export function ElectronTitleBar({
  activeLabel,
  dark,
  onToggleDark,
  onOpenElectronModal,
}: ElectronTitleBarProps) {
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
  const isElectron = Boolean(api?.isElectron);

  const [isMaximized, setIsMaximized] = useState(false);
  const [previewHint, setPreviewHint] = useState<string | null>(null);

  useEffect(() => {
    if (isElectron && api) {
      let active = true;
      api.windowControls
        .isMaximized()
        .then((val) => {
          if (active) setIsMaximized(val);
        })
        .catch(() => {});
      const unsub = api.windowControls.onMaximizedChange((val) => {
        setIsMaximized(val);
      });
      return () => {
        active = false;
        unsub();
      };
    }

    const onFullscreenChange = () => {
      setIsMaximized(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [api, isElectron]);

  const showHint = (msg: string) => {
    setPreviewHint(msg);
    window.setTimeout(() => {
      setPreviewHint((curr) => (curr === msg ? null : curr));
    }, 2400);
  };

  const handleMinimize = async () => {
    if (isElectron && api) {
      await api.windowControls.minimize();
      return;
    }
    showHint('Minimieren im Electron-Desktop-Fenster aktiv');
  };

  const handleToggleMaximize = async () => {
    if (isElectron && api) {
      const next = await api.windowControls.toggleMaximize();
      setIsMaximized(next);
      return;
    }

    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      showHint('Vollbild im Browser blockiert');
    }
  };

  const handleClose = async () => {
    if (isElectron && api) {
      await api.windowControls.close();
      return;
    }
    onOpenElectronModal();
  };

  return (
    <div
      onDoubleClick={() => void handleToggleMaximize()}
      className="electron-drag relative z-50 flex h-9 shrink-0 items-center justify-between border-b border-zinc-200 bg-white pl-3 pr-0 text-zinc-900 dark:border-zinc-800 dark:bg-[#0c0c0f] dark:text-zinc-100"
    >
      {/* Left: Brand Mark & Active Workspace Context */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded border border-zinc-300 bg-zinc-950 text-[9px] font-bold tracking-tighter text-white dark:border-zinc-700 dark:bg-white dark:text-zinc-950">
          VS
        </div>
        <span className="truncate text-xs font-semibold tracking-tight text-zinc-950 dark:text-white">
          VS Command Center
        </span>
        <span className="hidden text-zinc-300 dark:text-zinc-700 sm:inline">/</span>
        <span className="hidden truncate text-[11px] font-medium text-zinc-500 dark:text-zinc-400 sm:inline">
          {activeLabel}
        </span>
        {previewHint && (
          <span className="ml-2 hidden rounded border border-zinc-200 bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 md:inline">
            {previewHint}
          </span>
        )}
      </div>

      {/* Right: Quick Tools + Frameless Window Controls */}
      <div className="electron-no-drag flex h-full items-center">
        <button
          type="button"
          onClick={onOpenElectronModal}
          title="Electron Desktop Export & Plattform"
          className="mr-1 hidden h-6 items-center gap-1.5 rounded border border-zinc-200 px-2 font-mono text-[10px] font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:border-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white sm:flex"
        >
          <Monitor className="h-3 w-3" />
          <span>{isElectron ? 'Desktop' : 'Electron Export'}</span>
        </button>

        <button
          type="button"
          onClick={onToggleDark}
          aria-label={dark ? 'Helles Design aktivieren' : 'Dunkles Design aktivieren'}
          title={dark ? 'Helles Design' : 'Dunkles Design'}
          className="flex h-full w-9 items-center justify-center text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white"
        >
          {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>

        <div className="mx-0.5 h-3.5 w-px bg-zinc-200 dark:bg-zinc-800" />

        <button
          type="button"
          onClick={() => void handleMinimize()}
          aria-label="Fenster minimieren"
          title={isElectron ? 'Minimieren' : 'Minimieren (Electron-Vorschau)'}
          className="flex h-full w-11 items-center justify-center text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => void handleToggleMaximize()}
          aria-label={isMaximized ? 'Fenster wiederherstellen' : 'Fenster maximieren'}
          title={isMaximized ? 'Wiederherstellen' : 'Maximieren'}
          className="flex h-full w-11 items-center justify-center text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-white"
        >
          {isMaximized ? (
            <Copy className="h-3 w-3 -scale-x-100" />
          ) : (
            <Square className="h-3 w-3" />
          )}
        </button>

        <button
          type="button"
          onClick={() => void handleClose()}
          aria-label="Fenster schließen"
          title={isElectron ? 'Schließen' : 'Electron Export-Optionen'}
          className="flex h-full w-11 items-center justify-center text-zinc-600 transition-colors hover:bg-red-600 hover:text-white dark:text-zinc-400 dark:hover:bg-red-600 dark:hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
